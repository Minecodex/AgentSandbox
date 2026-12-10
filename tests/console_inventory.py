"""Check API values used by the dashboard against the isolated deployment."""
import hashlib
import json
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

run = json.loads(Path("artifacts/live/run.json").read_text(encoding="utf-8"))
assert not run.get("cleaned") and run["prefix"].startswith("asb-test-")

def api(method, path, body=None, *, token=None, step=None):
    request = Request(run["url"] + path, method=method, headers={
        "Authorization":"Bearer "+(token or run["admin"]),"Content-Type":"application/json", **({"Idempotency-Key":step} if step else {})},
        data=None if body is None else json.dumps(body).encode())
    try:
        with urlopen(request, timeout=15) as res:
            return res.status, json.load(res)
    except HTTPError as e:
        return e.code, json.load(e)

key = "display-" + uuid.uuid4().hex[:10]
status, group = api("POST", "/admin/manager-groups", {"name":key})
assert status == 200 and group["id"]
assert api("POST", "/admin/manager-groups", {"name":key})[0] == 409
assert api("GET", "/admin/manager-groups", token=run["token"])[0] == 403
manager = {"id":key,"name":key,"kind":"local","fingerprint":hashlib.sha256(key.encode()).hexdigest()}
assert api("POST","/admin/managers",{**manager,"group_id":"not-found"})[0] == 422
assert api("POST","/admin/managers",{**manager,"group_id":group["id"]})[0] == 200
assert api("POST","/admin/managers",manager)[0] == 200
read_manager=lambda: next(m for m in api("GET","/admin/managers")[1]["items"] if m["id"]==key)
assert read_manager()["group_id"] == group["id"]
revision = read_manager()["revision"]
assert api("POST","/admin/managers",{**manager,"group_id":None})[0] == 200
assert read_manager()["revision"] == revision and read_manager()["group_id"] is None
project={"id":key,"name":key,"config":{"owner":"Search team","description":"Display regression","manager_ids":[key]}}
assert api("POST","/admin/projects",project)[0] == 200
status, token = api("POST",f"/admin/projects/{key}/keys",{})
assert status == 200
row = lambda: next(p for p in api("GET","/admin/projects")[1]["items"] if p["id"]==key)
assert row()["config"]["owner"] == "Search team" and row()["active_keys"] == 1 and row()["active_sandboxes"] == 0
assert api("DELETE",f"/admin/projects/{key}/keys/{token['id']}")[0] == 200 and row()["active_keys"] == 0
status, rejection=api("POST","/projects/"+key+"/operations",{"session_id":"test","environment":{"mode":"connect","sandbox_id":"absent"},"call":{"type":"exec","argv":["true"]}},step=key)
assert status==404 and rejection["request_id"]
requests=api("GET","/projects/"+key+"/requests")[1]["items"]
assert any(v["request_id"]==rejection["request_id"] and v["state"]=="rejected" for v in requests)
assert not any(v["request_id"]==rejection["request_id"] for v in api("GET","/projects/acceptance/requests")[1]["items"])
ops = api("GET","/projects/acceptance/operations")[1]["items"]
boxes = api("GET","/projects/acceptance/environments")[1]["items"]
assert any(o.get("sdk")=="Python" for o in ops)
assert all(isinstance(b.get("one_shot"),bool) for b in boxes) and any(b["origin"]=="created" and b.get("artifact") for b in boxes)
print("Verified groups, display-only reassignment, grant isolation, owner, key counts, real SDK identity and environment lifetime")
