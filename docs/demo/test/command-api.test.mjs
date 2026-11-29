import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore } from "../src/fixtures.ts";
import { advance, allocated, defaultRequest, holdsLease, submit } from "../src/model.ts";
import { submitWorkspace, changeInstance, tick } from "../src/control.ts";
import { workspaceNote, confirmExit } from "../src/model.ts";

import * as api from "../src/command-api.ts";
const project = "agent-lab", wall = 1000;
function open(patch = {}) {
  const store = { ...initialStore(), instances: [], sessions: [], runs: [], providerObjects: [] };
  const request = { ...defaultRequest(project), task: "append", managerId: "mgr-lab-docker",
    needsDiff: false, background: true, ...patch };
  const opened = submitWorkspace(store, request, "call", "box", wall);
  assert.ok(opened.run, opened.error);
  return opened;
}
const ids = (r) => [project, r.sandbox, r.receipt.commandId];
test("a finite background call releases the workspace at native start and uses one job slot", () => {
  const { store, run } = open({ scenario: "longRunning" });
  assert.ok(run.receipt.commandId);
  const next = submit(store, { ...run.request, task: "inspect", background: false }, "other", wall);
  assert.ok(next.run, next.error);
  assert.deepEqual(allocated(next.store, run.resource.id), allocated(store, run.resource.id));
  assert.equal(next.store.runs.filter(holdsLease).length, 2);
  const limited = { ...next.store, projects: next.store.projects.map((p) => p.id === project ? { ...p, parallel: 2 } : p) };
  assert.equal(submit(limited, next.run.request, "later", wall).error, "concurrency");
  assert.deepEqual(next.run.concurrentCommandIds, [run.receipt.commandId]);
});
test("command lookup reads original native exit across client disconnect without replay or renewal", () => {
  assert.equal(typeof api.getCommandStatus, "function");
  const { store, run } = open({ scenario: "disconnect" });
  const s = advance(store, wall + 6000);
  assert.equal(s.runs[0].phase, "unknown");
  const snapshot = structuredClone(s);
  const status = api.getCommandStatus(s, ...ids(run)).value;
  assert.equal(status.id, run.receipt.commandId);
  assert.equal(status.operationId, run.id);
  assert.match(status.content, /append_operation_marker/);
  assert.equal(status.running, false);
  assert.equal(status.exitCode, 0);
  assert.equal(status.startedAt, run.started);
  assert.equal(status.finishedAt, s.providerObjects[0].commands[0].endedAt);
  assert.match(api.getBackgroundCommandLogs(s, ...ids(run)).value.content, /appended/);
  assert.deepEqual(s.providerObjects[0].markers, [run.id]);
  assert.deepEqual(s, snapshot);
});
test("a finite background command freezes declared files at native exit across a disconnected receipt", () => {
  const { store, run } = open({ task: "inspect", scenario: "residualChild", outputs: [{ path: "notes.md", required: true }] });
  const box = store.instances[0];
  const write = (s, note, key, at) => {
    const before = workspaceNote(s, box);
    const call = submit(s, { ...run.request, scenario: "normal", background: false, task: "write",
      outputs: [], note, preparedWrite: { before, digest: null } }, key, at);
    assert.ok(call.run, call.error);
    return advance(call.store, at + 1700);
  };
  const first = write(store, "native version", "edit", wall + 50);
  const offline = { ...first, managers: first.managers.map((m) => m.id === run.resource.managerId ? { ...m, state: "offline" } : m) };
  const ended = advance(offline, wall + 10000);
  assert.equal(ended.runs.find((r) => r.id === run.id).phase, "unknown");
  const later = write({ ...ended, managers: first.managers }, "later edit", "later", wall + 11000);
  const reconciled = confirmExit(later, run.id, "failed");
  const blob = reconciled.outputBlobs.find((b) => b.operation === run.id);
  assert.equal(Buffer.from(blob.base64, "base64").toString(), "native version");
});

test("a later background exit captures an earlier original native write before receipt reconciliation", () => {
  const { store, run: writer } = open({ task: "append", scenario: "disconnect" });
  const reader = submit(store, { ...writer.request, task: "inspect", scenario: "residualChild",
    outputs: [{ path: "audit/operations.log", required: true }] }, "read", wall + 100);
  assert.ok(reader.run, reader.error);
  const s = advance(reader.store, wall + 10000);
  const native = s.providerObjects[0];
  assert.deepEqual(native.markers, [writer.id]);
  assert.equal(native.commands.find((c) => c.id === writer.receipt.commandId).exitCode, 0);
  assert.equal(s.runs.find((r) => r.id === writer.id).phase, "unknown");
  const delivery = s.runs.find((r) => r.id === reader.run.id).deliveries[0];
  assert.equal(delivery.state, "staged", delivery.reason);
  const blob = s.outputBlobs.find((b) => b.operation === reader.run.id);
  assert.equal(Buffer.from(blob.base64, "base64").toString(), writer.id + "\n");
});

test("an unconfirmed command writer requires its original process-tree exit by the cutoff", () => {
  const { store, run: writer } = open({ task: "append", scenario: "disconnect" });
  const reader = submit(store, { ...writer.request, task: "inspect", scenario: "residualChild",
    outputs: [{ path: "audit/operations.log", required: true }] }, "reader", wall + 100);
  assert.ok(reader.run, reader.error);
  const mid = advance(reader.store, wall + 2000);
  assert.equal(mid.runs.find((r) => r.id === writer.id).phase, "unknown");
  const object = mid.providerObjects[0];
  const future = reader.run.started + 80_000;
  for (const change of [
    { attemptId: "replaced" },
    { tree: undefined },
    { tree: { parentExitedAt: writer.started, exitedAt: null } },
    { endedAt: future, tree: { parentExitedAt: future, exitedAt: future } },
  ]) {
    const commands = object.commands.map((c) => c.id === writer.receipt.commandId ? { ...c, ...change } : c);
    const done = advance({ ...mid, providerObjects: [{ ...object, commands }] }, wall + 10000);
    const output = done.runs.find((r) => r.id === reader.run.id).deliveries[0];
    assert.equal(output.reason, "file_missing");
  }
});

test("an unconfirmed files.write supplies its original file version without a process tree", () => {
  const { store, run: reader } = open({ task: "inspect", scenario: "residualChild",
    outputs: [{ path: "notes.md", required: true }] });
  const before = workspaceNote(store, store.instances[0]);
  const note = "original file API version";
  const writer = submit(store, { ...reader.request, task: "write", scenario: "disconnect",
    background: false, outputs: [], note, preparedWrite: { before, digest: null } }, "writer", wall + 100);
  assert.ok(writer.run, writer.error);
  const done = advance(writer.store, wall + 10000);
  const receipt = done.providerObjects[0].commands.find((c) => c.id === writer.run.receipt.commandId);
  assert.equal(receipt.tree, undefined);
  assert.equal(receipt.state, "succeeded");
  assert.equal(done.runs.find((r) => r.id === writer.run.id).phase, "unknown");
  const blob = done.outputBlobs.find((b) => b.operation === reader.id);
  assert.equal(Buffer.from(blob.base64, "base64").toString(), note);
});

test("an unreconciled package contributes the bytes generated by its original execution", () => {
  const { store, run: writer } = open({ task: "package", scenario: "disconnect" });
  const reader = submit(store, { ...writer.request, task: "inspect", scenario: "residualChild",
    outputs: [{ path: "dist/app.zip", required: true }] }, "reader", wall + 100);
  assert.ok(reader.run, reader.error);
  const s = advance(reader.store, wall + 10000);
  const waiting = s.runs.find((r) => r.id === writer.id);
  assert.equal(waiting.phase, "unknown");
  const blob = s.outputBlobs?.find((b) => b.operation === reader.run.id);
  assert.ok(blob, "native package was missing from the later snapshot");
  assert.deepEqual(Buffer.from(blob.base64, "base64").subarray(0, 4), Buffer.from([0x50, 0x4b, 3, 4]));
  assert.equal(blob.base64, waiting.generatedFiles["dist/app.zip"].base64);
});

test("coalesced ticks keep a later workspace edit out of an earlier native exit snapshot", () => {
  const { store, run } = open({ task: "inspect", outputs: [{ path: "notes.md", required: true }] });
  const before = workspaceNote(store, store.instances[0]);
  const later = submit(store, { ...run.request, task: "write", note: "later", background: false,
    preparedWrite: { before, digest: null }, outputs: [] }, "later", wall + 500);
  assert.ok(later.run, later.error);
  const s = advance(later.store, wall + 10000);
  const blob = s.outputBlobs.find((b) => b.operation === run.id);
  assert.equal(Buffer.from(blob.base64, "base64").toString(), before);
  assert.equal(workspaceNote(s, s.instances[0]), "later");
});
test("foreground status is queryable but never gains a background log replay", () => {
  assert.equal(typeof api.getBackgroundCommandLogs, "function");
  const { store, run } = open({ background: false });
  assert.equal(api.getCommandStatus(store, ...ids(run)).value.running, true);
  assert.equal(api.getBackgroundCommandLogs(store, ...ids(run)).error, "foregroundLogs");
  assert.equal(api.getCommandStatus(store, project, run.sandbox, "").error, "commandNotFound");
});
test("background logs resume at UTF-8 byte boundaries and end polling returns an empty page", () => {
  assert.equal(typeof api.getBackgroundCommandLogs, "function");
  const { store, run } = open({ task: "verify" });
  const s = advance(store, wall + 6000);
  const log = api.getBackgroundCommandLogs(s, ...ids(run)).value;
  assert.match(log.content, /·/);
  assert.equal(log.cursor, Buffer.byteLength(log.content));
  const mark = Buffer.from(log.content).indexOf(Buffer.from("·"));
  assert.equal(api.getBackgroundCommandLogs(s, ...ids(run), mark + 1).error, "invalidCursor");
  assert.deepEqual(api.getBackgroundCommandLogs(s, ...ids(run), log.cursor).value,
    { content: "", cursor: log.cursor, hasMore: false });
  for (const cursor of [-1, 1.5, log.cursor + 1])
    assert.equal(api.getBackgroundCommandLogs(s, ...ids(run), cursor).error, "invalidCursor");
});
test("terminating an offline workspace retries the original background interrupt when its manager recovers", () => {
  const { store, run } = open({ scenario: "longRunning" });
  const offline = { ...store, managers: store.managers.map((m) => m.id === run.resource.managerId
    ? { ...m, state: "failed", detail: "unreachable" } : m) };
  const draining = changeInstance(offline, project, run.sandbox, "terminate").store;
  assert.equal(draining.instances[0].phase, "draining");
  assert.equal(draining.providerObjects[0].commands[0].state, "running");
  const restored = tick({ ...draining, managers: store.managers }, wall + 1000);
  assert.equal(restored.providerObjects[0].commands[0].state, "cancelled");
  const done = tick(restored, wall + 1100);
  assert.equal(done.runs[0].phase, "cancelled");
  assert.equal(done.instances[0].phase, "terminated");
});
test("background logs paginate without splitting a multibyte code point", () => {
  const { store, run } = open();
  const [o] = store.providerObjects;
  const log = "a".repeat(4095) + "中" + "🙂";
  const supplied = { ...store, providerObjects: [{ ...o, commands: [{ ...o.commands[0], backgroundLog: log }] }] };
  const first = api.getBackgroundCommandLogs(supplied, ...ids(run)).value;
  assert.equal(first.content, "a".repeat(4095));
  assert.equal(first.cursor, 4095);
  assert.equal(first.hasMore, true);
  const last = api.getBackgroundCommandLogs(supplied, ...ids(run), first.cursor).value;
  assert.deepEqual(last, { content: "中🙂", cursor: 4102, hasMore: false });
});
test("a log page preserves U+FEFF at the exact byte offset after its previous page", () => {
  const { store, run } = open();
  const [o] = store.providerObjects;
  const log = "a".repeat(4096) + "\uFEFFx";
  const supplied = { ...store, providerObjects: [{ ...o, commands: [{ ...o.commands[0], backgroundLog: log }] }] };
  const first = api.getBackgroundCommandLogs(supplied, ...ids(run)).value;
  assert.equal(first.cursor, 4096);
  const last = api.getBackgroundCommandLogs(supplied, ...ids(run), first.cursor).value;
  assert.equal(last.cursor, 4100);
  assert.deepEqual(Buffer.from(last.content), Buffer.from([0xef, 0xbb, 0xbf, 0x78]));
  assert.equal(first.content + last.content, log);
});
test("plain SSH and reclaimed or unauthorized native targets never dispatch a command query", () => {
  const { store, run } = open({ task: "inspect", background: false, backend: "ssh", managerId: "mgr-lab-ssh",
    connection: { host: "build.example.invalid", credentialRef: "vault/test", trustRef: "trust/test" } });
  assert.equal(run.receipt.commandId, null);
  assert.equal(api.getCommandStatus(store, project, run.sandbox, "unknown").error, "commandUnsupported");
  const managed = open();
  const expired = { ...managed.store, clock: managed.store.instances[0].expires };
  assert.equal(api.getCommandStatus(expired, ...ids(managed.run)).error, "commandUnavailable");
  const revoked = { ...managed.store, projects: managed.store.projects.map((p) => ({ ...p, managerIds: [] })) };
  assert.equal(api.interruptCommand(revoked, ...ids(managed.run)).error, "scope");
  assert.equal(api.interruptCommand(revoked, ...ids(managed.run)).store, revoked);
});
test("status, logs and interrupt require the original scoped manager, object and command", () => {
  assert.equal(typeof api.interruptCommand, "function");
  const { store, run } = open({ scenario: "longRunning" });
  const [obj] = store.providerObjects;
  for (const patch of [
    { creationKey: "other" }, { externalId: "other" }, { nodeId: "other" }, { sourceKey: "other" },
    { commands: [{ ...obj.commands[0], attemptId: "other" }] }, { state: "deleted" },
  ]) {
    const foreign = { ...store, providerObjects: [{ ...obj, ...patch }] };
    for (const f of [api.getCommandStatus, api.getBackgroundCommandLogs, api.interruptCommand])
      assert.equal(f(foreign, ...ids(run)).error, "commandUnavailable");
    assert.equal(api.interruptCommand(foreign, ...ids(run)).store, foreign);
  }
  assert.equal(api.getCommandStatus(store, "other", run.sandbox, run.receipt.commandId).error, "commandNotFound");
  const changed = api.interruptCommand(store, ...ids(run));
  assert.ok(!changed.error, changed.error);
  assert.equal(changed.store.providerObjects[0].commands.length, 1);
  const stopped = advance(changed.store, wall + 100);
  assert.equal(stopped.runs[0].phase, "cancelled");
  assert.equal(api.getCommandStatus(stopped, ...ids(run)).value.exitCode, null);
  assert.equal(api.interruptCommand(stopped, ...ids(run)).store, stopped);
});
