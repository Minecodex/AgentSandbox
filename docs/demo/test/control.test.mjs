import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  allocated,
  candidates,
  defaultRequest,
  digestMaterial,
  eligibility,
  heartbeat,
  projectUsage,
  status,
  submit,
  workspaceNote,
} from "../src/model.ts";
import {
  advanceDemoClock,
  changeInstance,
  changeKey,
  createInstance,
  expireInstances,
  instancesFor,
  latestTemplates,
  projectDefaults,
  publishTemplate,
  saveProject,
  saveSnapshot,
  setNetwork,
} from "../src/control.ts";
import { discoverNodes } from "../src/infrastructure.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { sampleInfrastructure, managerForProfile } from "../src/infrastructure-fixtures.ts";

function environment(backend = "docker") {
  const project = "sandbox-team",
    size = { cpu: 2, memory: 3, disk: 4 };
  const managerId = managerForProfile("core", backend),
    p = projectDefaults(project, 100_000);
  let s = {
    version: 4,
    ...sampleInfrastructure(100_000),
    sessions: [],
    serial: 99,
    clock: 100_000,
    projects: [{ ...p, managerIds: [managerId], defaults: { ...p.defaults, managerId, backend } }],
    resources: [],
    runs: [],
    instances: [],
    snapshots: [],
    templates: [],
  };
  s = discoverNodes(s, managerId).store;
  const r = { ...s.resources[0], capacity: size };
  s = heartbeat({ ...s, resources: [r] }, r.id);
  const input = {
    name: "toolchain",
    project,
    backend,
    image: "registry.invalid/dev:v1",
    size,
    ttl: 5,
    hosts: ["fixtures.example.invalid"],
    ports: [8000],
  };
  const template = publishTemplate(s, input);
  const created = createInstance(template.store, {
    name: "desk",
    project,
    templateId: template.id,
    ttl: 5,
    target: r.id,
  });
  return {
    s: created.store,
    box: created.store.instances[0],
    r: created.store.resources[0],
    size,
    project,
    input,
  };
}
test("managed workspace reuses one reservation, lease expiry drains active work, late receipts release once", () => {
  const { s, box, r, size, project } = environment();
  assert.deepEqual(allocated(s, r.id), size);
  const q = { ...defaultRequest(project, r), instance: box.id, size, scenario: "normal" };
  assert.equal(candidates(s, q).length, 1);
  assert.equal(candidates(s, { ...q, instance: undefined }).length, 0);
  const started = submit(s, q, "request", 0);
  assert.equal(started.run.sandbox, box.id);
  assert.deepEqual(projectUsage(started.store, project), size);
  const stopping = changeInstance(started.store, project, box.id, "terminate");
  assert.equal(stopping.error, undefined);
  assert.equal(stopping.release.state, "pending");
  assert.deepEqual(allocated(stopping.store, r.id), size);
  assert.equal(saveSnapshot(started.store, project, box.id, "before").error, "busy");
  const drain = advanceDemoClock(started.store, 5);
  assert.equal(drain.instances[0].phase, "draining");
  assert.equal(eligibility(drain, drain.resources[0], q), "instanceUnavailable");
  const ended = expireInstances(advance(drain, 4000));
  assert.equal(ended.instances[0].phase, "terminated");
  assert.deepEqual(allocated(ended, r.id), { cpu: 0, memory: 0, disk: 0 });
  assert.equal(instancesFor(ended, project).length, 1);
  assert.equal(expireInstances(ended), ended);
});
test("pause semantics, constrained resume, project throttling, immutable revisions and key revocation", () => {
  const { s, box, r, size, project, input } = environment("firecracker");
  const paused = changeInstance(s, project, box.id, "pause").store;
  assert.deepEqual(allocated(paused, r.id), { cpu: 0, memory: 0, disk: size.disk });
  const small = {
    ...paused,
    resources: paused.resources.map((n) =>
      n.id === r.id ? { ...n, capacity: { ...size, cpu: 1 } } : n,
    ),
  };
  assert.equal(changeInstance(small, project, box.id, "resume").error, "capacity");
  assert.equal(changeInstance(paused, project, box.id, "resume").store.instances[0].phase, "running");
  const docker = environment();
  assert.deepEqual(
    allocated(changeInstance(docker.s, docker.project, docker.box.id, "pause").store, docker.r.id),
    docker.size,
  );
  const next = publishTemplate(s, { ...input, image: "registry.invalid/dev:v2" }, box.templateId);
  assert.equal(next.store.templates[0].revision, 2);
  assert.equal(next.store.instances[0].image, input.image);
  assert.equal(publishTemplate(next.store, input, box.templateId).error, "conflict");
  const original = s.projects[0],
    key = original.keys[0].id,
    revoke = changeKey(s, project, "", key);
  const updated = saveProject(revoke.store, { ...original, name: "Renamed" }, true).store;
  assert.equal(updated.projects[0].keys[0].active, false);
  const q = { ...defaultRequest(project, r), instance: box.id, size, credential: key };
  assert.equal(eligibility(updated, r, q), "credential");
  const issued = changeKey(updated, project, "ci");
  assert.equal(eligibility(issued.store, r, { ...q, credential: issued.id }), null);
  assert.equal(
    eligibility({ ...s, projects: [{ ...original, enabled: false }] }, r, q),
    "projectDisabled",
  );
  assert.equal(saveProject(s, { ...original, limit: { ...size, cpu: 1 } }, true).error, "quota");
});
test("file receipts, immutable snapshots, clone lineage, per-instance policies and project scoping", async () => {
  const { s, box, r, project, size } = environment();
  const q = {
    ...defaultRequest(project, r),
    instance: box.id,
    scenario: "normal",
    task: "write",
    note: "saved by SDK",
    size,
  };
  const digest = await digestMaterial(JSON.stringify(["", q.note]));
  const accepted = submit(s, { ...q, preparedWrite: { before: "", digest } }, "write", 0);
  const settled = advance(accepted.store, 4000);
  assert.equal(workspaceNote(settled, box), "saved by SDK");
  assert.equal(settled.runs[0].material.digest, digest);
  assert.equal(
    submit(settled, { ...q, preparedWrite: { before: "", digest } }, "stale-write", 0).run,
    null,
  );
  const net = setNetwork(settled, project, box.id, [], [8080]);
  assert.equal(setNetwork(net.store, project, box.id, ["bad/domain"], []).error, "invalid");
  const probe = submit(net.store, { ...q, task: "probe" }, "network", 0);
  const afterProbe = advance(probe.store, 4000);
  assert.equal(afterProbe.runs[0].phase, "failed");
  assert.equal(afterProbe.runs[0].received.find((e) => e.kind === "network").decision, "deny");
  const snap = saveSnapshot(afterProbe, project, box.id, "checkpoint");
  const terminated = changeInstance(snap.store, project, box.id, "terminate").store;
  const input = {
    name: "clone",
    project,
    templateId: box.templateId,
    target: r.id,
    ttl: 30,
    snapshotId: snap.id,
  };
  assert.equal(createInstance(terminated, { ...input, project: "another" }).error, "scope");
  const clone = createInstance(terminated, input).store;
  assert.notEqual(clone.instances[0].id, box.id);
  assert.equal(clone.instances[0].sourceSnapshot, snap.id);
  assert.equal(workspaceNote(clone, clone.instances[0]), q.note);
  assert.deepEqual(clone.instances[0].ports, [8080]);
  assert.deepEqual(clone.instances[0].hosts, []);
});
test("v1 browser sessions retain registered nodes, original operations and unconfirmed leases", () => {
  const seed = initialStore();
  const legacy = {
    version: 1,
    clock: seed.clock,
    serial: 500,
    resources: seed.resources.map(({ poolId, managerId, managerRevision, ...r }) => ({
      ...r,
      project: r.name.startsWith("lab-") ? "agent-lab" : "atlas-search",
    })),
    runs: seed.runs.map(({ baseRevision, networkPolicy, sessionLabels, labels, ...run }) => {
      const { poolId, clusterId, managerId, managerRevision, ...resource } = run.resource;
      const { labels: ignored, sessionLabels: old, ...request } = run.request;
      return { ...run, resource, request };
    }),
  };
  const migrated = restoreStore(JSON.stringify(legacy));
  assert.equal(migrated.version, 4);
  assert.deepEqual(
    migrated.resources.map((r) => r.id),
    legacy.resources.map((r) => r.id),
  );
  assert.ok(migrated.projects.every((p) => !p.managerIds.length));
  assert.ok(migrated.resources.every((r) => !("project" in r) && !("poolId" in r) && r.managerId));
  assert.deepEqual(
    migrated.runs.map((r) => [r.id, r.phase, r.received]),
    legacy.runs.map((r) => [r.id, r.phase, r.received]),
  );
  assert.equal(migrated.instances.length, 0);
  assert.ok(migrated.templates.length > 0);
  assert.equal(projectUsage(migrated, "atlas-search").cpu, 0);
  assert.ok(migrated.runs.some((r) => r.phase === "unknown" && r.resource.origin === "attached"));
  assert.equal(status(migrated.resources[0], migrated.clock), "ready");
});

test("aggregated template lists retain the latest revision of each project’s same-name template", () => {
  const s = initialStore();
  const source = s.templates.find((t) => t.project === "agent-lab" && t.name === "python-workbench");
  const newer = publishTemplate(s, { ...source, image: "registry.example.invalid/lab:2" }, source.id);
  assert.ok(newer.id);
  const rows = latestTemplates(newer.store).filter((t) => t.name === source.name);
  assert.deepEqual(rows.map((t) => [t.project, t.revision]).sort(), [
    ["agent-lab", 2],
    ["atlas-search", 1],
    ["release-qa", 1],
  ]);
  assert.deepEqual(
    latestTemplates(newer.store, "agent-lab").map((t) => t.id),
    [newer.id],
  );
  assert.equal(latestTemplates(newer.store, "unknown").length, 0);
});
