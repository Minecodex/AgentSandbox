"""Validate the schema graph, examples and real authenticated wire responses."""

import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from jsonschema import Draft202012Validator, FormatChecker

root = Path(__file__).resolve().parents[1]
api = json.loads(
    (root / "docs/contracts/execution.openapi.json").read_text(encoding="utf8")
)


def validator(schema):
    return Draft202012Validator(
        {**schema, "components": api["components"]}, format_checker=FormatChecker()
    )


examples = 0


def check(v):
    global examples
    if isinstance(v, list):
        for i in v:
            check(i)
    if not isinstance(v, dict):
        return
    if "$ref" in v:
        ref = v["$ref"]
        assert ref.startswith("#/")
        target = api
        for k in ref[2:].split("/"):
            target = target[k.replace("~1", "/").replace("~0", "~")]
    if "schema" in v:
        for item in ([v["example"]] if "example" in v else []) + [
            x["value"] for x in v.get("examples", {}).values() if "value" in x
        ]:
            validator(v["schema"]).validate(item)
            examples += 1
    for item in v.values():
        check(item)


check(api)
source_request = api["paths"]["/projects/{projectId}/workspace-sources"]["post"][
    "requestBody"
]["content"]["application/json"]["schema"]
validator(source_request).validate(
    {
        "session_id": "source-contract",
        "files": [{"path": "run.sh", "base64": "", "sha256": "0" * 64, "mode": 493}],
    }
)
validator({"$ref": "#/components/schemas/Target"}).validate({"resources": {"cpu": 0.5}})
validator({"$ref": "#/components/schemas/Target"}).validate({"runtime": "local"})
for v in api["components"]["schemas"].values():
    Draft202012Validator.check_schema(v)
for path in [
    root / "README.md",
    *(root / "docs").glob("*.md"),
    root / "deploy/README.md",
]:
    for link in re.findall(r"\]\(([^)\s]+)\)", path.read_text(encoding="utf8")):
        u = urlsplit(link)
        if not u.scheme and u.path:
            assert (path.parent / unquote(u.path)).exists(), (path, link)


def validate(name, value):
    errors = list(
        validator({"$ref": "#/components/schemas/" + name}).iter_errors(value)
    )
    if errors:
        why = errors[0]
        raise AssertionError(f"{name} {list(why.path)} {why.message[:300]}")


print(
    "Contract references, %d schemas and %d examples passed."
    % (len(api["components"]["schemas"]), examples)
)
if "--live" in sys.argv:
    s = json.loads((root / "artifacts/live/run.json").read_text())
    p = "/projects/acceptance"

    def get(path):
        with urlopen(
            Request(s["url"] + path, headers={"Authorization": "Bearer " + s["admin"]}),
            timeout=8,
        ) as r:
            return json.load(r)

    for name, endpoint in [
        ("ManagedProject", "/admin/projects"),
        ("ManagedManager", "/admin/managers"),
        ("Environment", p + "/environments"),
        ("ManagedTemplate", p + "/templates"),
    ]:
        for row in get(endpoint)["items"]:
            validate(name, row)
    validate("ManagerCapabilities", get(p + "/managers/test-docker/capabilities"))
    items = get(p + "/operations")["items"]
    assert items
    for op in items:
        validate("AcceptedOperation", op)
        if "attempt_id" in op:
            path = p + "/operations/" + op["operation_id"]
            validate("EvidencePage", get(path + "/evidence"))
            validate("OperationOutputs", get(path + "/outputs"))
            if (
                op["execution"]["state"] in ("succeeded", "failed")
                and op["execution"]["receipt_source"] != "control"
            ):
                try:
                    validate("SdkExecution", get(path + "/result"))
                except HTTPError as error:
                    assert error.code==422 and op["execution"]["remote_exit_confirmed"] is False
                    body=json.load(error);assert body["code"]=="ExecutorError";validate("Error",body)
            validate("Operation",get(path))
    for view in ["overview","traces","instances","projects","managers","templates","sdk"]:
        validate("ConsoleInventory",get("/admin/console-data?view="+view))
    for env in get(p+"/environments")["items"][:5]:
        validate("LifecycleTaskPage",get(p+"/environments/"+env["sandbox_id"]+"/lifecycle-tasks"))
    for sess in get(p + "/sessions")["items"]:
        validate(
            "SessionTimelinePage", get(p + "/sessions/" + sess["id"] + "/timeline")
        )
    print(
        "Live project, manager, environment, template, operation, evidence, outputs, SDK result and timeline responses passed."
    )
