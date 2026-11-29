import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import {
  allocated,
  advance,
  candidates,
  defaultRequest,
  eligibility,
  placementIssue,
  projectUsage,
  submit,
} from "../src/model.ts";
import {
  addCluster,
  connectionDefaults,
  connectionIssue,
  disableManager,
  discoverNodes,
  probeManager,
  projectManagers,
  saveExecutionConfig,
  saveManager,
  verified,
} from "../src/infrastructure.ts";
import {
  changeInstance,
  createInstance,
  projectDefaults,
  saveProject,
  saveSnapshot,
} from "../src/control.ts";
import { matchLabels, sessionLabels, sessionTitle } from "../src/labels.ts";
import { snippet } from "../src/sdk-examples.ts";

test("a project can use authorized managers across groups and cannot use an ungranted manager in the same group", () => {
  let store = initialStore();
  const project = "agent-lab";
  const request = { ...defaultRequest(project), backend: "docker", needsDiff: false };
  for (const [managerId, group] of [
    ["mgr-lab-docker", "lab"],
    ["mgr-core-docker-ci", "core"],
  ]) {
    const { run, store: next } = submit(store, { ...request, managerId }, "using-" + managerId, 0);
    assert.ok(run);
    assert.equal(run.resource.managerId, managerId);
    assert.equal(run.resource.clusterId, group);
    store = next;
  }
  assert.equal(placementIssue(store, { ...request, managerId: "mgr-core-docker" }), "scope");
});

test("new cluster → verified manager → discovery → grant → demand provision; two projects share one physical capacity ledger", () => {
  let s = initialStore();
  const added = addCluster(s, "isolated");
  s = added.store;
  const config = { ...connectionDefaults("docker"), endpoint: "unix:///var/run/docker.sock" };
  const created = saveManager(s, {
    name: "Isolated engine",
    kind: "docker",
    clusterId: added.id,
    config,
  });
  s = created.store;
  const id = created.id,
    p = projectDefaults("consumer", s.clock);
  s = saveProject(s, p, false).store;
  const q = { ...defaultRequest(p.id), managerId: id, image: "app:1", ttl: 9, needsDiff: false };
  assert.equal(placementIssue(s, q), "noManagerGrant");
  const defaults = { ...p.defaults, managerId: id };
  s = saveExecutionConfig(s, p.id, [id, id], defaults).store;
  assert.deepEqual(s.projects.find((x) => x.id === p.id).managerIds, [id]);
  assert.equal(placementIssue(s, q), "managerUnverified");
  assert.equal(s.resources.filter((n) => n.managerId === id).length, 0);
  s = probeManager(s, id).store;
  const node = s.resources.find((r) => r.managerId === id);
  assert.ok(node && !("poolId" in node));
  assert.equal(node.seen, s.clock);
  assert.equal(discoverNodes(s, id).store.resources.length, s.resources.length);
  q.size = { ...node.capacity };
  const a = submit(s, q, "first", 0);
  assert.ok(a.run);
  s = a.store;
  assert.equal(a.run.resource.origin, "created");
  assert.match(a.run.resource.externalId, /^container\//);
  assert.equal(a.run.expires - a.run.created, 9 * 60000);
  assert.equal(a.run.image, "app:1");
  assert.equal(submit(s, { ...q, image: "different" }, "first", 0).run, null);
  const atlas = s.projects.find((p) => p.id === "atlas-search");
  s = saveExecutionConfig(s, atlas.id, [...atlas.managerIds, id], atlas.defaults).store;
  assert.equal(eligibility(s, node, { ...q, project: atlas.id }), "capacity");
  s = saveExecutionConfig(s, p.id, [], { ...defaults, managerId: "" }).store;
  assert.deepEqual(projectUsage(s, p.id), q.size);
  assert.equal(placementIssue(s, q), "noManagerGrant");
  s = advance(s, 5000);
  assert.deepEqual(allocated(s, node.id), { cpu: 0, memory: 0, disk: 0 });
  assert.ok(candidates(s, { ...q, project: atlas.id }).length);
});
test("provider capability, warm pool reference, credential rotation and replacement endpoints gate only affected placements", () => {
  let s = initialStore();
  const m = s.managers.find((v) => v.kind === "kubernetes"),
    p = s.projects[0];
  const kube = { ...m, config: { ...m.config, warmPoolRef: "interactive" } };
  s = saveManager(s, kube, m.id).store;
  const q = { ...defaultRequest(p.id), managerId: m.id, backend: "gvisor", image: "python:3.12" };
  assert.equal(placementIssue(s, q), "managerUnverified");
  assert.equal(probeManager(s, m.id, "success", m.revision).error, "conflict");
  s = probeManager(s, m.id, "noKata").store;
  assert.ok(!s.resources.find((r) => r.name === "k8s-worker-02").profiles.includes("gvisor"));
  assert.ok(s.resources.find((r) => r.name === "gvisor-ci-01").profiles.includes("gvisor"));
  assert.ok(candidates(s, q).length);
  assert.equal(placementIssue(s, { ...q, backend: "kata" }), "managerRuntime");
  const created = submit(s, q, "pod", 0);
  assert.ok(created.run);
  const snap = created.run.resource;
  assert.match(snap.externalId, /^pod\/sandboxes\/uid-/);
  assert.equal(snap.warmPoolRef, "interactive");
  const oldIds = s.resources.filter((r) => r.managerId === m.id).map((r) => r.id);
  s = saveManager(
    created.store,
    { ...kube, config: { ...kube.config, endpoint: "https://other.example.invalid:6443" } },
    m.id,
  ).store;
  s = probeManager(s, m.id).store;
  assert.equal(
    candidates(s, q).some((r) => oldIds.includes(r.id)),
    false,
  );
  assert.deepEqual(s.runs.find((r) => r.id === created.run.id).resource, snap);
  const rev = s.managers.find((i) => i.id === m.id).revision;
  s = disableManager(s, m.id).store;
  assert.equal(disableManager(s, m.id).store, s);
  assert.equal(placementIssue(s, q), "managerDisabled");
  assert.equal(probeManager(s, m.id, "success", rev).error, "conflict");
});
test("shared SSH access creates project-owned attachment handles, releases no VM, and snapshots the actual host", () => {
  let s = initialStore();
  const project = s.projects[0].id,
    managerId = "mgr-core-ssh";
  const connection = {
    host: "private.example.invalid:2222",
    credentialRef: "vault/team/ssh",
    trustRef: "trust/team",
  };
  const input = { name: "existing host", project, backend: "ssh", managerId, connection, ttl: 15 };
  const baseline = projectUsage(s, project);
  assert.equal(
    createInstance(s, { ...input, connection: { ...connection, host: "guest.example.invalid:0" } })
      .error,
    "connection",
  );
  assert.equal(
    createInstance(s, { ...input, connection: { ...connection, trustRef: "plain text" } }).error,
    "connection",
  );
  const created = createInstance(s, input);
  s = created.store;
  const i = s.instances.find((i) => i.id === created.id);
  assert.ok(i);
  assert.equal(i.externalId, "ssh://private.example.invalid:2222");
  assert.equal(i.origin, "attached");
  assert.deepEqual(projectUsage(s, project), baseline);
  assert.equal(saveSnapshot(s, project, i.id, "snapshot").error, "unsupported");
  s = changeInstance(s, project, i.id, "terminate").store;
  assert.equal(s.instances.find((v) => v.id === i.id).history.at(-1).action, "detach");
  assert.ok(createInstance(s, input).id);
  assert.ok(verified(s.managers.find((m) => m.id === managerId)));
});
test("each provider exposes its prerequisites and project grants include only explicitly permitted manager identities", () => {
  const s = initialStore();
  for (const m of s.managers) {
    assert.equal(connectionIssue(m), null, m.kind);
    assert.equal(connectionIssue({ ...m, config: { ...m.config, endpoint: "" } }), "endpoint");
    if (m.kind !== "docker")
      assert.equal(connectionIssue({ ...m, config: { ...m.config, credentialRef: "" } }), "identity");
  }
  const atlas = s.projects[0];
  for (const [backend, managerId] of [
    ["docker", "mgr-core-docker"],
    ["kubernetes", "mgr-core-kubernetes"],
    ["kata", "mgr-core-kubernetes"],
    ["gvisor", "mgr-core-kubernetes"],
    ["local", "mgr-core-local"],
    ["ssh", "mgr-core-ssh"],
    ["firecracker", "mgr-core-firecracker"],
    ["windows", "mgr-core-windows"],
  ]) {
    assert.equal(
      placementIssue(s, {
        ...defaultRequest(atlas.id),
        backend,
        managerId,
        ...(backend === "windows"
          ? { size: { cpu: 2, memory: 4, disk: 64 }, image: "dockurr/windows:latest" }
          : {}),
        needsDiff: false,
        connection: {
          host: atlas.defaults.sshHost,
          credentialRef: atlas.defaults.sshCredentialRef,
          trustRef: atlas.defaults.sshTrustRef,
        },
      }),
      null,
      backend,
    );
  }
  const p = s.projects[1];
  assert.ok(projectManagers(s, p.id).every((m) => p.managerIds.includes(m.id)));
  assert.equal(
    saveExecutionConfig(s, p.id, p.managerIds, { ...p.defaults, managerId: "mgr-core-firecracker" })
      .error,
    "scope",
  );
  const windows = s.managers.find((m) => m.kind === "windows");
  const next = probeManager(
    saveManager(
      s,
      {
        ...windows,
        config: {
          ...windows.config,
          adapter: "native",
          mode: "hyperv",
          scope: "windows-guest",
          endpoint: "hyperv-node",
        },
      },
      windows.id,
    ).store,
    windows.id,
  ).store;
  assert.ok(next.resources.some((n) => n.managerId === windows.id && n.settings?.runtime === "Hyper-V"));
});
test("older private-pool grants are never promoted to full-manager grants, while sessions, jobs and tenant credentials are retained", () => {
  const seed = initialStore(),
    strip = ({ externalId, origin, managerName, ...fields }) => fields;
  const old = {
    ...seed,
    version: 3,
    pools: [{ id: "private", clusterId: "core" }],
    projects: seed.projects.map(({ managerIds, defaults, ...p }) => ({ ...p, poolIds: ["private"] })),
    resources: seed.resources.map(({ profiles, sourceKey, ...r }) => ({ ...r, poolId: "private" })),
    instances: seed.instances.map((i) => ({ ...strip(i), poolId: "private" })),
    runs: seed.runs.map((r) => ({ ...r, resource: { ...strip(r.resource), poolId: "private" } })),
  };
  const s = restoreStore(JSON.stringify(old));
  assert.equal(s.version, 4);
  assert.ok(!("pools" in s));
  assert.ok(s.projects.every((p) => !p.managerIds.length));
  assert.deepEqual(
    s.projects.map((p) => p.keys),
    old.projects.map((p) => p.keys),
  );
  assert.deepEqual(s.sessions, old.sessions);
  assert.deepEqual(
    s.runs.map((r) => r.id),
    old.runs.map((r) => r.id),
  );
  assert.ok(s.runs.every((r) => !r.resource.externalId));
  assert.deepEqual(
    s.instances.map((i) => i.id),
    old.instances.map((i) => i.id),
  );
});
test("session labels are project-scoped; operation labels and historical snapshots survive renames, clears and idempotent retries", () => {
  let s = initialStore();
  const node = s.resources.find((r) => r.name === "docker-build-02");
  const session = "same-session",
    q = {
      ...defaultRequest("atlas-search", node),
      session,
      sessionLabels: [
        { key: "title", value: "Review" },
        { key: "team", value: "search" },
      ],
      labels: [
        { key: "title", value: "Call title" },
        { key: "phase", value: "check" },
      ],
    };
  const a = submit(s, q, "same", 0);
  assert.ok(a.run);
  s = advance(a.store, 4000);
  assert.deepEqual(a.run.labels, [
    { key: "phase", value: "check" },
    { key: "title", value: "Call title" },
  ]);
  assert.equal(sessionTitle(session, sessionLabels(s, q.project, session)), "Review");
  assert.equal(submit(s, { ...q, labels: [...q.labels].reverse() }, "same", 0).run.id, a.run.id);
  assert.equal(submit(s, { ...q, labels: [] }, "same", 0).run, null);
  assert.equal(
    submit(
      s,
      {
        ...q,
        labels: [
          { key: "x", value: "1" },
          { key: "x", value: "2" },
        ],
      },
      "dupe",
      0,
    ).run,
    null,
  );
  const b = submit(s, { ...q, sessionLabels: undefined, labels: [] }, "other", 5000);
  s = advance(b.store, 9000);
  assert.equal(sessionTitle(session, b.run.sessionLabels), "Review");
  s = advance(
    submit(
      s,
      { ...q, project: "agent-lab", sessionLabels: [{ key: "title", value: "Lab title" }] },
      "lab",
      10000,
    ).store,
    15000,
  );
  const c = submit(s, { ...q, sessionLabels: [] }, "clear", 16000);
  s = c.store;
  assert.equal(sessionTitle(session, sessionLabels(s, "atlas-search", session)), session);
  assert.equal(sessionTitle(session, sessionLabels(s, "agent-lab", session)), "Lab title");
  assert.equal(sessionTitle(session, s.runs.find((r) => r.id === a.run.id).sessionLabels), "Review");
  assert.equal(matchLabels(a.run.labels, [{ key: "phase", value: "check" }]), true);
  for (const language of ["Python", "Go", "Rust", "Node.js"])
    for (const variation of [
      {},
      { instance: "box-1" },
      { instance: "box-1", task: "write", note: "note" },
    ]) {
      const example = snippet({ ...q, ...variation, language });
      assert.match(example, /Review/);
      assert.match(example, /Call title/);
      assert.match(example, /phase/);
    }
});
