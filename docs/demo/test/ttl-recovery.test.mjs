import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceDemoClock, advanceToSshCheck, createInstance, tick } from "../src/control.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { disableManager, probeManager, saveManager } from "../src/infrastructure.ts";
import {
  allocated,
  confirmExit,
  confirmGuestReady,
  defaultRequest,
  environmentReserved,
  holdsLease,
  inspectProviderObject,
  placementIssue,
  projectUsage,
  reconcileRelease,
  recoverPlacement,
  submit,
} from "../src/model.ts";
import { providerObject, storeObject } from "../src/provider-ledger.ts";

const wall = 1_000_000,
  minute = 60_000;
const zero = { cpu: 0, memory: 0, disk: 0 };
const project = "agent-lab",
  manager = "mgr-lab-docker";
function fresh() {
  return {
    ...initialStore(),
    lastTickWall: wall,
    runs: [],
    instances: [],
    providerObjects: [],
    snapshots: [],
    sessions: [],
  };
}
function request(patch = {}) {
  return {
    ...defaultRequest(project),
    managerId: manager,
    scenario: "longRunning",
    task: "inspect",
    ttl: 1,
    needsDiff: false,
    ...patch,
  };
}
function start(s, q, key, at = wall) {
  const r = submit(s, q, key, at);
  assert.equal(r.error, null);
  assert.ok(r.run);
  return { s: r.store, id: r.run.id };
}
const run = (s, id) => s.runs.find((r) => r.id === id);
const object = (s, id) => inspectProviderObject(s, run(s, id));
const reboot = (s) => restoreStore(JSON.stringify(s));
function budget(s, id, expected) {
  const r = run(s, id);
  assert.deepEqual(allocated(s, r.resource.id), expected, "node reservation");
  assert.deepEqual(projectUsage(s, r.request.project), expected, "project reservation");
}
function checkClosed(s, id, phase, original) {
  const r = run(s, id),
    o = object(s, id);
  assert.deepEqual(
    [r.phase, r.receipt.release, holdsLease(r), environmentReserved(r)],
    [phase, "released", false, false],
  );
  assert.equal(o.externalId, original.externalId);
  assert.equal(o.state, "deleted");
  assert.ok(o.releasedAt !== null && r.receipt.releasedAt !== null);
  assert.equal(o.commands.length, 1);
  assert.deepEqual([o.commands[0].id, o.commands[0].state], [original.commands[0].id, phase]);
  assert.equal(r.outbox.filter((e) => e.kind === "exit").length, 1);
  budget(s, id, zero);
}
const settle = (s, now) => tick(tick(s, now), now + 2_000);

test("a restored wall anchor and a manual clock advance each count elapsed time once", () => {
  const base = fresh();
  const made = createInstance(base, {
    project,
    name: "clock-reference",
    managerId: manager,
    backend: "docker",
    ttl: 15,
  });
  assert.ok(made.id);
  const first = tick(made.store, wall + 10_000);
  assert.equal(first.clock, base.clock + 10_000);
  const restored = tick(reboot(first), wall + 10_000);
  assert.equal(restored.clock, first.clock);
  const jumped = advanceDemoClock(restored, 5, wall + 10_000);
  assert.equal(jumped.clock, first.clock + 5 * minute);
  assert.equal(tick(jumped, wall + 20_000).clock, jumped.clock + 10_000);
});

test("expired offline managed command is cancelled on its original endpoint, frees one reservation and cannot release later work", () => {
  const q = request();
  let { s, id } = start(fresh(), q, "ttl-running");
  const original = object(s, id),
    attempt = run(s, id).attempt;
  s = advanceDemoClock(disableManager(s, manager).store, 5, wall + 20);
  assert.equal(run(s, id).phase, "unknown");
  assert.equal(run(s, id).receipt.commandId, original.commands[0].id);
  assert.equal(object(s, id).commands[0].state, "running");
  assert.equal(holdsLease(run(s, id)), true);
  budget(s, id, q.size);

  s = reboot(s);
  s = probeManager(s, manager).store;
  // Keep wall time below the command's natural finish time throughout reconciliation.
  s = settle(s, wall + 30);
  checkClosed(s, id, "cancelled", original);
  const closed = run(s, id),
    tombstone = object(s, id);
  assert.equal(closed.attempt, attempt);
  assert.equal(closed.receipt.cancel, "confirmed");
  assert.equal(submit(s, q, "ttl-running", wall + 3000).run.id, id);
  const next = start(s, { ...q, ttl: 5 }, "ttl-next", wall + 3000);
  s = tick(reconcileRelease(next.s, id), wall + 3500);
  assert.deepEqual(
    [run(s, id).receipt.releasedAt, object(s, id).releasedAt],
    [closed.receipt.releasedAt, tombstone.releasedAt],
  );
  assert.equal(run(s, next.id).phase, "running");
  assert.equal(s.providerObjects.length, 2);
  budget(s, next.id, q.size);
});

for (const [scenario, expected] of [
  ["longRunning", "succeeded"],
  ["failure", "failed"],
]) {
  test(
    "expiry reconciles an offline original " + expected + " result without issuing a cancellation",
    () => {
      const q = request({ scenario, ttl: 2 });
      let { s, id } = start(fresh(), q, "finished-while-offline");
      const original = object(s, id);
      s = disableManager(s, manager).store;
      s = tick(s, wall + minute + 3000);
      assert.equal(run(s, id).phase, "unknown");
      assert.equal(object(s, id).commands[0].state, expected);
      assert.equal(run(s, id).receipt.cancel, "none");
      budget(s, id, q.size);
      s = tick(s, wall + 2 * minute + 3000);
      assert.equal(run(s, id).phase, "unknown");
      const receivedBefore = object(s, id).commands[0];
      s = settle(probeManager(reboot(s), manager).store, wall + 2 * minute + 4000);
      checkClosed(s, id, expected, original);
      assert.deepEqual(
        [run(s, id).exitCode, run(s, id).manual, run(s, id).receipt.cancel],
        [receivedBefore.exitCode, false, "none"],
      );
      assert.deepEqual(object(s, id).commands[0], receivedBefore);
    },
  );
}

for (const [scenario, overrides] of [
  ["createLost", {}],
  [
    "guestBoot",
    {
      backend: "windows",
      project: "atlas-search",
      managerId: "mgr-core-windows",
      image: "dockurr/windows:latest",
      size: { cpu: 2, memory: 4, disk: 64 },
    },
  ],
]) {
  test(
    "elapsed wall TTL retires " +
      scenario +
      " without dispatching a late command or advancing the demo clock manually",
    () => {
      const q = request({ scenario, ...overrides });
      let { s, id } = start(fresh(), q, "late-create-" + scenario);
      const provider = object(s, id);
      assert.equal(run(s, id).phase, "provisioning");
      assert.equal(provider.commands.length, 0);
      s = disableManager(s, q.managerId).store;
      s = tick(s, wall + minute + 25);
      assert.ok(s.clock >= run(s, id).expires);
      budget(s, id, q.size);
      s = probeManager(reboot(s), q.managerId).store;

      // A delayed native receipt arriving after the deadline must never start its command.
      const reconcile = scenario === "createLost" ? recoverPlacement : confirmGuestReady;
      s = reconcile(s, id, wall + minute + 30);
      s = settle(s, wall + minute + 31);
      const r = run(s, id),
        o = object(s, id);
      assert.deepEqual(
        [r.phase, r.receipt.commandId, r.receipt.release],
        ["cancelled", null, "released"],
      );
      assert.equal(o.externalId, provider.externalId);
      assert.equal(o.state, "deleted");
      assert.equal(o.commands.length, 0);
      assert.equal(
        r.outbox.some((e) => e.kind === "command"),
        false,
      );
      budget(s, id, zero);
    },
  );
}

test("a known guest native ID must match on both readiness and lease-expiry reconciliation", () => {
  let { s, id } = start(
    fresh(),
    request({
      scenario: "guestBoot",
      project: "atlas-search",
      managerId: "mgr-core-windows",
      backend: "windows",
      image: "dockurr/windows:latest",
      size: { cpu: 2, memory: 4, disk: 64 },
    }),
    "known-guest",
  );
  const original = object(s, id),
    planned = run(s, id),
    foreign = { ...original, externalId: "vm/unrelated" };
  s = storeObject(s, foreign);
  s = confirmGuestReady(s, id, wall + 20);
  assert.equal(run(s, id).phase, "provisioning");
  assert.equal(run(s, id).resource.externalId, original.externalId);
  s = settle(s, wall + minute + 20);
  assert.equal(object(s, id).externalId, foreign.externalId);
  assert.equal(object(s, id).state, "booting");
  assert.equal(object(s, id).commands.length, 0);
  assert.ok(environmentReserved(run(s, id)));
  budget(s, id, planned.request.size);
  s = settle(storeObject(s, original), wall + minute + 4000);
  assert.equal(run(s, id).receipt.release, "released");
  assert.equal(object(s, id).commands.length, 0);
  assert.equal(object(s, id).state, "deleted");
  budget(s, id, zero);
});

for (const mismatch of ["source", "object", "command"]) {
  test(
    "an expired managed reservation cannot cancel or release through a mismatched " + mismatch,
    () => {
      const q = request();
      let { s, id } = start(fresh(), q, "wrong-" + mismatch);
      const m = s.managers.find((v) => v.id === manager),
        original = object(s, id);
      s = advanceDemoClock(disableManager(s, manager).store, 5, wall + 50);
      if (mismatch === "source")
        s = saveManager(
          s,
          { ...m, config: { ...m.config, endpoint: "unix:///other-engine.sock" } },
          m.id,
        ).store;
      if (mismatch === "object")
        s = storeObject(s, { ...original, externalId: "container/another-object" });
      if (mismatch === "command")
        s = storeObject(s, {
          ...original,
          commands: original.commands.map((c) => ({ ...c, id: "cmd/another-command" })),
        });
      s = settle(probeManager(s, m.id).store, wall + 60);
      assert.equal(run(s, id).phase, "unknown");
      assert.equal(object(s, id).state, "ready");
      assert.deepEqual(
        object(s, id).commands.map((c) => c.state),
        ["running"],
      );
      budget(s, id, q.size);
      if (mismatch === "source") s = probeManager(saveManager(s, m, m.id).store, m.id).store;
      else s = storeObject(s, original);
      s = settle(s, wall + 3000);
      checkClosed(s, id, "cancelled", original);
    },
  );
}

test("expired SSH-only work follows its five receipt checks independently of TTL and never deletes the host", () => {
  const q = request({
    backend: "ssh",
    managerId: "mgr-lab-ssh",
    scenario: "disconnect",
    connection: {
      host: "other.example.invalid",
      credentialRef: "vault/test/identity",
      trustRef: "trust/test/hostkeys",
    },
  });
  let { s, id } = start(fresh(), q, "no-native-command");
  s = tick(s, wall + 5000);
  assert.equal(run(s, id).phase, "unknown");
  assert.equal(run(s, id).receipt.commandId, null);
  s = disableManager(s, q.managerId).store;
  s = tick(s, wall + minute + 1000);
  s = settle(probeManager(s, q.managerId).store, wall + minute + 1200);
  assert.ok(holdsLease(run(s, id)));
  assert.equal(run(s, id).phase, "unknown");
  assert.deepEqual([object(s, id).state, object(s, id).commands.length], ["ready", 0]);
  assert.equal(confirmExit(s, id, "succeeded"), s);
  for (let n = 0; n < 12 && run(s, id).phase === "unknown"; n++)
    s = advanceToSshCheck(s, id, wall + minute + 5000);
  assert.deepEqual([run(s, id).phase, run(s, id).manual, run(s, id).ended], ["failed", false, null]);
  assert.equal(run(s, id).supervision.reason, "ssh_retries_exhausted");
  assert.equal(run(s, id).supervision.ssh.attempts.length, 5);
  assert.deepEqual([run(s, id).receipt.release, object(s, id).state], ["detached", "detached"]);
});

function reusable() {
  const s = fresh();
  const made = createInstance(s, {
    project,
    name: "reusable",
    managerId: manager,
    backend: "docker",
    size: { cpu: 2, memory: 3, disk: 8 },
    ttl: 1,
  });
  assert.ok(made.id);
  return { s: made.store, box: made.store.instances.find((i) => i.id === made.id) };
}
test("reusable sandbox TTL blocks new calls, drains the existing command and reclaims its single reservation", () => {
  const env = reusable(),
    box = env.box,
    q = request({ instance: box.id, size: box.size });
  let { s, id } = start(tick(env.s, wall + 50_000), q, "draining-command", wall + 50_000);
  s = tick(s, wall + minute + 1000);
  assert.equal(s.instances.find((i) => i.id === box.id).phase, "draining");
  assert.equal(providerObject(s, project, box.id).state, "ready");
  assert.ok(holdsLease(run(s, id)));
  assert.equal(placementIssue(s, q), "instanceUnavailable");
  budget(s, id, box.size);
  s = settle(s, wall + 2 * minute + 1000);
  assert.equal(run(s, id).phase, "succeeded");
  assert.equal(run(s, id).receipt.release, "retained");
  assert.equal(s.instances.find((i) => i.id === box.id).phase, "terminated");
  const o = providerObject(s, project, box.id);
  assert.equal(o.externalId, box.externalId);
  assert.equal(o.state, "deleted");
  assert.equal(o.commands.length, 1);
  budget(s, id, zero);
  assert.deepEqual(
    s.instances.find((i) => i.id === box.id).history.map((h) => h.action),
    ["create", "drain", "expire"],
  );
});
test("reusable release waits for the original node even with the same manager and external ID", () => {
  const env = reusable(),
    box = env.box,
    original = providerObject(env.s, project, box.id);
  let s = storeObject(env.s, { ...original, nodeId: "foreign-node" });
  s = settle(s, wall + minute + 50);
  assert.equal(s.instances.find((i) => i.id === box.id).phase, "draining");
  assert.equal(providerObject(s, project, box.id).state, "ready");
  assert.deepEqual(allocated(s, box.resourceId), box.size);
  s = settle(storeObject(s, original), wall + minute + 4000);
  assert.equal(providerObject(s, project, box.id).state, "deleted");
  assert.deepEqual(allocated(s, box.resourceId), zero);
});
