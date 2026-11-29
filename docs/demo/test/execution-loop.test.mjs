import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import {
  advance,
  allocated,
  confirmExit,
  confirmGuestReady,
  defaultRequest,
  digestMaterial,
  environmentReserved,
  freezeMaterial,
  holdsLease,
  ingest,
  inspectProviderObject,
  parseTraceparent,
  placementIssue,
  reconcileCancellation,
  reconcileRelease,
  recordDigest,
  recoverPlacement,
  replay,
  requestCancellation,
  resumeExport,
  sourceProgress,
  submissionIssue,
  submit,
  traceStatus,
} from "../src/model.ts";
import {
  advanceDemoClock,
  advanceToSshCheck,
  changeInstance,
  changeKey,
  createInstance,
} from "../src/control.ts";
import { disableManager, probeManager, saveManager } from "../src/infrastructure.ts";
import { providerObject } from "../src/provider-ledger.ts";
const trace = "0123456789abcdef0123456789abcdef",
  parent = "76543210abcdef01",
  header = "00-" + trace + "-" + parent + "-01";
const noBudget = { cpu: 0, memory: 0, disk: 0 };
const read = (s, id) => s.runs.find((r) => r.id === id);
const reboot = (s) => restoreStore(JSON.stringify(s));
function input(scenario = "normal") {
  return {
    ...defaultRequest("agent-lab"),
    managerId: "mgr-lab-docker",
    session: "receipt-review",
    traceparent: header,
    scenario,
    needsDiff: true,
  };
}

test("combined failure retains one allocation, once-only marker and verifiable contents across three restarts", async () => {
  let s = initialStore();
  const q = { ...input("recovery"), task: "append", labels: [{ key: "stage", value: "audit" }] },
    key = "demo-unique";
  const baseline = s.providerObjects.length;
  const accepted = submit(s, q, key, 0);
  s = accepted.store;
  const id = accepted.run.id,
    node = accepted.run.resource.id;
  let run = read(s, id),
    o = inspectProviderObject(s, run);
  assert.equal(run.phase, "provisioning");
  assert.equal(run.receipt.placement, "unconfirmed");
  assert.equal(run.resource.externalId, "");
  assert.equal(o.state, "ready");
  assert.equal(o.commands.length, 0);
  assert.equal(s.providerObjects.length, baseline + 1);
  assert.deepEqual(allocated(s, node), q.size);
  assert.equal(run.outbox.length, 0);
  assert.ok(holdsLease(run));
  const native = o.externalId;
  s = reboot(advance(s, 9999));
  assert.equal(read(s, id).phase, "provisioning");
  assert.equal(
    submissionIssue(
      s,
      { ...q, language: "Rust", traceparent: "00-" + trace + "-1111111111111111-00" },
      key,
    ),
    null,
  );
  assert.equal(submit(s, { ...q, language: "Go" }, key, 50).run.id, id);
  assert.equal(submit(s, { ...q, ttl: 121 }, key, 50).error, "idempotencyConflict");
  s = recoverPlacement(s, id, 10000);
  run = read(s, id);
  o = inspectProviderObject(s, run);
  assert.equal(run.resource.externalId, native);
  assert.equal(run.receipt.commandId, o.commands[0].id);
  assert.equal(o.commands.length, 1);
  assert.equal(recoverPlacement(s, id, 11111), s);
  s = advance(s, 11500);
  run = read(s, id);
  o = inspectProviderObject(s, run);
  assert.equal(run.phase, "succeeded");
  assert.ok(!holdsLease(run) && environmentReserved(run));
  assert.equal(run.receipt.release, "pending");
  assert.deepEqual(o.markers, [id]);
  assert.equal(run.material.status, "freezing");
  assert.equal(run.received.length, 0);
  const bytes = run.material.bytes,
    hash = await digestMaterial(bytes);
  assert.deepEqual(JSON.parse(bytes), ["", id + "\n"]);
  assert.equal(freezeMaterial(s, id, "foreign-attempt", hash), s);
  s = reboot(freezeMaterial(s, id, run.attempt, hash));
  assert.equal(
    reconcileRelease(s, id),
    s,
    "no release acknowledgement while the actual object is ready",
  );
  s = advance(s, 15000);
  run = read(s, id);
  o = inspectProviderObject(s, run);
  assert.equal(o.state, "deleted");
  assert.equal(o.commands[0].frozenDiff, undefined);
  assert.equal(run.material.bytes, bytes);
  assert.equal(run.receipt.release, "pending");
  assert.deepEqual(allocated(s, node), q.size);
  assert.equal(run.received.length, 0);
  assert.equal(replay(s, id), s);
  s = reconcileRelease(s, id);
  assert.equal(read(s, id).receipt.release, "released");
  assert.deepEqual(allocated(s, node), noBudget);
  assert.equal(reconcileRelease(s, id), s);
  s = reboot(s);
  s = resumeExport(s, id);
  run = read(s, id);
  assert.equal(run.receipt.exportState, "online");
  assert.equal(run.material.bytes, bytes);
  assert.equal(traceStatus(run), "pending");
  s = recordDigest(s, id, run.attempt, await digestMaterial(run.material.bytes));
  run = read(s, id);
  assert.equal(traceStatus(run), "complete");
  assert.equal(run.material.digest, hash);
  assert.ok(
    sourceProgress(run).every((stream) => stream.final === stream.watermark && !stream.missing.length),
  );
  assert.equal(replay(s, id), s);
  assert.equal(resumeExport(s, id), s);
  assert.equal(submit(s, q, key, 50000).run.sandbox, run.sandbox);
  assert.equal(s.runs.filter((r) => r.id === id).length, 1);
  assert.equal(s.providerObjects.length, baseline + 1);
  assert.deepEqual(inspectProviderObject(s, run).markers, [id]);
});

test("caller trace propagates to sibling and child spans; authenticated retries preserve the original lineage", () => {
  let s = initialStore();
  const q = input();
  for (const bad of [
    "00-" + "0".repeat(32) + "-" + parent + "-01",
    "00-" + trace + "-" + "0".repeat(16) + "-01",
    header.toUpperCase(),
    "ff" + header.slice(2),
    header + "-more",
  ]) {
    assert.equal(parseTraceparent(bad), null);
    assert.equal(submit(s, { ...q, traceparent: bad }, "test", 0).error, "traceparent");
  }
  assert.equal(submit(s, q, "key with spaces", 0).error, "invalidKey");
  const first = submit(s, q, "parent", 0);
  s = advance(first.store, 4000);
  assert.equal(first.run.parentSpan, parent);
  assert.equal(first.run.trace, trace);
  assert.notEqual(first.run.span, parent);
  const child = submit(
    s,
    { ...q, session: "other-session", traceparent: "00-" + trace + "-" + first.run.span + "-00" },
    "child",
    5000,
  );
  assert.equal(child.run.trace, trace);
  assert.equal(child.run.parentSpan, first.run.span);
  assert.equal(child.run.traceFlags, "00");
  assert.notEqual(first.run.span, child.run.span);
  s = child.store;
  const owner = s.projects.find((p) => p.id === q.project),
    old = owner.keys[0].id;
  s = changeKey(s, owner.id, "", old).store;
  assert.equal(submit(s, q, "parent", 0).error, "credential");
  const newKey = changeKey(s, owner.id, "replacement");
  s = newKey.store;
  const retry = submit(
    s,
    { ...q, credential: newKey.id, language: "Node.js", traceparent: undefined },
    "parent",
    0,
  );
  assert.equal(retry.run.id, first.run.id);
  assert.equal(retry.run.parentSpan, parent);
  const free = submit(s, { ...q, traceparent: undefined, credential: newKey.id }, "no-parent", 8000).run;
  assert.match(free.trace, /^[0-9a-f]{32}$/);
  assert.equal(free.parentSpan, undefined);
});
test("cancellation stays pending until the original executor receipt; release and evidence use distinct acknowledgements", () => {
  let s = initialStore();
  const q = input("longRunning"),
    res = submit(s, q, "slow-worker", 12);
  s = res.store;
  const id = res.run.id,
    n = res.run.resource.id;
  s = requestCancellation(s, id);
  let run = read(s, id);
  assert.equal(run.phase, "running");
  assert.ok(holdsLease(run));
  assert.equal(run.receipt.cancel, "requested");
  assert.equal(inspectProviderObject(s, run).commands[0].state, "cancelled");
  assert.equal(requestCancellation(s, id), s);
  s = advance(reboot(s), 80000);
  assert.equal(read(s, id).phase, "running");
  s = reconcileCancellation(s, id);
  run = read(s, id);
  assert.equal(run.phase, "cancelled");
  assert.equal(run.exitCode, null);
  assert.equal(run.receipt.cancel, "confirmed");
  assert.equal(run.receipt.release, "pending");
  assert.deepEqual(allocated(s, n), q.size);
  s = advance(s, 81000);
  run = read(s, id);
  assert.equal(inspectProviderObject(s, run).state, "deleted");
  assert.deepEqual(allocated(s, n), noBudget);
  assert.equal(traceStatus(run), "complete");
  assert.ok(!run.outbox.some((e) => e.kind === "file" || e.kind === "network"));
  assert.equal(run.outbox.filter((e) => e.kind === "exit").length, 1);
  assert.equal(reconcileCancellation(s, id), s);
});
test("reconciliation checks the original manager/source and refuses a new dispatch after revocation or expiry", () => {
  let s = initialStore();
  const q = input("createLost"),
    res = submit(s, q, "lost", 0);
  s = res.store;
  const id = res.run.id;
  const m = s.managers.find((m) => m.id === q.managerId);
  s = disableManager(s, m.id).store;
  assert.equal(recoverPlacement(s, id, 5000), s);
  s = probeManager(s, m.id).store;
  s = saveManager(
    s,
    { ...m, config: { ...m.config, endpoint: "unix:///other-engine.sock" } },
    m.id,
  ).store;
  s = probeManager(s, m.id).store;
  assert.equal(recoverPlacement(s, id, 5000), s);
  s = probeManager(saveManager(s, m, m.id).store, m.id).store;
  const expired = advanceDemoClock(s, 61, 8000);
  const run = read(expired, id);
  assert.equal(run.phase, "cancelled");
  assert.equal(run.receipt.commandId, null);
  assert.equal(inspectProviderObject(expired, run).commands.length, 0);
  let revoked = {
    ...s,
    projects: s.projects.map((p) => (p.id === q.project ? { ...p, managerIds: [] } : p)),
  };
  revoked = recoverPlacement(revoked, id, 8000);
  assert.equal(read(revoked, id).phase, "cancelled");
  assert.deepEqual(inspectProviderObject(revoked, read(revoked, id)).markers, []);
});
test("persistent create is idempotent, reused commands retain one native object, and an SSH detach never deletes a host", () => {
  let s = initialStore();
  const project = "agent-lab",
    op = {
      project,
      name: "kept",
      managerId: "mgr-lab-docker",
      backend: "docker",
      ttl: 10,
      idempotencyKey: "persistent-req",
    };
  const created = createInstance(s, op);
  s = created.store;
  const id = created.id;
  assert.equal(createInstance(s, op).id, id);
  assert.equal(createInstance(s, { ...op, name: "changed" }).error, "idempotencyConflict");
  let result = submit(s, { ...input("normal"), instance: id }, "reuse", 0);
  s = advance(result.store, 8000);
  assert.equal(read(s, result.run.id).receipt.release, "retained");
  assert.equal(providerObject(s, project, id).state, "ready");
  s = changeInstance(s, project, id, "terminate").store;
  assert.equal(providerObject(s, project, id).state, "deleted");
  assert.equal(changeInstance(s, project, id, "terminate").store, s);
  const ssh = {
    ...defaultRequest(project),
    backend: "ssh",
    managerId: "mgr-lab-ssh",
    needsDiff: false,
    scenario: "disconnect",
    connection: {
      host: "host.example.invalid",
      credentialRef: "vault/lab/ssh",
      trustRef: "trust/lab/hosts",
    },
  };
  result = submit(s, ssh, "ssh", 0);
  s = advance(result.store, 10000);
  let run = read(s, result.run.id);
  assert.equal(run.phase, "unknown");
  assert.equal(run.receipt.commandId, null);
  assert.equal(inspectProviderObject(s, run).commands.length, 0);
  assert.equal(requestCancellation(s, run.id), s);
  assert.equal(advanceDemoClock(s, 60).runs.find((r) => r.id === run.id).phase, "unknown");
  assert.equal(confirmExit(s, run.id, "failed"), s);
  for (let n = 0; n < 12 && read(s, run.id).phase === "unknown"; n++)
    s = advanceToSshCheck(s, run.id, 10000);
  run = read(s, run.id);
  assert.equal(run.ended, null);
  assert.equal(run.manual, false);
  assert.equal(run.supervision.reason, "ssh_retries_exhausted");
  assert.equal(run.supervision.remoteExitCode, null);
  assert.equal(run.receipt.release, "detached");
  assert.equal(inspectProviderObject(s, run).state, "detached");
});
test("source watermarks reject a wrong producer and a missing declared tail even when the flat event sequence looks complete", () => {
  const q = input("gap"),
    r = submit(initialStore(), q, "evidence", 0);
  const s = advance(r.store, 4000),
    run = read(s, r.run.id);
  const exec = sourceProgress(run).find((v) => v.source === "executor");
  assert.deepEqual(exec.missing, [1]);
  const bad = { ...run.outbox[1], source: "workspace" };
  assert.equal(traceStatus(ingest(run, [bad], s.clock)), "conflict");
  const full = read(replay(s, run.id), run.id);
  const incomplete = {
    ...full,
    sourceTails: { ...full.sourceTails, egress: full.sourceTails.egress + 1 },
  };
  assert.deepEqual(sourceProgress(incomplete).find((v) => v.source === "egress").missing, [2]);
  assert.equal(traceStatus(incomplete), "gap");
  const unavailable = { ...full, material: { ...full.material, status: "unavailable" } };
  assert.equal(traceStatus(unavailable), "partial");
});
test("VM allocation has its own receipt; only a guest handshake starts the command", () => {
  const s = initialStore(),
    q = {
      ...defaultRequest("atlas-search"),
      managerId: "mgr-core-windows",
      backend: "windows",
      image: "dockurr/windows:latest",
      size: { cpu: 2, memory: 4, disk: 64 },
      scenario: "guestBoot",
    };
  const created = submit(s, q, "boot-example", 0);
  const id = created.run.id;
  let run = created.run,
    o = inspectProviderObject(created.store, run);
  assert.equal(run.phase, "provisioning");
  assert.equal(run.receipt.placement, "guestPending");
  assert.match(run.resource.externalId, /^vm\//);
  assert.equal(o.externalId, run.resource.externalId);
  assert.equal(o.state, "booting");
  assert.equal(o.readyAt, null);
  assert.equal(o.commands.length, 0);
  assert.equal(run.receipt.objectCreatedAt, o.createdAt);
  const stillBooting = advance(created.store, 9000);
  assert.equal(read(stillBooting, id), run);
  assert.equal(inspectProviderObject(stillBooting, run), o);
  assert.equal(recoverPlacement(created.store, id, 9000), created.store);
  let ready = confirmGuestReady(reboot(created.store), id, 10000);
  run = read(ready, id);
  o = inspectProviderObject(ready, run);
  assert.equal(run.phase, "running");
  assert.equal(run.receipt.placement, "ready");
  assert.equal(o.state, "ready");
  assert.equal(run.receipt.readyAt, o.readyAt);
  assert.equal(o.commands.length, 1);
  assert.equal(confirmGuestReady(ready, id, 11000), ready);
  ready = advance(ready, 16000);
  assert.equal(read(ready, id).phase, "succeeded");
  const expired = advanceDemoClock(created.store, 90, 999);
  run = read(expired, id);
  assert.equal(run.phase, "cancelled");
  assert.equal(inspectProviderObject(expired, run).commands.length, 0);
  const cleaned = advance(expired, 1200);
  assert.equal(inspectProviderObject(cleaned, run).state, "deleted");
  assert.equal(placementIssue(s, { ...q, backend: "docker", managerId: "mgr-core-docker" }), "scenario");
});
test("failing to seal a required source keeps capacity held until frozen bytes can be attested and replayed", async () => {
  const a = submit(
    initialStore(),
    { ...input("normal"), task: "append", needsDiff: true },
    "required-material",
    0,
  );
  let s = advance(a.store, 1500),
    run = read(s, a.run.id);
  s = freezeMaterial(s, run.id, run.attempt, null);
  s = advance(s, 6000);
  run = read(s, run.id);
  assert.equal(traceStatus(run), "partial");
  assert.equal(run.receipt.release, "pending");
  assert.ok(environmentReserved(run));
  assert.equal(inspectProviderObject(s, run).state, "ready");
  s = replay(s, run.id);
  run = read(s, run.id);
  assert.equal(run.material.status, "freezing");
  const hash = await digestMaterial(run.material.bytes);
  s = freezeMaterial(s, run.id, run.attempt, hash);
  s = advance(s, 8000);
  s = recordDigest(s, run.id, run.attempt, hash);
  run = read(s, run.id);
  assert.equal(traceStatus(run), "complete");
  assert.equal(run.receipt.release, "released");
  assert.deepEqual(inspectProviderObject(s, run).markers, [run.id]);
});
test("a lost executor exit recovers the exact frozen marker bytes even after reconnect", () => {
  const a = submit(initialStore(), { ...input("disconnect"), task: "append" }, "disconnected-marker", 0);
  let s = advance(a.store, 4000),
    run = read(s, a.run.id);
  const native = inspectProviderObject(s, run);
  assert.equal(run.phase, "unknown");
  const frozen = native.commands[0].frozenDiff;
  assert.deepEqual(JSON.parse(frozen), ["", run.id + "\n"]);
  s = confirmExit(reboot(s), run.id, "failed");
  run = read(s, run.id);
  assert.equal(run.phase, "succeeded");
  assert.equal(run.manual, false);
  assert.equal(run.material.bytes, frozen);
  assert.deepEqual(inspectProviderObject(s, run).markers, [run.id]);
});
