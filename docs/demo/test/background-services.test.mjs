import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  finishOutputUpload,
  outputDigest,
  pendingOutputUploads,
  readConsoleOutput,
} from "../src/operation-outputs.ts";
import { filesForInstance } from "../src/workspace-source.ts";
import { test } from "node:test";
import { initialStore } from "../src/fixtures.ts";
import { advance, allocated, defaultRequest, inspectProviderObject, submit } from "../src/model.ts";
import { changeInstance, submitWorkspace, tick, advanceDemoClock } from "../src/control.ts";
import * as model from "../src/model.ts";
const wall = 1_000_000,
  project = "agent-lab";
function setup(patch = {}) {
  const store = {
    ...initialStore(),
    runs: [],
    sessions: [],
    instances: [],
    providerObjects: [],
    lastTickWall: wall,
  };
  const request = {
    ...defaultRequest(project),
    managerId: "mgr-lab-docker",
    task: "serve",
    needsDiff: false,
    scenario: "normal",
    ...patch,
  };
  const opened = submitWorkspace(store, request, "start", "box", wall);
  assert.ok(opened.run, opened.error);
  const run = opened.run,
    bound = { ...run.request, task: "inspect", scenario: "normal", service: undefined };
  return { store, request, opened, run, bound };
}
test("service retains project slot and original native command across readiness, probe and stop", () => {
  const { opened, run, bound, request } = setup();
  assert.equal(run.service?.state, "starting");
  const early = submit(opened.store, bound, "early", wall);
  assert.ok(early.run, early.error);
  assert.equal(early.store.runs.filter(model.holdsLease).length, 2);
  const ready = advance(opened.store, wall + 1600);
  const live = ready.runs[0];
  assert.equal(live.service.state, "ready");
  assert.equal(live.phase, "running");
  assert.equal(submitWorkspace(ready, request, "start", "box", wall + 1600).run.id, run.id);
  const probe = submit(
    ready,
    { ...bound, task: "probeService", serviceId: live.service.id },
    "probe",
    wall + 1700,
  );
  assert.ok(probe.run, probe.error);
  assert.deepEqual(probe.run.concurrentCommandIds, [live.receipt.commandId]);
  assert.deepEqual(allocated(probe.store, run.resource.id), allocated(ready, run.resource.id));
  assert.equal(advance(probe.store, wall + 3500).runs[0].phase, "succeeded");
  const wrong = submit(
    ready,
    { ...bound, task: "probeService", serviceId: live.service.id, servicePort: 8123 },
    "wrong",
    wall + 1700,
  );
  assert.equal(advance(wrong.store, wall + 3500).runs[0].phase, "failed");
  assert.equal(model.stopService(ready, "other", live.service.id), ready);
  const stopping = model.stopService(ready, project, live.service.id);
  assert.equal(stopping.runs[0].service.state, "stopping");
  assert.equal(model.stopService(stopping, project, live.service.id), stopping);
  const stopped = model.reconcileServiceStop(stopping, project, live.service.id);
  assert.equal(stopped.runs[0].service.state, "stopped");
  assert.equal(inspectProviderObject(stopped, live).commands.length, 1);
});
test("one-shot service rejects before allocation", () => {
  const { store, request } = setup();
  assert.equal(submit(store, request, "direct", wall).error, "serviceWorkspace");
});
test("an unhealthy probe leaves its original HTTP command running until explicit interruption", () => {
  const { opened } = setup({
    scenario: "readinessTimeout",
    service: { name: "api", port: 8001, readyPath: "/health", readyTimeoutMs: 1000 },
  });
  const pending = advance(opened.store, wall + 1100);
  const live = pending.runs[0];
  assert.equal(live.service.state, "starting");
  assert.equal(live.service.reason, "readiness_timeout");
  assert.equal(live.phase, "running");
  assert.equal(live.receipt.cancel, "none");
  const stopped = model.reconcileServiceStop(model.stopService(pending, project, live.service.id), project, live.service.id);
  assert.equal(stopped.runs[0].phase, "cancelled");
});
test("residual child holds workspace after parent exit", () => {
  const { opened, bound } = setup({ task: "inspect", scenario: "residualChild" });
  const pending = advance(opened.store, wall + 2000);
  assert.equal(pending.runs[0].phase, "running");
  const tree = inspectProviderObject(pending, pending.runs[0]).commands[0].tree;
  assert.ok(tree.parentExitedAt);
  assert.equal(tree.exitedAt, null);
  assert.equal(submit(pending, bound, "other", wall + 2000).error, "instanceBusy");
  assert.equal(advance(pending, wall + 10000).runs[0].phase, "succeeded");
});
test("expired workspace stops service and drains before deletion", () => {
  const { opened } = setup({ ttl: 1 });
  const due = advanceDemoClock(opened.store, 2, wall);
  assert.equal(due.runs[0].service?.state, "stopping");
  assert.equal(due.instances[0].phase, "draining");
  const closed = tick(due, wall + 2000);
  assert.equal(closed.runs[0].service.state, "stopped");
  assert.equal(closed.instances[0].phase, "terminated");
});

test("a listener reserves its workspace port; separate containers bind the same port", () => {
  const { opened, run, request } = setup();
  const ready = advance(opened.store, wall + 1600);
  const duplicate = submit(ready, run.request, "second", wall + 1700);
  assert.ok(duplicate.run, duplicate.error);
  const conflict = advance(duplicate.store, wall + 3500);
  assert.equal(conflict.runs[0].service.reason, "port_in_use");
  assert.equal(conflict.runs[0].service.state, "failed");
  const separate = submitWorkspace(ready, request, "separate", "box2", wall + 1700);
  assert.ok(separate.run, separate.error);
  assert.equal(advance(separate.store, wall + 3500).runs[0].service.state, "ready");
});
test("the configured probe and command use the bound port and an actual HTTP resource", () => {
  const { opened, run, bound } = setup({
    service: { name: "www", port: 9000, readyPath: "/", readyTimeoutMs: 30000 },
  });
  assert.match(run.outbox.at(-1).value, /http.server 9000/);
  const ready = advance(opened.store, wall + 2000);
  const probe = submit(
    ready,
    { ...bound, task: "probeService", serviceId: run.service.id, servicePath: "/no-such-file" },
    "no-page",
    wall + 2100,
  );
  assert.match(probe.run.outbox.at(-1).value, /localhost:9000\/no-such-file/);
  assert.equal(advance(probe.store, wall + 5000).runs[0].phase, "failed");
  const miss = setup({
    service: { name: "www", port: 9000, readyPath: "/no-health", readyTimeoutMs: 3000 },
  });
  assert.equal(advance(miss.opened.store, wall + 2000).runs[0].service.state, "starting");
  assert.equal(advance(miss.opened.store, wall + 4000).runs[0].service.reason, "readiness_timeout");
});
test("a replacement native identity cannot acknowledge stop or free the slot", () => {
  const { opened, run } = setup();
  const ready = advance(opened.store, wall + 2000);
  const o = inspectProviderObject(ready, run);
  const foreign = {
    ...ready,
    providerObjects: [
      {
        ...o,
        creationKey: "replacement",
        commands: o.commands.map((c) => ({ ...c, state: "cancelled", endedAt: ready.clock })),
      },
    ],
  };
  const pending = model.stopService(foreign, project, run.service.id);
  assert.equal(pending.runs[0].service.state, "unknown");
  assert.equal(advance(pending, wall + 5000).runs[0].phase, "unknown");
  const restored = { ...pending, providerObjects: [o] };
  assert.equal(advance(advance(restored, wall + 5200), wall + 5300).runs[0].service.state, "stopped");
});

test("the running server serves files created by a later ordinary exec", () => {
  const { opened, run, bound } = setup();
  const ready = advance(opened.store, wall + 2000);
  const build = submit(ready, { ...bound, task: "package" }, "build", wall + 2100);
  assert.ok(build.run, build.error);
  const built = advance(build.store, wall + 5000);
  const fetch = submit(
    built,
    { ...bound, task: "probeService", serviceId: run.service.id, servicePath: "/dist/app.zip" },
    "get",
    wall + 5100,
  );
  assert.ok(fetch.run, fetch.error);
  assert.equal(advance(fetch.store, wall + 8000).runs[0].phase, "succeeded");
});
test("explicit workspace termination and runtime limit each wait for the group receipt", () => {
  const { opened, run } = setup({ runTimeoutMs: 3000 });
  const ready = advance(opened.store, wall + 1600);
  const draining = changeInstance(ready, project, run.sandbox, "terminate").store;
  assert.equal(draining.instances[0].phase, "draining");
  assert.equal(draining.runs[0].service.state, "stopping");
  assert.equal(tick(draining, wall + 2200).instances[0].phase, "terminated");
  const due = advance(ready, wall + 3100);
  assert.equal(due.runs[0].supervision.cancelCause, "run_timeout");
  assert.equal(due.runs[0].service.state, "stopping");
  assert.equal(advance(due, wall + 3200).runs[0].service.state, "stopped");
});
test("pure SSH rejects before workspace creation; a resident SSH runner manages the tree", () => {
  const { request, store } = setup();
  const ssh = {
    ...request,
    backend: "ssh",
    managerId: "mgr-lab-ssh",
    connection: { host: "build.example.invalid", credentialRef: "vault/test", trustRef: "trust/test" },
  };
  const unsupported = submitWorkspace(store, ssh, "ssh", "plain", wall);
  assert.equal(unsupported.error, "serviceUnsupported");
  assert.equal(unsupported.store, store);
  const resident = submitWorkspace(
    store,
    {
      ...ssh,
      project: "atlas-search",
      managerId: "mgr-core-ssh",
      connection: { ...ssh.connection, host: "runner-02.example.invalid" },
    },
    "run",
    "resident",
    wall,
  );
  assert.ok(resident.run, resident.error);
  assert.equal(advance(resident.store, wall + 2000).runs[0].service.state, "ready");
});

test("service freezes new and edited output bytes at native stop across delayed receipt and later edits", async () => {
  const { opened, run, bound } = setup({
    outputs: [
      { path: "dist/app.zip", required: true },
      { path: "notes.md", required: true },
    ],
  });
  const at = (offset) => wall + offset;
  const ready = advance(opened.store, at(2100));
  const box = ready.instances.find((b) => b.id === run.sandbox);
  function write(state, key, note, offset) {
    const before = model.workspaceNote(state, box);
    const call = submit(
      state,
      { ...bound, outputs: [], task: "write", note, preparedWrite: { before, digest: null } },
      key,
      at(offset),
    );
    assert.ok(call.run, call.error);
    return call;
  }
  const edit = write(ready, "during", "captured", 2200);
  let s = advance(edit.store, at(4000));
  const build = submit(s, { ...bound, outputs: [], task: "package" }, "package", at(4100));
  assert.ok(build.run, build.error);
  s = advance(build.store, at(6100));
  const expectedArchive = Buffer.from(filesForInstance(s, box)["dist/app.zip"].base64, "base64");
  const inFlight = write(s, "next", "changed while stop receipt pending", 6200);
  s = model.stopService(inFlight.store, project, run.service.id);
  s = advance(s, at(10000));
  assert.equal(model.workspaceNote(s, box), "changed while stop receipt pending");
  for (const job of pendingOutputUploads(s))
    s = finishOutputUpload(s, job, await outputDigest(job.base64));
  const stopped = model.getService(s, project, run.service.id);
  assert.deepEqual(stopped.workspaceBefore, run.workspaceBefore);
  assert.deepEqual(
    stopped.deliveries.map((d) => d.state),
    ["ready", "ready"],
  );
  const later = write(s, "after", "later", 11000);
  s = advance(later.store, at(13000));
  for (const [i, expected] of [expectedArchive, Buffer.from("captured")].entries()) {
    const d = stopped.deliveries[i],
      read = await readConsoleOutput(s, project, run.id, d.id);
    assert.deepEqual(Buffer.from(read.bytes), expected);
    assert.equal(d.sha256, createHash("sha256").update(expected).digest("hex"));
  }
});
function sharedResidentSsh() {
  const { store } = setup();
  const managerId = "mgr-core-ssh";
  const shared = {
    ...store,
    projects: store.projects.map((p) => ({
      ...p,
      managerIds: [...new Set([...p.managerIds, managerId])],
    })),
  };
  const target = {
    backend: "ssh",
    managerId,
    needsDiff: false,
    connection: {
      host: "runner-02.example.invalid",
      credentialRef: "vault/test",
      trustRef: "trust/test",
    },
    workspaceSource: { kind: "inPlace", directory: "/srv/agent/parser" },
  };
  return { shared, target };
}
test("shared resident SSH directory receives anonymous cross-project concurrency evidence", () => {
  const { shared, target } = sharedResidentSsh();
  const a = submitWorkspace(
    shared,
    { ...defaultRequest("atlas-search"), ...target, task: "serve" },
    "owner",
    "owner-box",
    wall,
  );
  assert.ok(a.run, a.error);
  const ready = advance(a.store, wall + 2000);
  const b = submitWorkspace(
    ready,
    { ...defaultRequest(project), ...target, task: "append" },
    "other",
    "other-box",
    wall + 2100,
  );
  assert.ok(b.run, b.error);
  assert.deepEqual(b.run.concurrentCommandIds, ["shared-directory"]);
  assert.notEqual(a.run.workspaceSource.targetKey, b.run.workspaceSource.targetKey);
  assert.equal(model.getService(b.store, project, a.run.service.id), undefined);
  const elsewhere = submitWorkspace(
    ready,
    {
      ...defaultRequest(project),
      ...target,
      workspaceSource: { kind: "inPlace", directory: "D:/demo/target-parser" },
      task: "append",
    },
    "different",
    "different-box",
    wall + 2100,
  );
  assert.ok(elsewhere.run, elsewhere.error);
  assert.equal(elsewhere.run.concurrentCommandIds, undefined);
});

test("a shell already executing records later service starts once per project-safe identity", () => {
  const { shared, target } = sharedResidentSsh();
  const call = (store, owner, key, patch, offset) => {
    const result = submitWorkspace(
      store,
      { ...defaultRequest(owner), ...target, ...patch },
      key,
      key + "-box",
      wall + offset,
    );
    assert.ok(result.run, result.error);
    return result;
  };
  const shell = call(shared, project, "before", { task: "append", scenario: "residualChild" }, 0);
  const before = advance(shell.store, wall + 2000);
  const otherPath = call(
    before,
    "atlas-search",
    "elsewhere",
    { task: "serve", workspaceSource: { kind: "inPlace", directory: "D:/demo/target-parser" } },
    2100,
  );
  const read = (s) => s.runs.find((r) => r.id === shell.run.id);
  assert.equal(read(otherPath.store).concurrentCommandIds, undefined);
  const spec = (port) => ({ port, name: "http", readyPath: "/", readyTimeoutMs: 30000 });
  const first = call(
    otherPath.store,
    "atlas-search",
    "foreign",
    { task: "serve", service: spec(9001) },
    2200,
  );
  const second = call(
    advance(first.store, wall + 4000),
    "atlas-search",
    "second",
    { task: "serve", service: spec(9002) },
    4100,
  );
  // The alias uses a different credential but resolves to the same verified host and directory.
  const local = call(
    second.store,
    project,
    "local",
    {
      task: "serve",
      service: spec(9003),
      connection: { ...target.connection, credentialRef: "vault/alternate" },
    },
    4200,
  );
  const done = advance(local.store, wall + 10000);
  assert.equal(read(done).phase, "succeeded");
  assert.deepEqual(read(done).concurrentCommandIds, ["shared-directory", local.run.receipt.commandId]);
  const late = call(done, project, "later", { task: "serve", service: spec(9004) }, 10100);
  assert.deepEqual(read(late.store).concurrentCommandIds, ["shared-directory", local.run.receipt.commandId]);
});
test("a stopped handle cannot probe a replacement listening on the same port", () => {
  const { opened, run, bound } = setup();
  let s = advance(opened.store, wall + 2000);
  s = model.reconcileServiceStop(model.stopService(s, project, run.service.id), project, run.service.id);
  const replacement = submit(s, run.request, "replacement", wall + 2100);
  s = advance(replacement.store, wall + 4000);
  const stale = submit(
    s,
    { ...bound, task: "probeService", serviceId: run.service.id },
    "old-handle",
    wall + 4100,
  );
  assert.ok(stale.run, stale.error);
  assert.equal(advance(stale.store, wall + 6000).runs[0].phase, "failed");
});
