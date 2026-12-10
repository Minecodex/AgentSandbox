"""Actual SDK/Docker regressions for admission, queued metadata and snapshot/kill."""

import asyncio
import json
import subprocess
import time
import uuid
from pathlib import Path
from urllib.request import Request, urlopen

from agentsandbox import SandboxClient, RunCommandOpts


async def main():
    state = json.loads(Path("artifacts/live/run.json").read_text(encoding="utf-8"))
    assert not state.get("cleaned")
    runner = state["prefix"] + "-runner"
    owned = subprocess.check_output([
        "docker", "inspect", "-f", '{{index .Config.Labels "agentsandbox.acceptance"}}', runner,
    ], text=True).strip()
    assert owned == state["prefix"], "Only the isolated acceptance runner may be paused"
    project = "native-boundary-" + uuid.uuid4().hex[:10]

    def api(method, path, body):
        req = Request(state["url"] + path, method=method, data=json.dumps(body).encode(), headers={
            "Authorization": "Bearer " + state["admin"], "Content-Type": "application/json"})
        with urlopen(req, timeout=10) as response:
            return json.load(response)

    def enabled(value):
        api("POST", "/admin/managers", {
            "id": "test-docker", "name": "Acceptance Docker", "kind": "docker", "enabled": value})

    def paused(value):
        subprocess.run(["docker", "pause" if value else "unpause", runner],
                       stdout=subprocess.DEVNULL, check=True)

    async def until(read, predicate):
        end = time.monotonic() + 20
        while time.monotonic() < end:
            value = await read()
            if predicate(value):
                return value
            await asyncio.sleep(0.1)
        raise AssertionError("Expected a native execution state transition")

    api("POST", "/admin/projects", {"id": project, "name": project,
        "config": {"manager_ids": ["test-docker"], "default_manager_id": "test-docker", "parallel": 4}})
    key = api("POST", f"/admin/projects/{project}/keys", {})["token"]
    client = SandboxClient(base_url=state["url"], project_id=project, token=key)
    session = client.session("native-regression")
    box = await session.create_container(
        manager_id="test-docker", image="rust:1.97.1-slim-bookworm",
        cpu=0.125, memory_gib=0.125, disk_gib=1,
    )
    is_paused = False
    manager_disabled = False
    released = False
    try:
        await box.patch_metadata({"team": "before"})
        blocker = await box.commands.submit(["sleep", "5"])
        await until(lambda: session.t.json("GET", "/operations/" + blocker.id),
                    lambda op: op.get("execution", {}).get("state") == "running")
        queued = await box.commands.submit(["printf", "native-metadata"])
        assert (await session.t.json("GET", "/operations/" + queued.id)).state == "waiting"
        await box.patch_metadata({"team": "queued-update"})
        await blocker.wait()
        result = await queued.wait()
        assert result.exit_code == 0 and result.logs.stdout[0].text == "native-metadata"
        await box.patch_metadata({"team": "later"})
        assert (await session.t.json("GET", "/operations/" + result.operation_id)).sandbox_metadata.team == "queued-update"

        paused(True)
        is_paused = True
        blocked = await box.commands.submit(
            ["sh", "-c", "echo unsafe > should-not-exist.txt"],
            opts=RunCommandOpts(outputs=[{"path": "should-not-exist.txt", "required": True}]))
        enabled(False)
        manager_disabled = True
        paused(False)
        is_paused = False
        await until(lambda: session.t.json("GET", "/operations/" + blocked.id),
                    lambda op: op.get("state") == "blocked")
        files = await session.t.json("GET", "/operations/" + blocked.id + "/outputs")
        assert files["items"][0].status == "failed" and files["items"][0].reason_code == "admission_changed"
        enabled(True)
        manager_disabled = False
        assert (await box.commands.run(["sh", "-c", "test ! -e should-not-exist.txt"])).exit_code == 0

        detail = await session.t.json("GET", "/environments/" + box.id)
        native = detail.backend_instance_id
        paused(True)
        is_paused = True
        await session.t.json("POST", "/environments/" + box.id + "/lifecycle/snapshot", {})
        release = await box.kill()
        paused(False)
        is_paused = False
        assert (await release.wait()).state == "confirmed"
        released = True
        assert (await session.t.json("GET", "/environments/" + box.id)).state == "terminated"
        assert subprocess.run(["docker", "inspect", native], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL).returncode != 0
        print("Native Docker verified blocked marker absence, queued Metadata history, snapshot cancellation and actual container deletion")
    finally:
        if is_paused:
            paused(False)
        if manager_disabled:
            enabled(True)
        try:
            if not released:
                await (await box.kill()).wait()
        finally:
            await box.close()
            await client.close()


asyncio.run(main())
