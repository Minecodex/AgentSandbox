import asyncio, os
from agentsandbox import SandboxClient


async def main():
    c = SandboxClient(
        base_url=os.environ["ASB_TEST_URL"],
        project_id="acceptance",
        token=os.environ["ASB_TEST_TOKEN"],
    )
    session = c.session("authorized-hosts")
    local = await session.attach_local(manager_id="test-local")
    v = await local.commands.run(["id", "-u"])
    assert v.exit_code == 0 and v.logs.stdout[0].text.strip() == "65534"
    await local.files.write_text("host.txt", "verified")
    assert await local.files.read_bytes("host.txt") == b"verified"
    live_shell = await local.commands.create_session()
    assert live_shell
    assert (await (await local.destroy()).wait()).action == "detach"
    ssh = await session.attach_ssh(
        manager_id="test-ssh",
        host="fixture",
        credential_ref="fixture-client",
        trust_ref="fixture-host",
    )
    v = await ssh.commands.run(["sh", "-c", "printf ssh-receipt; exit 23"])
    assert v.exit_code == 23 and v.id is None and v.error.source == "ssh_receipt"
    assert v.logs.stdout[0].text == "ssh-receipt"
    assert (await (await ssh.destroy()).wait()).action == "detach"
    print(
        "Linux workstation and verified-host-key OpenSSH returned actual results and detached"
    )


asyncio.run(main())
