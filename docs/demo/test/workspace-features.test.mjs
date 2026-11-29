import { test } from "node:test";
import assert from "node:assert/strict";
import { createInstance, changeInstance, tick } from "../src/control.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { defaultRequest } from "../src/model.ts";
import { providerObject, storeObject } from "../src/provider-ledger.ts";
import { submitWithWait } from "../src/workspace-queue.ts";

const project = "agent-lab", managerId = "mgr-lab-docker", wall = 1_000_000;
function box(extra = {}) {
  const base = { ...initialStore(), instances: [], runs: [], providerObjects: [], lastTickWall: wall };
  const input = { project, managerId, name: "workspace", backend: "docker", ttl: 30, ...extra };
  const result = createInstance(base, input);
  assert.ok(result.id, result.error);
  const request = { ...defaultRequest(project), managerId, backend: "docker", needsDiff: false,
    scenario: "normal", instance: result.id };
  return { s: result.store, id: result.id, base, input, request };
}
test("create clones metadata, fingerprints key order, and rejects invalid maps before allocating", async () => {
  const metadata = { project: "user data", team: "search" };
  const { s, id, base, input } = box({ metadata, idempotencyKey: "open-1" });
  metadata.team = "changed";
  assert.deepEqual(s.instances[0].metadata, { project: "user data", team: "search" });
  assert.equal(s.instances[0].project, project);
  assert.equal(createInstance(s, { ...input, metadata: { team: "search", project: "user data" } }).id, id);
  assert.equal(createInstance(s, input).error, "idempotencyConflict");
  for (const bad of [null, [], { a: null }, { a: 1 }, { "opensandbox.io/a": "x" }, { "agentsandbox.io/a": "x" }]) {
    const result = createInstance(base, { ...input, metadata: bad });
    assert.equal(result.error, "invalidMetadata");
    assert.equal(result.store, base);
  }
});
test("patch preserves omissions, deletes nulls and safely handles arbitrary own keys", async () => {
  const { setSandboxMetadata, metadataMatches } = await import("../src/sandbox-metadata.ts");
  const { s, id, request } = box({ metadata: { keep: "1", obsolete: "x" } });
  const started = submitWithWait(s, { ...request, task: "inspect" }, "inspect", undefined, wall);
  assert.ok(started.run, started.error);
  const patch = JSON.parse('{"obsolete":null,"__proto__":"safe","constructor":"yes","project":"unrelated"}');
  const changed = setSandboxMetadata(started.store, project, id, patch);
  const instance = changed.store.instances[0];
  assert.equal(instance.project, project);
  assert.deepEqual(Object.entries(instance.metadata).sort(), [["__proto__","safe"],["constructor","yes"],["keep","1"],["project","unrelated"]]);
  assert.equal(instance.history.at(-1).action, "metadata");
  assert.equal(metadataMatches(instance.metadata, "__proto__", "safe"), true);
  assert.equal(metadataMatches({}, "constructor", ""), false);
  assert.equal(setSandboxMetadata(changed.store, project, id, {}).store, changed.store);
  assert.equal(setSandboxMetadata(changed.store, "atlas-search", id, patch).store, changed.store);
  const revoked = { ...changed.store, projects: changed.store.projects.map(p => p.id === project ? { ...p, managerIds: [] } : p) };
  assert.equal(setSandboxMetadata(revoked, project, id, patch).error, "scope");
  const bad = setSandboxMetadata(changed.store, project, id, { keep: "oops", "opensandbox.io/a": null });
  assert.equal(bad.error, "invalidMetadata");
  assert.equal(bad.store, changed.store);
  assert.deepEqual(started.run.sandboxMetadata, { keep: "1", obsolete: "x" });
});
test("shell cwd/env persist only for the original shell after restart; unsupported syntax fails without state changes", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { s, id, request } = box();
  const a = api.createShellSession(s, project, id, "/workspace/folder");
  const b = api.createShellSession(a.store, project, id);
  assert.ok(a.id && b.id && a.id !== b.id);
  let state = b.store, n = 0;
  function run(shellSessionId, shellCommand, extra = {}) {
    const at = wall + n++ * 6000;
    const issued = submitWithWait(state, { ...request, task: "shell", shellSessionId, shellCommand, ...extra }, "call-" + n, undefined, at);
    assert.ok(issued.run, issued.error);
    state = tick(issued.store, at + 5000);
    return state.runs.find(r => r.id === issued.run.id);
  }
  assert.equal(run(a.id, "export DEMO='hello world'; cd ..").exitCode, 0);
  state = restoreStore(JSON.stringify(state));
  assert.equal("env" in api.getShellSession(state, project, id, a.id).value, false);
  const show = run(a.id, 'echo "$DEMO"; pwd');
  assert.equal(show.outbox.find(e => e.kind === "output").value, "hello world\n/workspace");
  assert.equal(run(b.id, 'echo "$DEMO"; pwd').shellResult.stdout, "\n/workspace");
  assert.equal(run(a.id, "export DEMO=wrong; not_supported").exitCode, 127);
  assert.equal(run(a.id, 'echo "$DEMO"').shellResult.stdout, "hello world");
  assert.equal(run(a.id, 'unset DEMO\necho "$DEMO"').shellResult.stdout, "");
  const ordinary = run(undefined, undefined, { task: "inspect" });
  assert.equal(ordinary.shellResult, undefined);
  assert.equal(api.getShellSession(state, "atlas-search", id, a.id).value, undefined);
  assert.ok(submitWithWait(state, { ...request, task:"shell", shellSessionId:a.id, shellCommand:"pwd", background:true }, "bg", undefined, wall).error);
});
test("busy shell deletion waits for original cancellation and prohibits subsequent dispatch", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { s, id, request } = box();
  const shell = api.createShellSession(s, project, id);
  const q = { ...request, task:"shell", shellSessionId:shell.id, shellCommand:"export SECRET=hello", scenario:"longRunning" };
  const result = submitWithWait(shell.store, q, "busy", undefined, wall);
  assert.ok(result.run, result.error);
  const closing = api.deleteShellSession(result.store, project, id, shell.id);
  assert.equal(api.getShellSession(closing.store, project, id, shell.id).value.phase, "closing");
  assert.equal(closing.store.runs[0].receipt.cancel, "requested");
  assert.equal(submitWithWait(closing.store, q, "next", undefined, wall).error, "shellUnavailable");
  const done = tick(closing.store, wall + 1000);
  assert.equal(done.shellSessions.find(row => row.id === shell.id).phase, "closed");
  assert.deepEqual(done.shellSessions.find(row => row.id === shell.id).env, {});
});
test("replacement, lease expiration and termination invalidate shell identity; transient disconnection does not replace it", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { s, id } = box();
  const shell = api.createShellSession(s, project, id), native = providerObject(shell.store, project, id);
  const replace = storeObject(shell.store, { ...native, creationKey:"replacement" });
  assert.equal(api.getShellSession(replace, project, id, shell.id).error, "shellUnavailable");
  assert.equal(api.expireShellSessions(replace).shellSessions[0].phase, "closed");
  const expired = { ...shell.store, clock: shell.store.instances[0].expires };
  assert.equal(api.getShellSession(expired, project, id, shell.id).error, "shellUnavailable");
  assert.equal(api.expireShellSessions(expired).shellSessions[0].phase, "closed");
  assert.equal(changeInstance(shell.store, project, id, "terminate").store.shellSessions[0].phase, "closed");
  const unavailable = { ...shell.store, managers: shell.store.managers.map(m => m.id === managerId ? { ...m, state: "disabled" } : m) };
  assert.equal(api.getShellSession(unavailable, project, id, shell.id).value, undefined);
  assert.equal(api.expireShellSessions(unavailable), unavailable);
  const sibling = createInstance(shell.store, { project, managerId, name:"sibling", backend:"docker", ttl:30 });
  assert.equal(api.getShellSession(sibling.store, project, sibling.id, shell.id).error, "shellUnavailable");
  for (const override of [{backend:"windows"}, {backend:"ssh"}]) {
    const changed = {...s, instances:s.instances.map(x=>({...x,...override})),
      resources:s.resources.map(x=>x.id === s.instances[0].resourceId && override.backend === "ssh" ? {...x,collector:"ssh"} : x)};
    assert.equal(api.createShellSession(changed, project, id).error, "shellUnsupported");
  }
});

test("queued shell operations observe previous successful state and revalidate a deleted session at dispatch", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { s, id, request } = box();
  const a = api.createShellSession(s, project, id);
  const b = api.createShellSession(a.store, project, id);
  const q = { ...request, task: "shell", shellSessionId: a.id };
  const first = submitWithWait(b.store, { ...q, shellCommand: "export X='two words'; cd /tmp" }, "first", undefined, wall);
  const read = submitWithWait(first.store, { ...q, shellCommand: 'echo "$X"; pwd' }, "read", undefined, wall);
  const denied = submitWithWait(read.store, { ...q, shellSessionId: b.id, shellCommand:"pwd" }, "later", undefined, wall);
  assert.ok(read.queued && denied.queued);
  const closed = api.deleteShellSession(denied.store, project, id, b.id);
  let next = tick(closed.store, wall + 5_000);
  next = tick(next, wall + 10_000);
  assert.equal(next.runs.find(r => r.id === read.queued.id).shellResult.stdout, "two words\n/tmp");
  assert.equal(next.queue.find(r => r.id === denied.queued.id).error, "shellUnavailable");
  const ledger = providerObject(next, project, id).commands;
  assert.deepEqual(ledger.map(c => c.operationId), [first.run.id, read.queued.id]);
});

test("retention erases native shell records when the owning instance is removed", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { pruneSessionHistory, sessionRetentionMs } = await import("../src/session-retention.ts");
  const { s, id } = box();
  const a = api.createShellSession(s, project, id);
  const gone = changeInstance(a.store, project, id, "terminate").store;
  const aged = pruneSessionHistory({ ...gone, clock:gone.clock + sessionRetentionMs + 1 });
  assert.equal(aged.instances.some(i => i.id === id), false);
  assert.equal(aged.shellSessions.some(row => row.id === a.id), false);
});

test("offline lexer handles literal separators and refuses unsupported syntax or excessive variable expansion", async () => {
  const { shellFixture } = await import("../src/shell-fixture.ts");
  const start = { cwd: "/workspace", env: {} };
  const rendered = shellFixture(start, "export X='line;one\nline two'\necho \"$X\"; echo '$X'");
  assert.equal(rendered.stdout, "line;one\nline two\n$X");
  for (const command of ['echo "$(pwd)"', 'pwd && pwd', 'echo bad | pwd', "echo 'open", "export X=1;" + "export X=$X$X;".repeat(21)]) {
    const result = shellFixture(start, command);
    assert.equal(result.exitCode, 127);
    assert.deepEqual(result.next, start);
  }
});

for (const input of ["cd /tmp; cd -; pwd", "export DEMO=kept;; pwd", 'export DIR="two words"; cd $DIR']) {
  test("unsupported fixture form rolls back: " + input, async () => {
    const { shellFixture } = await import("../src/shell-fixture.ts");
    const start = { cwd: "/workspace", env: {} };
    const failure = shellFixture(start, input);
    assert.equal(failure.exitCode, 127);
    assert.deepEqual(failure.next, start);
    const success = shellFixture(start, 'export DIR="two words"; cd "$DIR";\npwd;');
    assert.equal(success.exitCode, 0);
    assert.equal(success.stdout, "/workspace/two words");
  });
}

test("bound metadata snapshot uses the original instance even when its metadata field is absent", () => {
  const { s, request } = box();
  const legacy = { ...s, instances: s.instances.map(({ metadata, ...instance }) => instance) };
  const issued = submitWithWait(legacy, { ...request, task:"inspect", metadata:{team:"call"} }, "bound", undefined, wall);
  assert.ok(issued.run, issued.error);
  assert.deepEqual(issued.run.sandboxMetadata, {});
  assert.equal(issued.store.instances[0].metadata, undefined);
});

test("initial directory and per-command override enforce the same shell fixture state budget", async () => {
  const api = await import("../src/shell-sessions.ts");
  const { s, id, request } = box();
  const path = "/" + "a".repeat(1024 * 1024);
  const bad = api.createShellSession(s, project, id, path);
  assert.equal(bad.error, "invalidShell");
  assert.equal(bad.store, s);
  const session = api.createShellSession(s, project, id);
  const issued = submitWithWait(session.store, { ...request, task: "shell", shellSessionId:session.id,
    shellCommand:"pwd", shellCwd:path }, "oversized", undefined, wall);
  assert.equal(issued.error, "invalidShell");
  assert.equal(issued.store, session.store);
});
