import asyncio, json, time, os
from pathlib import Path
from agentsandbox import SandboxClient, RunCommandOpts

s = json.loads(Path("artifacts/live/run.json").read_text())
c = SandboxClient(base_url=s["url"], project_id="acceptance", token=s["token"])
session = c.session("metrics-proof")


async def samples(box, condition):
    end = time.monotonic() + 50
    while time.monotonic() < end:
        rows = (await c.transport.json("GET", box.path + "/metrics"))["items"]
        if rows and condition(rows[-1]):
            return rows[-1]
        await asyncio.sleep(0.25)
    raise AssertionError("sample not observed")


async def main():
    b = await session.create_container(
        manager_id="test-docker",
        image="rust:1.97.1-slim-bookworm",
        name="workload-metrics-check",
        cpu=0.25,
        memory_gib=0.125,
        disk_gib=1,
    )
    try:
        r = await samples(b, lambda v: v.cpu_percent is not None)
        assert (
            r.scope == "container"
            and r.memory_total_bytes == 134217728
            and r.memory_used_bytes > 0
            and r.disk.scope == "workspace_filesystem"
            and r.disk.total_bytes > 0
        )
        print(
            "Scoped live container sample validated",
            r.scope,
            r.cpu_denominator,
            r.memory_total_bytes,
        )
    finally:
        await (await b.destroy()).wait()
    ssh = await session.attach_ssh(
        manager_id="test-ssh",
        host="fixture",
        credential_ref="fixture-client",
        trust_ref="fixture-host",
    )
    try:
        r = await samples(ssh, lambda v: v.scope == "ssh_uninstrumented")
        assert r.cpu_percent is None and r.memory_used_bytes is None and r.disk is None
    finally:
        await (await ssh.destroy()).wait()
    denied = await session.run_once(
        ["sh", "-c", "test ! -e /sys/class/net/eth0"],
        environment={
            "manager_id": "test-docker",
            "image": "rust:1.97.1-slim-bookworm",
            "cpu": 0.25,
            "memory_gib": 0.125,
            "disk_gib": 1,
        },
        opts=RunCommandOpts(network={"mode": "deny"}),
    )
    assert denied.exit_code == 0
    print(
        "Uninstrumented SSH metrics remain unknown; one-shot network deny verified on the actual container"
    )


asyncio.run(main())
