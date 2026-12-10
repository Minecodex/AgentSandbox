import asyncio, os, sys, hashlib, uuid
from datetime import timedelta
from agentsandbox import SandboxClient, RunCommandOpts, ClientWaitTimeout, ApiError


async def main():
    client = SandboxClient(
        base_url=os.environ["ASB_TEST_URL"],
        project_id="acceptance",
        token=os.environ["ASB_TEST_TOKEN"],
    )
    s = client.session(
        "docker-verification", labels=[{"key": "title", "value": "真实 Docker 读改测"}]
    )
    box = await s.create_container(
        manager_id="test-docker",
        image=os.environ["ASB_TEST_IMAGE"],
        cpu=0.30,
        memory_gib=0.20,
        disk_gib=1,
    )
    step = "docker-step-" + uuid.uuid4().hex
    check = await box.commands.run(["pwd"])
    assert check.exit_code == 0 and "/workspace" in check.logs.stdout[0].text
    # The workload executes its own tests before and after an SDK edit.
    await box.files.write_text("answer.sh", "printf 41")
    await box.files.write_text(
        "test.sh",
        'set -eu\n[ "$(sh answer.sh)" = 42 ]\nprintf "project tests passed\\n"\n',
    )
    before_edit = await box.commands.run(["sh", "test.sh"])
    assert before_edit.exit_code != 0
    assert await box.files.read_bytes("answer.sh") == b"printf 41"
    await box.files.write_text("answer.sh", "printf 42")
    after_edit = await box.commands.run(["sh", "test.sh"])
    assert (
        after_edit.exit_code == 0
        and "project tests passed" in after_edit.logs.stdout[0].text
    )
    first = await s.t.json("GET", "/operations/" + check.operation_id)
    last = await s.t.json("GET", "/operations/" + after_edit.operation_id)
    assert first.placement.ready_at == last.placement.ready_at
    assert first.placement.object_created_at == last.placement.object_created_at
    assert (
        first.placement.ready_at
        and first.placement.ready_at != last.execution.started_at
    )
    put = await box.files.write_text("notes.md", "first\n")
    run = await box.commands.run(
        ["sh", "-c", "printf second >> notes.md; cat notes.md"],
        opts=RunCommandOpts(
            idempotency_key=step,
            outputs=[
                {"path": "missing", "required": True},
                {"path": "notes.md", "required": True},
            ],
        ),
    )
    assert run.exit_code == 0 and run.logs.stdout[0].text == "first\nsecond"
    same = await box.commands.run(
        ["sh", "-c", "printf second >> notes.md; cat notes.md"],
        opts=RunCommandOpts(
            idempotency_key=step,
            outputs=[
                {"path": "missing", "required": True},
                {"path": "notes.md", "required": True},
            ],
        ),
    )
    assert same.operation_id == run.operation_id
    assert await box.files.read_bytes("notes.md") == b"first\nsecond"
    failed = await box.commands.run(["sh", "-c", "echo diagnostic >&2; exit 17"])
    assert (
        failed.exit_code == 17
        and failed.error.code == "CommandExecError"
        and failed.logs.stderr
    )
    sh = await box.commands.create_session()
    assert (
        await box.commands.run_in_session(sh, "export AGENT_VALUE=retained; cd /tmp")
    ).exit_code == 0
    follow = await box.commands.run_in_session(
        sh, 'printf "%s:%s" "$AGENT_VALUE" "$PWD"'
    )
    assert follow.logs.stdout[0].text == "retained:/tmp", follow
    await box.commands.delete_session(sh)
    async def closed_shell():
        while (await s.t.json("GET", box.path + "/shell-sessions/" + sh)).state != "closed":
            await asyncio.sleep(0.1)
    await asyncio.wait_for(closed_shell(), 15)
    bg = await box.commands.run(
        ["sh", "-c", "echo ready; sleep 25"], opts=RunCommandOpts(background=True)
    )
    assert bg.id and bg.exit_code is None
    other = await client.session("second-session").connect(box.id)
    assert (await other.commands.get_command_status(bg.id)).running
    assert (await other.commands.run(["echo", "overlap"])).exit_code == 0
    overlap = await other.commands.run(["sh", "-c", "echo overlapping > overlap.txt"])
    receipt = await s.t.json("GET", "/operations/" + overlap.operation_id)
    assert bg.id in receipt.concurrent_command_ids
    release = await other.destroy()
    assert release.state in ("pending", "confirmed") and other.closed
    confirmed = await release.wait()
    assert confirmed.state == "confirmed" and confirmed.action == "delete"
    report = await run.outputs.wait()
    assert report.settled and report.state == "failed"
    artifact = await run.outputs.download("notes.md")
    assert (
        artifact.download_status == "downloaded"
        and artifact.bytes == b"first\nsecond"
        and hashlib.sha256(artifact.bytes).hexdigest() == artifact.sha256
    )
    timeline = await s.t.json("GET", "/sessions/docker-verification/timeline")
    assert timeline.title == "真实 Docker 读改测" and any(
        e["kind"] == "evidence"
        and e["event"]["kind"] == "file"
        and e["event"].get("path") == "notes.md"
        for e in timeline.events
    )
    once = await s.run_once(
        ["echo", "one-shot"],
        environment={
            "manager_id": "test-docker",
            "image": os.environ["ASB_TEST_IMAGE"],
            "cpu": 0.30,
            "memory_gib": 0.20,
            "disk_gib": 1,
        },
    )
    assert once.exit_code == 0
    print(
        "Docker / Python: real commands, file diff, deduplication, exit 17, persistent Shell, overlapping background command, release and post-release output passed",
        flush=True,
    )


asyncio.run(main())
