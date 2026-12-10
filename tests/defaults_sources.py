import asyncio
import json
import subprocess
import time
import uuid
from pathlib import Path
from agentsandbox import SandboxClient, ApiError
from agentsandbox.source import capture
from urllib.request import Request, urlopen

run = json.loads(Path("artifacts/live/run.json").read_text())
project = "defaults-" + uuid.uuid4().hex[:10]
admin = SandboxClient(base_url=run["url"], project_id=project, token=run["admin"])
fixture = json.loads(
    subprocess.check_output(["python", "tests/source_fixture.py"], text=True)
)
config = dict(
    manager_ids=["test-docker", "test-local", "test-ssh"],
    default_manager_id="test-docker",
    default_runtime="docker",
    resources=dict(cpu=0.25, memory_gib=0.2, disk_gib=2),
    image="rust:1.97.1-slim-bookworm",
    ttl_minutes=17,
    parallel=4,
)


async def save():
    request = Request(
        run["url"] + "/admin/projects",
        method="POST",
        headers={
            "Authorization": "Bearer " + run["admin"],
            "Content-Type": "application/json",
        },
        data=json.dumps(dict(id=project, name=project, config=config)).encode(),
    )
    with urlopen(request, timeout=10) as response:
        assert response.status == 200


async def main():
    await save()
    session = admin.session(
        "defaults",
        labels=[{"key": "title", "value": "Default inheritance and executable source"}],
    )
    box = await session.create_container(cpu=0.125)
    try:
        record = await admin.transport.json("GET", box.path)
        assert record.resources == dict(cpu=0.125, memory_gib=0.2, disk_gib=2), record
        template = await admin.transport.json(
            "POST",
            "/templates",
            dict(
                name="partial-template",
                spec=dict(runtime="docker", resources=dict(memory_gib=0.3)),
            ),
        )
        clone = await session.create_from_template(template_id=template.id, cpu=0.15)
        try:
            assert (await admin.transport.json("GET", clone.path)).resources == dict(
                cpu=0.15, memory_gib=0.3, disk_gib=2
            )
        finally:
            await (await clone.destroy()).wait()
    finally:
        await (await box.destroy()).wait()
    config.update(default_manager_id="test-local", default_runtime="local")
    await save()
    local = await session.create_container()
    try:
        assert (await admin.transport.json("GET", local.path)).runtime == "local"
        assert (await local.commands.run(["id", "-u"])).logs.stdout[
            0
        ].text.strip() == "65534"
    finally:
        await (await local.destroy()).wait()
    config.update(
        default_manager_id="test-ssh",
        default_runtime="ssh",
        ssh=dict(
            host="fixture", credential_ref="fixture-client", trust_ref="fixture-host"
        ),
    )
    await save()
    remote = await session.create_container()
    try:
        assert (await remote.commands.run(["echo", "inherited-ssh"])).exit_code == 0
    finally:
        await (await remote.destroy()).wait()
    config.update(default_manager_id="test-docker", default_runtime="docker")
    await save()
    source = dict(kind="git", repository=fixture["directory"], commit=fixture["commit"])
    gitbox = await session.create_container(workspace_source=source)
    try:
        assert (
            await admin.transport.json("GET", gitbox.path)
        ).workspace_source.source_id
        assert (await gitbox.commands.run(["./run.sh"])).logs.stdout[
            0
        ].text == "SDK-SOURCE"
        assert (
            await gitbox.commands.run(["stat", "-c", "%a:%u", "run.sh"])
        ).logs.stdout[0].text.strip() == "755:65534"
        await gitbox.commands.run(["chmod", "640", "readme.txt"])
        snap = await admin.transport.json(
            "POST", gitbox.path + "/lifecycle/snapshot", {"name": "permissions"}
        )
        end = time.monotonic() + 30
        while not any(
            t.id == snap.task_id
            for t in (await admin.transport.json("GET", "/templates"))["items"]
        ):
            assert time.monotonic() < end
            await asyncio.sleep(0.15)
        restored = await session.create_from_template(template_id=snap.task_id)
        try:
            assert (await restored.commands.run(["./run.sh"])).exit_code == 0
            assert (
                await restored.commands.run(["stat", "-c", "%a", "readme.txt"])
            ).logs.stdout[0].text.strip() == "640"
        finally:
            await (await restored.destroy()).wait()
    finally:
        await (await gitbox.destroy()).wait()
    work = await session.create_container(
        workspace_source=dict(
            kind="worktree", directory=fixture["directory"], include_untracked=[]
        )
    )
    try:
        assert (await work.commands.run(["./run.sh"])).exit_code == 0
    finally:
        await (await work.destroy()).wait()
    assert capture(source)["files"][1]["mode"] == 0o755
    invalid = capture(source)
    invalid["session_id"] = "permissions-rejected"
    invalid["files"][0]["mode"] = 0o4755
    try:
        await admin.transport.json("POST", "/workspace-sources", invalid)
    except ApiError as error:
        assert error.status == 422
    else:
        raise AssertionError("Special permission bits were accepted")
    print(
        "Real defaults verified partial resources, template overlays, inherited Local/SSH, Git/worktree execution and permission-preserving snapshot recovery"
    )
    await admin.close()


asyncio.run(main())
