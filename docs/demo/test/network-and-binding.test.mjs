import assert from "node:assert/strict";
import { test } from "node:test";
import * as control from "../src/control.ts";
import { initialStore } from "../src/fixtures.ts";
import { disableManager, probeManager, saveManager } from "../src/infrastructure.ts";
import { submitPlatformRequest } from "../src/admission.ts";
import { advance, defaultRequest, placementIssue, submit } from "../src/model.ts";
import { providerObject } from "../src/provider-ledger.ts";
import { advanceWorkspaceQueue, submitWithWait } from "../src/workspace-queue.ts";

const project = "atlas-search";
const primary = "mgr-core-docker";
const standby = "mgr-core-docker-ci";
const task = { ...defaultRequest(project), task: "probe" };

function fresh() {
  const store = initialStore();
  return {
    ...store,
    clock: Date.now(),
    resources: store.resources.map((resource) => ({ ...resource, seen: Date.now() })),
    runs: [],
  };
}

test("fixture workspaces initialize with their intended native Docker and Firecracker bindings", () => {
  const store = initialStore();
  for (const [name, backend, managerId, resourceId] of [
    ["parser-workbench", "docker", "mgr-core-docker", "res-docker-build-01"],
    ["linux-fixture-vm", "firecracker", "mgr-core-firecracker", "res-fc-linux-01"],
  ]) {
    const box = store.instances.find((i) => i.project === project && i.name === name);
    assert.ok(box, name);
    assert.deepEqual([box.phase, box.backend, box.managerId, box.resourceId], ["running", backend, managerId, resourceId]);
    const native = providerObject(store, project, box.id);
    assert.deepEqual([native.state, native.managerId, native.nodeId, native.externalId], ["ready", managerId, resourceId, box.externalId]);
  }
});

test("new one-shot and reusable environments inherit egress for each runtime", () => {
  const store = fresh();
  for (const backend of ["docker", "kubernetes", "gvisor", "kata", "firecracker", "windows", "local", "ssh"]) {
    const node = store.resources.find((resource) => resource.backend === backend);
    const request = {
      ...defaultRequest(project, node),
      task: "probe",
      size: backend === "windows" ? { cpu: 2, memory: 4, disk: 64 } : task.size,
      ...(backend === "windows" && { image: "dockurr/windows:latest" }),
    };
    const once = submit(store, request, `once-${backend}`, 0);
    assert.ok(once.run, `${backend}: ${once.error}`);
    assert.deepEqual(once.run.network, { mode: "inherit" }, backend);
    const reused = control.submitWorkspace(store, request, `run-${backend}`, `box-${backend}`, 0);
    assert.ok(reused.run, `${backend}: ${reused.error}`);
    assert.deepEqual(reused.run.network, { mode: "inherit" }, backend);
    assert.equal(advance(reused.store, 5000).runs[0].phase, "succeeded", backend);
  }
});

test("explicit request deny is frozen and scoped to that call in a reusable workspace", () => {
  const store = fresh();
  const denied = control.submitWorkspace(store, { ...task, network: { mode: "deny" } }, "deny", "box", 0);
  assert.deepEqual(denied.store.instances.find((box) => box.id === denied.run.sandbox).network, { mode: "inherit" });
  assert.deepEqual(denied.run.network, { mode: "deny" });
  const finished = advance(denied.store, 5000);
  assert.equal(finished.runs[0].phase, "failed");
  assert.equal(finished.runs[0].received.find((event) => event.kind === "network").decision, "deny");
  const inherited = control.submitWorkspace(finished, task, "inherit", "box", 5000);
  assert.deepEqual(inherited.run.network, { mode: "inherit" });
  assert.equal(advance(inherited.store, 10_000).runs[0].phase, "succeeded");
  assert.equal(control.submitWorkspace(finished, task, "deny", "box", 5000).error, "idempotencyConflict");
});

function fromDenyTemplate() {
  const legacy = control.publishTemplate(fresh(), {
    project, name: "legacy-restriction", backend: "docker", image: "python:3.12-slim",
    size: task.size, ttl: 30, hosts: [], ports: [],
  });
  return control.createInstance(legacy.store, {
    project, name: "isolated", templateId: legacy.id, ttl: 30,
    network: { mode: "allowlist", hosts: ["fixtures.example.invalid"] },
  });
}

test("legacy template and snapshot restrictions survive a request with a wider allowlist", () => {
  const created = fromDenyTemplate();
  assert.deepEqual(created.store.instances[0].network, { mode: "deny" });
  const snapshot = control.saveSnapshot(created.store, project, created.id, "isolated");
  const cloned = control.createInstance(snapshot.store, { project, name: "restored", snapshotId: snapshot.id, ttl: 30 });
  const result = submit(cloned.store, {
    ...task, instance: cloned.id, network: { mode: "allowlist", hosts: ["fixtures.example.invalid"] },
  }, "no-widening", 0);
  assert.deepEqual(result.run.network, { mode: "deny" });
  assert.equal(advance(result.store, 5000).runs[0].phase, "failed");
});

for (const edited of [{ mode: "allowlist", hosts: ["fixtures.example.invalid"] }, { mode: "inherit" }]) {
  test(`an administrator can replace a template's deny with ${edited.mode} and restore it from snapshot`, () => {
    const created = fromDenyTemplate();
    const changed = control.setNetworkPolicy(created.store, project, created.id, edited, []);
    assert.deepEqual(changed.store.instances[0].network, edited);
    const templateId = changed.store.instances[0].templateId;
    assert.deepEqual(changed.store.templates.find((t) => t.id === templateId).network, { mode: "deny" });

    const snapshot = control.saveSnapshot(changed.store, project, created.id, "edited-policy");
    const cloned = control.createInstance(snapshot.store, {
      project, name: "restored", snapshotId: snapshot.id, ttl: 30,
    });
    assert.equal(cloned.store.instances[0].templateId, templateId);
    assert.deepEqual(cloned.store.instances[0].network, edited);
    const request = { ...task, instance: cloned.id };
    const dispatched = submit(cloned.store, request, "edited-policy", 0);
    assert.deepEqual(dispatched.run.network, edited);
    assert.equal(advance(dispatched.store, 5000).runs[0].phase, "succeeded");

    const restricted = {
      ...cloned.store,
      projects: cloned.store.projects.map((p) => p.id === project ? {
        ...p, defaults: { ...p.defaults, network: { mode: "deny" } },
      } : p),
    };
    assert.deepEqual(submit(restricted, request, "project-floor", 0).run.network, { mode: "deny" });
  });
}

test("project restrictions intersect request allowlists without modifying submitted host values", () => {
  const store = fresh();
  const scoped = {
    ...store,
    projects: store.projects.map((p) => p.id === project ? {
      ...p, defaults: { ...p.defaults, network: { mode: "allowlist", hosts: ["fixtures.example.invalid", "private.example.invalid"] } },
    } : p),
  };
  const hosts = ["FIXTURES.EXAMPLE.INVALID", "other.example.invalid"];
  const started = submit(scoped, { ...task, network: { mode: "allowlist", hosts } }, "intersection", 0);
  assert.deepEqual(started.run.network, { mode: "allowlist", hosts: ["fixtures.example.invalid"] });
  hosts.push("private.example.invalid");
  assert.deepEqual(started.run.network.hosts, ["fixtures.example.invalid"]);
  assert.equal(started.run.request.network.hosts.includes("private.example.invalid"), false);
  assert.equal(advance(started.store, 5000).runs[0].phase, "succeeded");
});

test("queued execution keeps the stricter policy at acceptance and dispatch without changing its request", () => {
  const store = fresh();
  const allowlist = { mode: "allowlist", hosts: ["fixtures.example.invalid"] };
  const withPolicy = (s, network) => ({
    ...s,
    projects: s.projects.map((p) => p.id === project ? { ...p, defaults: { ...p.defaults, network } } : p),
  });
  for (const [atAcceptance, atDispatch] of [[{ mode: "deny" }, allowlist], [allowlist, { mode: "deny" }]]) {
    const created = control.createInstance(store, { project, name: "queued", ttl: 30 });
    const q = { ...task, instance: created.id };
    const blocker = submit(created.store, { ...q, task: "inspect" }, "blocker", 0);
    const queued = submitWithWait(withPolicy(blocker.store, atAcceptance), q, "queued", undefined, 0);
    assert.ok(queued.queued);
    const settled = advance(withPolicy(queued.store, atDispatch), 5000);
    const dispatched = advanceWorkspaceQueue(settled, 5000);
    const run = dispatched.runs.find((r) => r.key === "queued");
    assert.deepEqual(run.network, { mode: "deny" });
    assert.equal(run.request.network, undefined);
    assert.equal(submitWithWait(dispatched, q, "queued", undefined, 5000).run.id, run.id);
  }
});

test("plain attached hosts reject forced egress restrictions before allocating", () => {
  const store = fresh();
  for (const backend of ["local", "ssh"]) {
    const node = store.resources.find((resource) => resource.backend === backend);
    const request = { ...defaultRequest(project, node), network: { mode: "deny" } };
    assert.equal(submit(store, request, `blocked-${backend}`, 0).error, "networkUnsupported");
    const invalid = control.createInstance(store, {
      project, name: backend, target: node.id, backend, ttl: 30, connection: request.connection,
      network: { mode: "deny" },
    });
    assert.equal(invalid.error, "networkUnsupported");
    assert.equal(invalid.store, store);
  }
  assert.equal(submit(store, { ...task, network: { mode: "allowlist", hosts: [] } }, "empty", 0).error, "invalidNetwork");
});

test("a default without the requested runtime cannot dispatch via another granted manager", () => {
  const store = fresh();
  const request = { ...task, backend: "gvisor", credential: store.projects[0].keys[0].id };
  assert.equal(placementIssue(store, request), "managerRuntime");
  const result = submitPlatformRequest(store, request, "runtime-mismatch", undefined, 0);
  assert.equal(result.error, "managerRuntime");
  assert.equal(result.rejection.managerId, primary);
  assert.equal(result.store.providerObjects, store.providerObjects);
  const allowed = submit(store, { ...request, managerId: "mgr-core-kubernetes" }, "explicit-gvisor", 0);
  assert.equal(allowed.run.resource.backend, "gvisor");
  assert.deepEqual(allowed.run.request.size, request.size);
});

test("an unbound request with no default requires an explicit manager despite other healthy grants", () => {
  const store = fresh();
  const unbound = {
    ...store,
    projects: store.projects.map((p) => p.id === project ? { ...p, defaults: { ...p.defaults, managerId: "" } } : p),
  };
  const result = submit(unbound, task, "unbound", 0);
  assert.equal(result.error, "managerRequired");
  assert.equal(result.store, unbound);
  assert.equal(submit(unbound, { ...task, managerId: primary }, "bound", 0).run.resource.managerId, primary);
});

test("an offline or full default is retained while another same-runtime manager is available", () => {
  const store = fresh();
  const scenarios = [
    [probeManager(store, primary, "offline").store, "managerOffline"],
    [{ ...store, resources: store.resources.map((r) => r.managerId === primary ? { ...r, capacity: { cpu: 0, memory: 0, disk: 0 } } : r) }, "capacity"],
  ];
  for (const [changed, error] of scenarios) {
    assert.equal(placementIssue(changed, { ...task, managerId: standby }), null);
    const rejected = submit(changed, task, error, 0);
    assert.equal(rejected.error, error);
    assert.equal(rejected.store, changed);
    const reusable = control.submitWorkspace(changed, task, `${error}-reused`, "reused", 0);
    assert.equal(reusable.error, error);
    assert.equal(reusable.store, changed);
  }
});

test("unverified, disabled and failed probes report the chosen manager's known state", () => {
  const store = fresh();
  const manager = store.managers.find((m) => m.id === primary);
  const stale = {
    ...store,
    managers: store.managers.map((m) => m === manager ? { ...m, revision: m.revision + 1 } : m),
  };
  const cases = [
    [saveManager(store, manager, primary).store, "managerUnverified"],
    [stale, "managerUnverified"],
    [disableManager(store, primary).store, "managerDisabled"],
    [probeManager(store, primary, "forbidden").store, "managerProbeFailed"],
    [probeManager(store, primary, "runtime").store, "managerRuntime"],
  ];
  for (const [changed, reason] of cases) {
    assert.equal(placementIssue(changed, { ...task, managerId: standby }), null);
    const q = { ...task, credential: changed.projects[0].keys[0].id };
    const rejected = submitPlatformRequest(changed, q, reason, undefined, 0);
    assert.equal(rejected.error, reason);
    assert.equal(rejected.rejection.managerId, primary);
    assert.equal(rejected.store.providerObjects, changed.providerObjects);
  }
});

test("a bound sandbox keeps its original manager after default changes and rejects a conflicting manager", () => {
  const store = fresh();
  const created = control.createInstance(store, { project, name: "pinned", ttl: 30 });
  const box = created.store.instances[0];
  const changed = {
    ...created.store,
    projects: created.store.projects.map((p) => p.id === project ? {
      ...p, defaults: { ...p.defaults, managerId: standby },
    } : p),
  };
  const active = submit(changed, { ...task, instance: box.id }, "same-object", 0);
  assert.equal(active.run.resource.managerId, primary);
  assert.equal(active.run.resource.externalId, box.externalId);
  const conflicting = submit(changed, { ...task, instance: box.id, managerId: standby }, "conflicting-override", 0);
  assert.equal(conflicting.error, "placementConflict");
  assert.equal(conflicting.store, changed);
});

test("recovery of an already-created native object checks its original manager while a standby is healthy", () => {
  const store = fresh();
  const request = { ...task, scenario: "createLost" };
  const accepted = submit(store, request, "lost-receipt", 0);
  const original = accepted.store.providerObjects.find((o) => o.sandboxId === accepted.run.sandbox);
  const unavailable = {
    ...accepted.store,
    managers: accepted.store.managers.map((m) => m.id === primary ? { ...m, state: "failed" } : m),
    projects: accepted.store.projects.map((p) => p.id === project ? {
      ...p, defaults: { ...p.defaults, managerId: standby },
    } : p),
  };
  const waiting = advance(unavailable, 5000);
  const replay = submit(waiting, request, "lost-receipt", 5000);
  assert.equal(replay.run.id, accepted.run.id);
  assert.equal(replay.run.resource.managerId, primary);
  assert.equal(replay.store.providerObjects.length, accepted.store.providerObjects.length);
  assert.deepEqual(replay.store.providerObjects.find((o) => o.sandboxId === accepted.run.sandbox), original);
});
