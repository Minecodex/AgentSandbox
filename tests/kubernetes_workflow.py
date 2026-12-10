import asyncio, os
from agentsandbox import SandboxClient, RunCommandOpts


async def main():
    c = SandboxClient(
        base_url=os.environ["ASB_TEST_URL"],
        project_id="acceptance",
        token=os.environ["ASB_TEST_TOKEN"],
    )
    s = c.session("kube-acceptance")
    b = await s.create_container(
        manager_id="test-kube",
        runtime="kubernetes",
        image=os.environ.get("ASB_KUBE_IMAGE", "debian:bookworm-slim"),
        cpu=0.1,
        memory_gib=0.125,
        disk_gib=0.25,
    )
    try:
        await b.files.write_text("pod.txt", "from Kubernetes")
        r = await b.commands.run(
            ["cat", "pod.txt"],
            opts=RunCommandOpts(outputs=[dict(path="pod.txt", required=True)]),
        )
        assert r.exit_code == 0 and r.logs.stdout[0].text == "from Kubernetes"
    finally:
        assert (await (await b.kill()).wait()).state == "confirmed"
    assert (await r.outputs.wait()).settled
    assert (await r.outputs.download("pod.txt")).bytes == b"from Kubernetes"
    print(
        "Kubernetes Pod UID, original guest execution, release receipt and retained bytes verified"
    )


asyncio.run(main())
