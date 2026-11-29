import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advance,
  allocated,
  candidates,
  confirmExit,
  defaultRequest,
  digestMaterial,
  eligibility,
  gaps,
  heartbeat,
  holdsLease,
  ingest,
  recordDigest,
  replay,
  status,
  submit,
  traceStatus,
  waterline,
} from "../src/model.ts";
import { discoverNodes } from "../src/infrastructure.ts";
import { advanceToSshCheck, projectDefaults } from "../src/control.ts";
import { scheduleSshReceipt } from "../src/execution-supervision.ts";
import { sampleInfrastructure, managerForProfile } from "../src/infrastructure-fixtures.ts";

function register(backend = "docker", collector = "runner") {
  const managerId = managerForProfile("core", backend);
  const project = projectDefaults("atlas-search", 100_000);
  let store = {
    version: 4,
    ...sampleInfrastructure(100_000),
    sessions: [],
    serial: 0,
    clock: 100_000,
    resources: [],
    runs: [],
    projects: [
      { ...project, managerIds: [managerId], defaults: { ...project.defaults, managerId, backend } },
    ],
    templates: [],
    instances: [],
    snapshots: [],
  };
  store = discoverNodes(store, managerId).store;
  const node = {
    ...store.resources[0],
    name: "worker",
    address: "worker.invalid",
    capacity: { cpu: 1, memory: 2, disk: 4 },
    collector,
    seen: null,
    samples: [],
  };
  store = { ...store, resources: [node] };
  return { store, node, request: defaultRequest("atlas-search", node) };
}

test("admission uses project, heartbeat, capability and reservations independently of measured usage", () => {
  const { store, node, request } = register();
  assert.equal(eligibility(store, node, request), "pending");
  const ready = heartbeat(store, node.id),
    live = ready.resources[0];
  assert.equal(status(live, ready.clock + 120_001), "stale");
  assert.equal(eligibility(ready, { ...live, admitted: false }, request), "draining");
  assert.equal(eligibility(ready, live, { ...request, project: "agent-lab" }), "scope");
  assert.equal(
    eligibility(ready, live, { ...request, size: { cpu: 1, memory: 9, disk: 1 } }),
    "capacity",
  );
  assert.equal(eligibility(ready, live, { ...request, session: "   " }), "invalid");
  assert.deepEqual(
    candidates(ready, request).map((x) => x.id),
    [live.id],
  );
  const started = submit(ready, request, "same-request", 0);
  assert.deepEqual(allocated(started.store, live.id), request.size);
  assert.equal(candidates(started.store, request).length, 0);
  assert.equal(submit(started.store, request, "same-request", 100).run.id, started.run.id);
  assert.equal(submit(started.store, { ...request, session: "another" }, "same-request", 200).run, null);
  assert.notDeepEqual(live.measuredCapacity, live.capacity);
});

test("the lease and authoritative result finish before the projection; gaps, duplicate replay and the diff checksum converge", async () => {
  const { store, node, request } = register();
  const accepted = submit(heartbeat(store, node.id), { ...request, scenario: "gap" }, "batch", 0);
  const exited = advance(accepted.store, 1500);
  assert.equal(exited.runs[0].phase, "succeeded");
  assert.equal(holdsLease(exited.runs[0]), false);
  assert.equal(traceStatus(exited.runs[0]), "pending");
  assert.equal(exited.runs[0].received.length, 0);
  assert.deepEqual(allocated(exited, node.id), request.size);
  assert.equal(exited.runs[0].receipt.release, "pending");
  const cleaned = advance(exited, 2200);
  assert.equal(cleaned.runs[0].receipt.release, "released");
  assert.deepEqual(allocated(cleaned, node.id), { cpu: 0, memory: 0, disk: 0 });
  const delivered = advance(exited, 3000),
    run = delivered.runs[0];
  assert.equal(traceStatus(run), "gap");
  assert.deepEqual(gaps(run), [2]);
  assert.equal(waterline(run), 1);
  assert.equal(
    ingest(
      run,
      [
        { ...run.outbox[1], attempt: "foreign" },
        { ...run.outbox[1], project: "agent-lab" },
      ],
      delivered.clock,
    ),
    run,
  );
  assert.equal(
    traceStatus(ingest(run, [{ ...run.outbox[0], value: "different" }], delivered.clock)),
    "conflict",
  );
  const replayed = replay(delivered, run.id);
  const full = replayed.runs[0];
  assert.equal(full.finalSeq, waterline(full));
  assert.equal(traceStatus(full), "pending");
  assert.equal(recordDigest(replayed, run.id, "foreign", run.material.digest), replayed);
  assert.equal(traceStatus(recordDigest(replayed, run.id, run.attempt, "wrong").runs[0]), "conflict");
  const verified = recordDigest(replayed, run.id, run.attempt, await digestMaterial(run.material.bytes));
  assert.equal(traceStatus(verified.runs[0]), "complete");
  assert.equal(replay(verified, run.id), verified);
  assert.equal(verified.runs.length, 1);
  assert.equal(verified.runs[0].confirmedAt, exited.runs[0].confirmedAt);
  assert.equal(verified.runs[0].received.length, new Set(full.received.map((e) => e.id)).size);
});

test("SSH-only execution has bounded evidence, holds a lease on disconnect and requires a receipt to release", () => {
  const { store, node, request } = register("ssh", "ssh");
  const ready = heartbeat(store, node.id);
  assert.equal(ready.resources[0].samples.length, 0);
  assert.equal(ready.resources[0].measuredCapacity, null);
  assert.equal(eligibility(ready, ready.resources[0], { ...request, needsDiff: true }), "coverage");
  const accepted = submit(ready, { ...request, scenario: "disconnect" }, "ssh-job", 0);
  const disconnected = advance(accepted.store, 5000);
  assert.equal(disconnected.runs[0].phase, "unknown");
  assert.deepEqual(allocated(disconnected, node.id), { cpu: 0, memory: 0, disk: 0 });
  assert.ok(holdsLease(disconnected.runs[0]));
  assert.equal(disconnected.runs[0].finalSeq, null);
  assert.equal(confirmExit(disconnected, accepted.run.id, "failed"), disconnected);
  let reconciled = scheduleSshReceipt(disconnected, accepted.run.id, 2);
  for (let n = 0; n < 4 && reconciled.runs[0].phase === "unknown"; n++)
    reconciled = advanceToSshCheck(reconciled, accepted.run.id, 5000);
  const run = reconciled.runs[0];
  assert.equal(run.exitCode, 0);
  assert.equal(run.ended, null);
  assert.ok(run.confirmedAt);
  assert.equal(run.manual, false);
  assert.equal(run.supervision.terminalSource, "ssh_receipt");
  assert.deepEqual(
    run.received.map((e) => e.kind),
    ["placement", "command", "exit"],
  );
  assert.equal(traceStatus(run), "partial");
  assert.deepEqual(
    run.audit.gaps.map((g) => g.source),
    ["workspace", "egress"],
  );
  assert.deepEqual(allocated(reconciled, node.id), { cpu: 0, memory: 0, disk: 0 });
  assert.equal(confirmExit(reconciled, run.id, "failed"), reconciled);
});

test("automatic placement changes target on reservation and SSH telemetry does not imply file attribution", () => {
  const { store, node, request } = register();
  const other = { ...node, id: "res-backup", name: "backup" };
  const available = heartbeat({
    ...store,
    resources: [node, other].map((r) => ({ ...r, seen: store.clock })),
  });
  const auto = { ...request, target: "" };
  const first = submit(available, auto, "first", 0);
  const second = submit(first.store, auto, "second", 0);
  assert.notEqual(first.run.resource.id, second.run.resource.id);
  assert.equal(candidates(second.store, auto).length, 0);
  assert.equal(candidates(advance(second.store, 1600), auto).length, 0);
  assert.equal(candidates(advance(second.store, 2200), auto).length, 2);
  const ssh = register("ssh", "runner");
  const measured = heartbeat(ssh.store, ssh.node.id),
    registered = measured.resources[0];
  assert.ok(registered.samples.length);
  assert.equal(eligibility(measured, registered, { ...ssh.request, needsDiff: true }), "coverage");
});
