"""Observe execution versus asynchronous indexing in the isolated test deployment."""

import asyncio, json, os, subprocess, time, uuid, statistics
from pathlib import Path
from agentsandbox import SandboxClient

s = json.loads(Path("artifacts/live/run.json").read_text())
client = SandboxClient(base_url=s["url"], project_id="acceptance", token=s["token"])


def worker(action):
    subprocess.run(
        ["docker", action, s["prefix"] + "-worker"],
        stdout=subprocess.DEVNULL,
        check=True,
    )


async def main():
    session = client.session("timing-" + uuid.uuid4().hex[:10])
    box = await session.create_container(
        manager_id="test-docker",
        image="rust:1.97.1-slim-bookworm",
        cpu=0.25,
        memory_gib=0.125,
        disk_gib=1,
    )

    async def invoke():
        t = time.monotonic()
        r = await box.commands.run(["echo", "timed"])
        finish = time.monotonic()
        assert r.exit_code == 0
        return r.operation_id, finish, round((finish - t) * 1000)

    async def delivered(op):
        while True:
            meta = await session.t.json("GET", "/operations/" + op)
            if meta.evidence["streams"] and all(
                v.final is not None and v.watermark == v.final
                for v in meta.evidence["streams"]
            ):
                return time.monotonic()
            await asyncio.sleep(0.05)

    try:
        normal = []
        for _ in range(3):
            op, t, m = await invoke()
            v = await asyncio.wait_for(delivered(op), 10)
            normal.append(
                {"sdk_ms": m, "receipt_to_index_observed_ms": round(1000 * (v - t))}
            )
        worker("stop")
        backlog = []
        try:
            for _ in range(3):
                op, t, m = await asyncio.wait_for(invoke(), 10)
                assert (
                    await session.t.json("GET", "/operations/" + op)
                ).evidence.state == "pending"
                backlog.append((op, t, m))
        finally:
            worker("start")
        recovered = []
        for op, t, m in backlog:
            v = await asyncio.wait_for(delivered(op), 15)
            recovered.append(
                {"sdk_ms": m, "receipt_to_index_observed_ms": round(1000 * (v - t))}
            )
        print(
            json.dumps(
                {
                    "normal": normal,
                    "index_paused_then_resumed": recovered,
                    "unit": "ms",
                    "measurement": "single private test deployment; polling observation",
                },
                indent=2,
            )
        )
    finally:
        await (await box.destroy()).wait()


asyncio.run(main())
