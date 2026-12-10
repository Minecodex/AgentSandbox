import asyncio
import json
import os
import subprocess
import time
import uuid
from datetime import timedelta
from pathlib import Path
from agentsandbox import SandboxClient, RunCommandOpts, ApiError

s = json.loads(Path("artifacts/live/run.json").read_text())
c = SandboxClient(base_url=s["url"], project_id="acceptance", token=s["token"])
p = "proof-" + uuid.uuid4().hex[:12]


async def poll(fn, test, timeout=70):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        r = await fn()
        if test(r):
            return r
        await asyncio.sleep(0.2)
    raise AssertionError("expected observed transition")


def sql(statement):
    return subprocess.check_output(
        [
            "docker",
            "exec",
            s["prefix"] + "-db",
            "psql",
            "-U",
            "asb",
            "-Atqc",
            statement,
        ],
        text=True,
    ).strip()


async def main():
    session = c.session(p, labels=[{"key": "title", "value": "Native evidence"}])
    box = await session.create_container(
        manager_id="test-docker",
        image="rust:1.97.1-slim-bookworm",
        cpu=0.25,
        memory_gib=0.125,
        disk_gib=1,
    )
    try:
        handle = await box.commands.submit(
            ["sh", "-c", "echo first; sleep 2; echo last"]
        )
        entries = [e async for e in handle.iter_output()]
        assert entries[-1].event == "end" and "first" in "".join(
            e.data.content for e in entries if e.event == "stdout"
        ), entries
        result = await handle.wait()
        assert result.exit_code == 0
        net = await box.commands.run(
            ["bash", "-c", "exec 3<>/dev/tcp/objects/8333; sleep 2; exec 3>&-"]
        )
        assert net.exit_code == 0, net
        ev = await poll(
            lambda: c.transport.json(
                "GET", "/operations/" + net.operation_id + "/evidence"
            ),
            lambda x: any(e.kind == "network" for e in x["items"]),
        )
        assert any(":8333" in e.summary for e in ev["items"] if e.kind == "network")
        report = await box.commands.run(
            ["sh", "-c", "printf archive > archived.txt"],
            opts=RunCommandOpts(outputs=[dict(path="archived.txt", required=True)]),
        )
        assert (await report.outputs.wait()).settled
        start = time.monotonic()
        release = await box.destroy()
        assert (await release.wait()).state == "confirmed"
        # Move only this generated test session past its retention boundary in the isolated database.
        sql(
            "UPDATE asb_sessions SET touched=now()-interval '8 days' WHERE project='acceptance' AND id='"
            + p
            + "'"
        )
        try:
            await report.outputs.download("archived.txt")
        except ApiError as e:
            assert e.status == 404
        else:
            raise AssertionError("expired file remained accessible")
        await poll(
            lambda: asyncio.to_thread(
                sql,
                "SELECT count(*) FROM asb_ops WHERE project='acceptance' AND session='"
                + p
                + "'",
            ),
            lambda n: n == "0",
            45,
        )
    finally:
        if not box.closed:
            await (await box.destroy()).wait()
    ssh = await c.session(p + "-ssh").attach_ssh(
        manager_id="test-ssh",
        host="fixture",
        credential_ref="fixture-client",
        trust_ref="fixture-host",
    )
    h = await ssh.commands.submit(["sleep", "80"])
    await poll(
        lambda: c.transport.json("GET", "/operations/" + h.id),
        lambda v: v.execution.state == "running",
    )
    released = await ssh.destroy()
    terminal = await asyncio.wait_for(h.wait(), 80)
    assert (
        terminal.exit_code == 1
        and terminal.error.code == "ssh_retries_exhausted"
        and terminal.error.remote_exit_code is None
        and terminal.finished_at is None
    )
    op = await c.transport.json("GET", "/operations/" + h.id)
    assert [r.result for r in op.execution.ssh_recovery.attempts] == ["timed_out"] * 5
    receipt = await released.wait(timedelta(seconds=20))
    assert (
        receipt.state == "confirmed"
        and receipt.action == "detach"
        and not receipt.command_stop_confirmed
    )
    print(
        "Verified foreground output stream, observed socket destination, immediate seven-day cutoff, durable GC and five original-channel SSH receipt checks"
    )


asyncio.run(main())
