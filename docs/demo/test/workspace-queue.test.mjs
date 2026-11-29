import assert from "node:assert/strict";
import { test } from "node:test";
import { submitPlatformRequest, recoverByKey } from "../src/admission.ts";
import { changeKey, tick } from "../src/control.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { disableManager, saveExecutionConfig } from "../src/infrastructure.ts";
import {
  allocated,
  confirmExit,
  defaultRequest,
  digestMaterial,
  freezeMaterial,
  holdsLease,
  inspectProviderObject,
  projectUsage,
  reconcileCancellation,
  requestCancellation,
  submit,
  workspaceNote,
  advance,
} from "../src/model.ts";
import { providerObject, storeObject } from "../src/provider-ledger.ts";
import {
  advanceWorkspaceQueue,
  cancelWaiting,
  maxWorkspaceWaiters,
  submitWithWait,
  waitSubmissionIssue,
} from "../src/workspace-queue.ts";

const wall = 1_000_000,
  project = "agent-lab",
  managerId = "mgr-lab-docker";
const rOf = (s, id) => s.runs.find((r) => r.id === id);
const wOf = (s, id) => s.queue?.find((w) => w.id === id);
const boot = (s) => restoreStore(JSON.stringify(s));
function setup(patch = {}) {
  const seed = initialStore();
  const base = {
    ...seed,
    runs: [],
    instances: [],
    providerObjects: [],
    queue: [],
    rejections: [],
    sessions: [],
    snapshots: [],
    lastTickWall: wall,
  };
  const q = {
    ...defaultRequest(project),
    managerId,
    credential: base.projects.find((p) => p.id === project).keys[0].id,
    scenario: "normal",
    task: "inspect",
    needsDiff: false,
    ...patch,
  };
  const head = { ...q, scenario: "longRunning", ...patch };
  const start = submitWithWait(base, head, "head", "handle", wall);
  assert.ok(start.run, start.error ?? "head accepted");
  const box = start.store.instances.find((i) => i.id === start.run.sandbox);
  const bound = {
    ...q,
    instance: box.id,
    managerId: box.managerId,
    backend: box.backend,
    target: box.resourceId,
    size: { ...box.size },
    ttl: undefined,
    image: undefined,
    connection: undefined,
  };
  return { base, s: start.store, q, bound, box, head: start.run };
}
function wait(s, q, key, workspaceKey, at = wall) {
  assert.equal(waitSubmissionIssue(s, q, key, workspaceKey), null);
  const result = submitWithWait(s, q, key, workspaceKey, at);
  assert.ok(result.queued, result.error ?? "queue receipt");
  assert.equal(result.run, null);
  return result;
}
const stop = (s, id) => reconcileCancellation(requestCancellation(s, id), id);

test("one handle runs FIFO across sessions with stable IDs, frozen labels and one budget, preserving serial after unrelated op and req receipts", () => {
  const f = setup(),
    q1 = {
      ...f.bound,
      session: "session-a",
      labels: [{ key: "test", value: "initial" }],
      sessionLabels: [{ key: "title", value: "Original" }],
    },
    q2 = {
      ...f.bound,
      session: "session-a",
      labels: [{ key: "test", value: "second" }],
      sessionLabels: [{ key: "title", value: "Renamed" }],
    };
  const one = wait(f.s, q1, "first"),
    two = wait(one.store, q2, "second");
  const id1 = one.queued.id,
    id2 = two.queued.id;
  let s = two.store;
  assert.equal(wOf(s, id1).blockedBy, f.head.id);
  assert.equal(one.queued.deadline - one.queued.created, 30_000);
  assert.equal(one.queued.finishedAt, null);
  assert.equal(s.runs.filter(holdsLease).length, 1);
  assert.equal(providerObject(s, project, f.box.id).commands.length, 1);
  assert.deepEqual(allocated(s, f.box.resourceId), f.box.size);
  assert.deepEqual(projectUsage(s, project), f.box.size);
  q1.labels[0].value = "caller-mutated";
  assert.equal(wOf(s, id1).labels[0].value, "initial");
  const other = submitWithWait(s, { ...f.q, scenario: "longRunning" }, "other-call", "other-box", wall);
  assert.ok(other.run);
  const refused = submitPlatformRequest(
    other.store,
    { ...f.bound, waitTimeoutMs: 0 },
    "immediate",
    undefined,
    wall,
  );
  assert.equal(refused.error, "instanceBusy");
  assert.match(refused.rejection.id, /^req-/);
  const serial = refused.store.serial;
  s = boot(stop(refused.store, f.head.id));
  assert.equal(
    submit(s, { ...f.bound, task: "verify" }, "old-caller", wall).error,
    "instanceBusy",
    "a direct caller may not jump the queue",
  );
  s = tick(s, wall + 1000);
  const first = rOf(s, id1);
  assert.deepEqual(
    [first.trace, first.span, first.created],
    [one.queued.trace, one.queued.span, one.queued.created],
  );
  assert.ok(first.started >= first.created);
  assert.equal(first.queuedAt, one.queued.created);
  assert.equal(first.sessionLabels[0].value, "Original");
  assert.equal(s.sessions.find((x) => x.id === "session-a").labels[0].value, "Renamed");
  assert.equal(rOf(s, id2), undefined);
  assert.equal(wOf(s, id2).blockedBy, id1);
  assert.equal(
    cancelWaiting(s, id1, project),
    s,
    "cancelling a wait cannot cancel an already dispatched command",
  );
  assert.equal(providerObject(s, project, f.box.id).commands.at(-1).state, "running");
  assert.equal(s.serial, serial);
  s = tick(s, wall + 4000);
  assert.equal(rOf(s, id2).phase, "running");
  assert.deepEqual(
    providerObject(s, project, f.box.id).commands.map((c) => c.operationId),
    [f.head.id, id1, id2],
  );
  assert.equal(s.serial, serial);
  assert.ok(wOf(s, id1).finishedAt !== null && wOf(s, id2).state === "dispatched");
  const replay = submitWithWait(s, { ...q2, waitTimeoutMs: 30000 }, "second", undefined, wall + 5000);
  assert.equal(replay.run.id, id2);
  assert.equal(replay.store, s);
  assert.equal(recoverByKey(s, project, "first", f.q.credential).run.id, id1);
  const later = submitWithWait(s, f.q, "latest", "third-box", wall + 5000);
  assert.ok(later.run);
  assert.ok(parseInt(later.run.id.slice(3), 16) > serial);
});

test("wait limits validate, zero fails immediately, equal default retries recover a cancelled or expired receipt without side effects", () => {
  const { s, bound, head } = setup();
  for (const limit of [-1, 120001, 1.5, NaN, null]) {
    const q = { ...bound, waitTimeoutMs: limit };
    assert.equal(waitSubmissionIssue(s, q, "bad"), "invalidWait");
    assert.equal(submitWithWait(s, q, "bad", undefined, wall).store, s);
  }
  assert.equal(
    submitWithWait(s, { ...bound, waitTimeoutMs: 0 }, "no-wait", undefined, wall).error,
    "instanceBusy",
  );
  const a = wait(s, bound, "default"),
    b = wait(a.store, { ...bound, waitTimeoutMs: 5 }, "short");
  assert.equal(
    submitWithWait(b.store, { ...bound, waitTimeoutMs: 30000 }, "default", undefined, wall).queued.id,
    a.queued.id,
  );
  assert.equal(
    submitWithWait(b.store, { ...bound, waitTimeoutMs: 60000 }, "default", undefined, wall).error,
    "idempotencyConflict",
  );
  assert.equal(cancelWaiting(b.store, a.queued.id, "atlas-search"), b.store);
  let next = cancelWaiting(b.store, a.queued.id, project);
  assert.equal(cancelWaiting(next, a.queued.id), next);
  next = tick(boot(next), wall + 1_000);
  assert.equal(wOf(next, b.queued.id).state, "timedOut");
  assert.equal(wOf(next, a.queued.id).state, "cancelled");
  next = tick(stop(next, head.id), wall + 2000);
  for (const [q, key, ref] of [
    [bound, "default", a.queued],
    [{ ...bound, waitTimeoutMs: 5 }, "short", b.queued],
  ]) {
    assert.equal(submitWithWait(next, q, key, undefined, wall).queued.id, ref.id);
    assert.equal(rOf(next, ref.id), undefined);
    assert.equal(
      submitWithWait(next, { ...q, task: "verify" }, key, undefined, wall).error,
      "idempotencyConflict",
    );
    assert.equal(submit(next, q, key, wall).run, null);
  }
  assert.equal(providerObject(next, project, bound.instance).commands.length, 1);
});

test("bounded waiters do not consume project concurrency and cannot queue unrelated saturation", () => {
  const f = setup();
  let s = { ...f.s, projects: f.s.projects.map((p) => (p.id === project ? { ...p, parallel: 1 } : p)) };
  for (let i = 0; i < maxWorkspaceWaiters; i++) s = wait(s, f.bound, "fifo-" + i).store;
  assert.equal(submitWithWait(s, f.bound, "overflow", undefined, wall).error, "queueFull");
  assert.equal(submitWithWait(s, f.q, "unrelated", "new-handle", wall).error, "concurrency");
  assert.equal(s.runs.length, 1);
  assert.equal(s.instances.length, 1);
  assert.equal(s.queue.filter((w) => w.state === "waiting").length, maxWorkspaceWaiters);
  assert.deepEqual(projectUsage(s, project), f.box.size);
  s = cancelWaiting(s, s.queue[0].id);
  assert.ok(wait(s, f.bound, "one-more").queued);
});

test("an uncertain command permanently blocks existing waiters and new waiting submissions with its original identity", () => {
  const f = setup({ scenario: "disconnect" });
  const normal = { ...f.bound, scenario: "normal", waitTimeoutMs: 10000 };
  const a = wait(f.s, normal, "before-loss");
  let s = advance(a.store, wall + 3000);
  assert.equal(rOf(s, f.head.id).phase, "unknown");
  assert.deepEqual([wOf(s, a.queued.id).state, wOf(s, a.queued.id).blockedBy], ["blocked", f.head.id]);
  const b = wait(s, normal, "during-loss");
  assert.equal(b.queued.error, "workspaceUncertain");
  assert.equal(b.queued.blockedBy, f.head.id);
  s = tick(confirmExit(boot(b.store), f.head.id, "succeeded"), wall + 5000);
  assert.equal(s.runs.length, 1);
  assert.equal(providerObject(s, project, f.box.id).commands.length, 1);
  assert.equal(submitWithWait(s, normal, "during-loss", undefined, wall + 6000).queued.state, "blocked");
  assert.ok(submitWithWait(s, normal, "explicit-new", undefined, wall + 6000).run);
});
test("a slot consumed by another workspace before promotion blocks the waiter without oversubscribing the project", () => {
  const f = setup(),
    a = wait(f.s, f.bound, "waiting");
  const other = submitWithWait(
    a.store,
    { ...f.q, scenario: "longRunning" },
    "unrelated",
    "another",
    wall,
  );
  assert.ok(other.run);
  let s = stop(other.store, f.head.id);
  s = { ...s, projects: s.projects.map((p) => (p.id === project ? { ...p, parallel: 1 } : p)) };
  s = advanceWorkspaceQueue(s, wall + 10);
  const w = wOf(s, a.queued.id);
  assert.deepEqual([w.state, w.error, w.blockedBy], ["blocked", "concurrency", null]);
  assert.equal(s.runs.filter(holdsLease).length, 1);
  assert.equal(providerObject(s, project, f.box.id).commands.length, 1);
});

for (const [key, want] of [
  ["credential", "credential"],
  ["scope", "noManagerGrant"],
  ["paused", "projectDisabled"],
  ["manager", "managerDisabled"],
  ["quota", "quota"],
  ["capacity", "capacity"],
  ["expiry", "instanceUnavailable"],
  ["native", "instanceUnavailable"],
]) {
  test(
    "queue dispatch rechecks " + key + " and leaves the original workspace untouched on refusal",
    () => {
      const f = setup(),
        queued = wait(f.s, f.bound, "deferred");
      let s = stop(queued.store, f.head.id);
      if (key === "credential") {
        s = changeKey(s, project, "replacement").store;
        s = changeKey(s, project, "", f.q.credential).store;
      }
      if (key === "scope") {
        const p = s.projects.find((p) => p.id === project);
        s = saveExecutionConfig(s, project, [], { ...p.defaults, managerId: "" }).store;
      }
      if (key === "paused" || key === "quota")
        s = {
          ...s,
          projects: s.projects.map((p) =>
            p.id !== project
              ? p
              : key === "paused"
                ? { ...p, enabled: false }
                : { ...p, limit: { ...p.limit, cpu: 0.5 } },
          ),
        };
      if (key === "manager") s = disableManager(s, managerId).store;
      if (key === "capacity")
        s = {
          ...s,
          resources: s.resources.map((n) =>
            n.id === f.box.resourceId ? { ...n, capacity: { ...n.capacity, cpu: 0.5 } } : n,
          ),
        };
      if (key === "expiry")
        s = {
          ...s,
          instances: s.instances.map((i) => (i.id === f.box.id ? { ...i, expires: s.clock } : i)),
        };
      if (key === "native")
        s = storeObject(s, {
          ...providerObject(s, project, f.box.id),
          externalId: "another-native-object",
        });
      s = advanceWorkspaceQueue(s, wall + 1000);
      const w = wOf(s, queued.queued.id);
      assert.deepEqual([w.state, w.error], ["blocked", want]);
      assert.equal(rOf(s, w.id), undefined);
      assert.equal(providerObject(s, project, f.box.id).commands.length, 1);
    },
  );
}

test("open keys bind queued calls to their workspace, with stable replay after grant changes and no cross-project key reuse", () => {
  const f = setup();
  const a = wait(f.s, f.q, "work", "handle");
  const id = a.queued.id;
  assert.equal(a.queued.sandbox, f.box.id);
  assert.equal(
    submitWithWait(a.store, f.q, "work", "different-workspace", wall).error,
    "idempotencyConflict",
  );
  assert.equal(
    submitWithWait(a.store, { ...f.q, image: "different:v4" }, "work", "handle", wall).error,
    "idempotencyConflict",
  );
  assert.equal(
    submitWithWait(a.store, { ...f.bound, instance: "foreign" }, "work", undefined, wall).error,
    "idempotencyConflict",
  );
  assert.equal(submitWithWait(a.store, f.q, "work", undefined, wall).error, "idempotencyConflict");
  const other = submitWithWait(
    a.store,
    { ...f.q, project: "atlas-search", managerId: "mgr-core-docker", credential: undefined },
    "work",
    "handle",
    wall,
  );
  assert.ok(other.run);
  assert.notEqual(other.run.id, id);
  const p = other.store.projects.find((v) => v.id === project);
  const revoked = saveExecutionConfig(other.store, project, [], {
    ...p.defaults,
    managerId: "",
    ttl: 515,
  }).store;
  assert.equal(submitWithWait(revoked, f.q, "work", "handle", wall).queued.id, id);
  assert.equal(
    submitWithWait(revoked, { ...f.q, scenario: "longRunning" }, "head", "handle", wall).run.id,
    f.head.id,
  );
});
test("queued writes refuse an obsolete content version without overwriting the successful predecessor", async () => {
  const firstNote = "first write";
  const f = setup({
    task: "write",
    scenario: "normal",
    note: firstNote,
    preparedWrite: { before: "", digest: await digestMaterial(JSON.stringify(["", firstNote])) },
  });
  const queued = wait(
    f.s,
    {
      ...f.bound,
      note: "stale replacement",
      preparedWrite: {
        before: "",
        digest: await digestMaterial(JSON.stringify(["", "stale replacement"])),
      },
    },
    "second-write",
  );
  const s = tick(boot(queued.store), wall + 3000),
    w = wOf(s, queued.queued.id);
  assert.deepEqual([w.state, w.error], ["blocked", "conflict"]);
  assert.equal(workspaceNote(s, f.box), firstNote);
  assert.equal(rOf(s, w.id), undefined);
  assert.equal(providerObject(s, project, f.box.id).commands.length, 1);
});
test("unchanged-baseline queued writes recompute proof from applied bytes, never from the waiting client's hash", async () => {
  const f = setup(),
    text = "queued file";
  const q = {
    ...f.bound,
    task: "write",
    note: text,
    preparedWrite: { before: "", digest: "f".repeat(64) },
  };
  const a = wait(f.s, q, "write-proof");
  let s = tick(stop(a.store, f.head.id), wall + 1000);
  assert.equal(rOf(s, a.queued.id).id, a.queued.id);
  s = tick(s, wall + 4000);
  let r = rOf(s, a.queued.id);
  assert.equal(r.material.status, "freezing");
  assert.equal(r.material.digest, "");
  assert.equal(r.material.bytes, JSON.stringify(["", text]));
  const hash = await digestMaterial(r.material.bytes);
  s = freezeMaterial(s, r.id, r.attempt, hash);
  r = rOf(s, r.id);
  assert.equal(r.material.digest, hash);
  assert.equal(r.outbox.find((e) => e.kind === "file").digest, hash);
  assert.notEqual(hash, q.preparedWrite.digest);
  assert.equal(workspaceNote(s, f.box), text);
  assert.equal(inspectProviderObject(s, r).commands.length, 2);
});

function projectEvidence(s, requirements) {
  const owner = s.projects.find((p) => p.id === project);
  const updated = saveExecutionConfig(s, project, owner.managerIds, owner.defaults, requirements);
  assert.equal(updated.error, undefined);
  return updated.store;
}
function collectorUnavailable(s, nodeId, collector) {
  return {
    ...s,
    resources: s.resources.map((r) =>
      r.id === nodeId ? { ...r, capture: { ...r.capture, [collector]: false } } : r,
    ),
  };
}
test("an enqueued project evidence promise survives relaxation, restart and retry without changing the caller payload", () => {
  const f = setup(),
    start = projectEvidence(f.s, ["workspace_diff"]);
  const q = { ...f.bound, requiredEvidence: ["egress_destination"] };
  const accepted = wait(start, q, "relaxed-floor");
  const id = accepted.queued.id;
  assert.deepEqual(accepted.queued.requiredEvidenceAtAcceptance, [
    "workspace_diff",
    "egress_destination",
  ]);
  assert.deepEqual(accepted.queued.request.requiredEvidence, ["egress_destination"]);
  const ready = stop(projectEvidence(boot(accepted.store), []), f.head.id);
  assert.equal(submitWithWait(ready, q, "relaxed-floor", undefined, wall).queued.id, id);

  const degraded = collectorUnavailable(ready, f.box.resourceId, "workspaceDiff");
  const blocked = tick(degraded, wall + 1000);
  assert.deepEqual([wOf(blocked, id).state, wOf(blocked, id).error], ["blocked", "coverage"]);
  assert.equal(rOf(blocked, id), undefined);
  assert.equal(providerObject(blocked, project, f.box.id).commands.length, 1);
  assert.equal(submitWithWait(blocked, q, "relaxed-floor", undefined, wall).queued.id, id);
  const ok = tick(ready, wall + 1000),
    dispatched = rOf(ok, id);
  assert.deepEqual(dispatched.audit.required, ["workspace_diff", "egress_destination"]);
  assert.deepEqual(dispatched.request.requiredEvidence, ["egress_destination"]);
  assert.equal(submitWithWait(boot(ok), q, "relaxed-floor", undefined, wall).run.id, id);
  assert.equal(
    submitWithWait(
      ok,
      { ...q, requiredEvidence: ["workspace_diff", "egress_destination"] },
      "relaxed-floor",
      undefined,
      wall,
    ).error,
    "idempotencyConflict",
  );
});
test("a tightened project policy augments the original floor and rejects newly missing sources at dispatch", () => {
  const f = setup(),
    start = projectEvidence(f.s, ["workspace_diff"]);
  const q = { ...f.bound, requiredEvidence: undefined };
  const accepted = wait(start, q, "tightened-floor"),
    id = accepted.queued.id;
  const ready = stop(projectEvidence(boot(accepted.store), ["egress_destination"]), f.head.id);
  assert.deepEqual(wOf(ready, id).requiredEvidenceAtAcceptance, ["workspace_diff"]);
  const noEgress = collectorUnavailable(ready, f.box.resourceId, "egress");
  const blocked = tick(noEgress, wall + 1000);
  assert.deepEqual([wOf(blocked, id).state, wOf(blocked, id).error], ["blocked", "egressCoverage"]);
  assert.equal(rOf(blocked, id), undefined);
  assert.equal(submitWithWait(blocked, q, "tightened-floor", undefined, wall).queued.id, id);
  const ok = tick(ready, wall + 1000);
  const dispatched = rOf(ok, id);
  assert.deepEqual(dispatched.audit.required, ["workspace_diff", "egress_destination"]);
  assert.equal(dispatched.request.requiredEvidence, undefined);
  assert.equal(submitWithWait(ok, q, "tightened-floor", undefined, wall).run.id, id);
});
test("a legacy pending receipt with no historical evidence floor is identifiable but cannot implicitly abandon a promise", () => {
  const f = setup(),
    a = wait(f.s, f.bound, "unsnapshotted");
  const archive = JSON.parse(JSON.stringify(a.store));
  delete archive.queue[0].requiredEvidenceAtAcceptance;
  const next = tick(stop(restoreStore(JSON.stringify(archive)), f.head.id), wall + 1000);
  assert.deepEqual(
    [wOf(next, a.queued.id).state, wOf(next, a.queued.id).error],
    ["blocked", "conflict"],
  );
  assert.equal(submitWithWait(next, f.bound, "unsnapshotted", undefined, wall).queued.id, a.queued.id);
  assert.equal(providerObject(next, project, f.box.id).commands.length, 1);
});
