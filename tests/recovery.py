"""Exercise admission, original receipts, replay and release against real isolated services."""

import asyncio, hashlib, json, os, subprocess, sys, time, uuid
from pathlib import Path
from agentsandbox import SandboxClient, RunCommandOpts, ApiError, ClientWaitTimeout
from agentsandbox.client import record
from datetime import timedelta

state = json.loads(Path("artifacts/live/run.json").read_text())
base = state["url"]
prefix = state["prefix"]
project = "acceptance"
admin = SandboxClient(base_url=base, project_id=project, token=state["admin"])
client = SandboxClient(base_url=base, project_id=project, token=state["token"])
image = "rust:1.97.1-slim-bookworm"


def docker(*args, output=False):
    return (
        subprocess.check_output(
            ["docker", *args], text=True, stderr=subprocess.DEVNULL
        ).strip()
        if output
        else subprocess.run(["docker", *args], stdout=subprocess.DEVNULL, check=True)
    )


async def until(read, predicate, timeout=35):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        v = await read()
        if predicate(v):
            return v
        await asyncio.sleep(0.15)
    raise AssertionError("Timed out waiting for original receipt")


async def main():
    sid = "recovery-" + uuid.uuid4().hex[:8]
    s = client.session(sid, labels=[{"key": "title", "value": "Recovery test"}])
    before = time.monotonic()
    b = await s.create_container(
        manager_id="test-docker", image=image, cpu=0.25, memory_gib=0.15, disk_gib=1
    )
    try:
        await b.patch_metadata({"team": "recovery"})
        key = sid + "-append"
        runs = await asyncio.gather(
            *[
                b.commands.run(
                    ["sh", "-c", "echo once >> marker.txt"],
                    opts=RunCommandOpts(idempotency_key=key),
                )
                for _ in range(2)
            ]
        )
        assert (
            runs[0].operation_id == runs[1].operation_id
            and (await b.files.read_bytes("marker.txt")) == b"once\n"
        )
        try:
            await b.commands.run(
                ["echo", "different"], opts=RunCommandOpts(idempotency_key=key)
            )
        except ApiError as e:
            assert e.status == 409
        else:
            raise AssertionError("idempotency collision accepted")
        # A halted indexer/maintenance worker cannot stall direct foreground execution.
        docker("stop", "--time", "1", prefix + "-worker")
        try:
            r = await asyncio.wait_for(
                b.commands.run(["sh", "-c", "echo frozen > pending.txt"]), 10
            )
            assert r.exit_code == 0
            op = await client.transport.json("GET", "/operations/" + r.operation_id)
            assert op.evidence.state == "pending"
        finally:
            docker("start", prefix + "-worker")
        await until(
            lambda: client.transport.json("GET", "/operations/" + r.operation_id),
            lambda o: o.evidence.state in ("partial", "complete"),
        )
        # S3 can be independently offline at exit. The manager must keep serving other work.
        docker("stop", "--time", "1", prefix + "-objects")
        try:
            r = await asyncio.wait_for(
                b.commands.run(
                    ["cat", "pending.txt"],
                    opts=RunCommandOpts(
                        outputs=[{"path": "pending.txt", "required": True}]
                    ),
                ),
                10,
            )
            assert r.exit_code == 0
            fast = await asyncio.wait_for(b.commands.run(["echo", "still-running"]), 10)
            assert fast.exit_code == 0
        finally:
            docker("start", prefix + "-objects")
        await r.outputs.wait(timedelta(seconds=40))
        assert (await r.outputs.download("pending.txt")).bytes == b"frozen\n"
        start = await b.commands.submit(
            ["sh", "-c", "sleep 3; echo first"], RunCommandOpts()
        )
        queued = await b.commands.submit(
            ["echo", "queued"], RunCommandOpts(queue_timeout=timedelta(seconds=20))
        )
        row = await client.transport.json("GET", "/operations/" + queued.id)
        assert row.state == "waiting", row
        assert (await start.wait()).exit_code == 0 and (
            await queued.wait()
        ).exit_code == 0
        # Preserve the same store and native command through independent server and runner restart.
        bg = await b.commands.run(
            ["sh", "-c", "printf ready; sleep 15"], opts=RunCommandOpts(background=True)
        )
        docker("restart", prefix + "-api", prefix + "-runner")
        await until(lambda: b.commands.get_command_status(bg.id), lambda x: x.running)
        assert "ready" in (await b.commands.get_background_command_logs(bg.id)).content
        await b.commands.interrupt(bg.id)
        await until(
            lambda: b.commands.get_command_status(bg.id), lambda x: not x.running
        )
        template = await admin.transport.json(
            "POST", b.path + "/lifecycle/snapshot", {"name": sid}
        )
        listing = await until(
            lambda: admin.transport.json("GET", "/templates"),
            lambda x: any(i.id == template.task_id for i in x["items"]),
        )
        clone = await s.create_from_template(template_id=template.task_id)
        try:
            assert await clone.files.read_bytes("marker.txt") == b"once\n"
        finally:
            await (await clone.kill()).wait()
        trace = await s.t.json("GET", "/sessions/" + sid + "/timeline")
        assert (
            trace.summary["changed_files"]
            and trace.summary["failed_operations"] == 0
            and trace.summary["rejected_requests"] >= 1
        )
        wrong = SandboxClient(base_url=base, project_id="another", token=state["token"])
        try:
            await wrong.session(sid).connect(b.id)
        except ApiError as e:
            assert e.status in (401, 403, 404)
        else:
            raise AssertionError("cross-project visibility")
        print(
            "Recovery verified idempotency, index outage, S3 outage, queue, restarts, original background ID, snapshot restoration and project scope in %.1fs"
            % (time.monotonic() - before)
        )
    finally:
        await (await b.destroy()).wait(timedelta(seconds=40))


asyncio.run(main())
