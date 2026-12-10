"""Run a project before and after a Helm upgrade using the installed Service."""

import asyncio
import json
import os
from pathlib import Path
from urllib.request import Request, urlopen

from agentsandbox import SandboxClient, RunCommandOpts

state_path = Path(os.environ["ASB_INSTALLED_STATE"])
url = os.environ["ASB_TEST_URL"]
key = os.environ["ASB_TEST_TOKEN"]
client = SandboxClient(base_url=url, project_id="installed", token=key)


async def main():
    session = client.session(
        "before-upgrade", labels=[{"key": "title", "value": "升级前后的同一会话"}]
    )
    if os.environ["ASB_PHASE"] == "before":
        box = await session.create_container(
            manager_id="installed-kube",
            runtime="kubernetes",
            image=os.environ["ASB_KUBE_IMAGE"],
            cpu=0.1,
            memory_gib=0.125,
            disk_gib=0.25,
        )
        result = await box.commands.run(
            ["sh", "-c", "printf retained-before-upgrade > report.txt; cat report.txt"],
            opts=RunCommandOpts(outputs=[dict(path="report.txt", required=True)]),
        )
        assert result.exit_code == 0
        assert (await result.outputs.wait()).settled
        data = await result.outputs.download("report.txt")
        state_path.write_text(
            json.dumps(
                dict(
                    sandbox_id=box.id,
                    operation_id=result.operation_id,
                    sha256=data.sha256,
                )
            )
        )
    elif os.environ["ASB_PHASE"] == "outage":
        saved = json.loads(state_path.read_text())
        box = await session.connect(saved["sandbox_id"])
        result = await box.commands.run(
            ["sh", "-c", "printf produced-during-outage > outage.txt"],
            opts=RunCommandOpts(outputs=[dict(path="outage.txt", required=True)]),
        )
        assert result.exit_code == 0
        assert (await result.outputs.list()).files[0].status == "staged"
        saved["outage_operation_id"] = result.operation_id
        state_path.write_text(json.dumps(saved))
    else:
        saved = json.loads(state_path.read_text())
        # The same project key still authenticates to the installed Service.
        for suffix in (
            "/sessions/before-upgrade/timeline",
            "/operations/" + saved["operation_id"],
        ):
            with urlopen(
                Request(
                    url + "/projects/installed" + suffix,
                    headers={"Authorization": "Bearer " + key},
                ),
                timeout=10,
            ) as res:
                assert res.status == 200
        box = await session.connect(saved["sandbox_id"])
        assert await box.files.read_bytes("report.txt") == b"retained-before-upgrade"
        for op, expected in (
            (saved["operation_id"], b"retained-before-upgrade"),
            (saved["outage_operation_id"], b"produced-during-outage"),
        ):
            from agentsandbox.client import Outputs

            outputs = Outputs(client.transport, op)
            await outputs.wait()
            data = await outputs.download(
                "report.txt" if op == saved["operation_id"] else "outage.txt"
            )
            assert data.bytes == expected
            if op == saved["operation_id"]:
                assert data.sha256 == saved["sha256"]
        assert (await (await box.destroy()).wait()).state == "confirmed"
        print(
            "Installed Service preserved project key, session, native Pod, original output bytes and SHA-256 across upgrade and S3 outage"
        )
    await client.close()


asyncio.run(main())
