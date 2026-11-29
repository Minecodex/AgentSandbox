import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { submitPlatformRequest, recoverByKey } from "../src/admission.ts";
import { changeInstance, saveSnapshot, tick, advanceSessionRetentionClock } from "../src/control.ts";
import {
  advance,
  allocated,
  defaultRequest,
  digestMaterial,
  moveDemoTime,
  projectUsage,
  replay,
  workspaceNote,
} from "../src/model.ts";
import { disableManager, probeManager, saveManager } from "../src/infrastructure.ts";
import { providerObject } from "../src/provider-ledger.ts";
import {
  pruneSessionHistory,
  sessionExpired,
  retentionWindow,
  sessionRetentionMs,
  rejectionExpired,
} from "../src/session-retention.ts";
import {
  exampleWorktree,
  filesForInstance,
  freezeWorkspaceSource,
  inPlaceDirectories,
  notePath,
} from "../src/workspace-source.ts";
import { finishOutputUpload, outputDigest, pendingOutputUploads } from "../src/operation-outputs.ts";
import { cancelWaiting } from "../src/workspace-queue.ts";

const project = "agent-lab",
  other = "atlas-search",
  manager = "mgr-lab-docker",
  day = 86400_000,
  wall = 1_000_000;
const empty = { cpu: 0, memory: 0, disk: 0 };
function fresh() {
  const seed = initialStore();
  return {
    ...seed,
    runs: [],
    instances: [],
    queue: [],
    rejections: [],
    providerObjects: [],
    snapshots: [],
    sessions: [],
    outputBlobs: [],
    lastTickWall: wall,
  };
}
function request(s, session, more = {}) {
  const p = more.project ?? project;
  return {
    ...defaultRequest(p),
    managerId: p === project ? manager : "mgr-core-docker",
    credential: s.projects.find((v) => v.id === p).keys[0].id,
    task: "inspect",
    session,
    scenario: "normal",
    needsDiff: false,
    ...more,
  };
}
function send(s, q, k, open, at = wall) {
  const a = submitPlatformRequest(s, q, k, open, at);
  assert.ok(a.run ?? a.queued, a.error ?? "expected admission");
  return a;
}
function past(s, p, id, delta = 0) {
  const w = retentionWindow(s, p, id);
  assert.ok(w.expiresAt !== null);
  return { ...s, clock: w.expiresAt + delta };
}
const row = (s, id) => s.runs.find((r) => r.id === id);

test("one horizon removes a session's output, queued and rejected requests, source snapshot and provider audit without rolling back a live shared workspace", async () => {
  let s = fresh();
  const source = exampleWorktree(["tests/local-case.txt"]),
    old = "joint-retention",
    recent = "another-workflow";
  const build = request(s, old, {
    task: "package",
    workspaceSource: source,
    ttl: 1440,
    outputs: [{ path: "dist/app.zip", required: true }],
    sessionLabels: [{ key: "title", value: "expired session title" }],
  });
  const a = send(s, build, "old-build", "environment");
  s = a.store;
  const box = a.run.sandbox;
  const held = send(s, request(s, old, { instance: box }), "old-wait");
  assert.equal(held.queued.state, "waiting");
  s = cancelWaiting(held.store, held.queued.id, project);
  s = advance(s, wall + 6000);
  for (const job of pendingOutputUploads(s))
    s = finishOutputUpload(s, job, await outputDigest(job.base64));
  const original = s.instances.find((i) => i.id === box);
  const write = request(s, old, {
    instance: box,
    task: "write",
    note: "archived note",
    preparedWrite: {
      before: workspaceNote(s, original),
      digest: await digestMaterial(JSON.stringify([workspaceNote(s, original), "archived note"])),
    },
  });
  const oldWrite = send(s, write, "old-write", undefined, wall + 7000);
  s = advance(oldWrite.store, wall + 12000);
  const snapshot = saveSnapshot(s, project, box, "old-archive");
  assert.ok(snapshot.id);
  s = snapshot.store;
  const rejected = submitPlatformRequest(
    s,
    request(s, old, { managerId: "missing" }),
    "old-bad",
    undefined,
    wall + 14000,
  );
  assert.ok(rejected.rejection);
  s = rejected.store;
  for (let n = 0; n < 9; n++) s = changeInstance(s, project, box, "renew", 1440).store;
  const oldHorizon = retentionWindow(s, project, old);
  s = moveDemoTime(s, day);
  const newer = send(
    s,
    request(s, recent, {
      instance: box,
      task: "write",
      note: "current note",
      preparedWrite: {
        before: "archived note",
        digest: await digestMaterial(JSON.stringify(["archived note", "current note"])),
      },
    }),
    "new-write",
    undefined,
    wall + day,
  );
  s = advance(newer.store, wall + day + 5000);
  const sameName = send(
    s,
    request(s, old, { project: other }),
    "different-project",
    undefined,
    wall + day + 6000,
  );
  s = advance(sameName.store, wall + day + 13000);
  const cleaned = pruneSessionHistory({ ...s, clock: oldHorizon.expiresAt });
  assert.equal(
    cleaned.runs.some((r) => r.request.project === project && r.request.session === old),
    false,
  );
  assert.equal(
    cleaned.queue.some((w) => w.id === held.queued.id),
    false,
  );
  assert.equal(
    cleaned.rejections.some((r) => r.id === rejected.rejection.id),
    false,
  );
  assert.equal(
    cleaned.outputBlobs.some((b) => b.operation === a.run.id),
    false,
  );
  assert.equal(
    cleaned.snapshots.some((x) => x.id === snapshot.id),
    false,
  );
  assert.equal(
    cleaned.sessions.some((x) => x.id === old && x.project === project),
    false,
  );
  assert.ok(row(cleaned, newer.run.id));
  assert.ok(row(cleaned, sameName.run.id));
  const p = providerObject(cleaned, project, box);
  assert.equal(p.state, "ready");
  assert.deepEqual(
    p.commands.map((c) => c.operationId),
    [newer.run.id],
  );
  const handle = cleaned.instances.find((i) => i.id === box);
  assert.equal(handle.phase, "running");
  assert.equal(workspaceNote(cleaned, handle), "current note");
  assert.ok(filesForInstance(cleaned, handle)["dist/app.zip"].base64.length);
  assert.equal(handle.workspaceSource?.files[notePath], undefined);
  assert.ok(!recoverByKey(cleaned, project, "old-write", build.credential).run);
  assert.equal(pruneSessionHistory(cleaned), cleaned);
});

test("in-place files remain on the existing target after all associated operation and provider receipts expire", () => {
  const base = fresh(),
    p = other,
    source = { kind: "inPlace", directory: inPlaceDirectories[0] };
  const q = request(base, "external-directory", {
    project: p,
    backend: "local",
    managerId: "mgr-core-local",
    workspaceSource: source,
    task: "package",
    outputs: [{ path: "dist/app.zip", required: true }],
  });
  const a = send(base, q, "pack-on-host");
  const done = advance(a.store, wall + 5000),
    record = row(done, a.run.id);
  assert.ok(record.generatedFiles["dist/app.zip"].base64.length);
  const node = done.resources.find((n) => n.id === record.resource.id);
  const before = freezeWorkspaceSource(done, source, q, node).files;
  const cleaned = pruneSessionHistory(past(done, p, q.session));
  assert.equal(cleaned.runs.length, 0);
  assert.equal(cleaned.outputBlobs.length, 0);
  assert.equal(providerObject(cleaned, p, record.sandbox), undefined);
  assert.deepEqual(freezeWorkspaceSource(cleaned, source, q, node).files, before);
  assert.deepEqual(cleaned.directoryCheckpoints[0].absorbed, []);
  const restored = restoreStore(JSON.stringify(cleaned));
  assert.deepEqual(freezeWorkspaceSource(restored, source, q, node).files, before);
});

test("only real new activity advances the entire horizon; identical retry, heartbeat, lookup and duplicate evidence replay leave it unchanged", () => {
  const base = fresh(),
    session = "activity-clock",
    q = request(base, session);
  const a = send(base, q, "work"),
    done = advance(a.store, wall + 5000),
    before = retentionWindow(done, project, session);
  let s = moveDemoTime(done, day);
  assert.ok(recoverByKey(s, project, "work", q.credential).run);
  s = send(s, q, "work").store;
  s = replay(s, a.run.id);
  assert.deepEqual(retentionWindow(s, project, session), before);
  const rejected = submitPlatformRequest(
    s,
    { ...q, managerId: "outside" },
    "refusal",
    undefined,
    wall + day,
  );
  assert.ok(rejected.rejection);
  s = moveDemoTime(rejected.store, 1234);
  const again = submitPlatformRequest(
    s,
    { ...q, managerId: "outside" },
    "refusal",
    undefined,
    wall + day + 1234,
  );
  assert.notEqual(again.rejection.id, rejected.rejection.id);
  const w = retentionWindow(again.store, project, session);
  assert.deepEqual(
    [w.lastActivityAt, w.expiresAt],
    [again.rejection.at, again.rejection.at + sessionRetentionMs],
  );
  assert.equal(sessionExpired({ ...again.store, clock: w.expiresAt - 1 }, project, session), false);
  assert.equal(sessionExpired({ ...again.store, clock: w.expiresAt }, project, session), true);
  const noSessionA = submitPlatformRequest(
    again.store,
    { ...q, session: "not a valid ID!" },
    "invalid-id",
    undefined,
    wall,
  );
  const later = moveDemoTime(noSessionA.store, day);
  const noSessionB = submitPlatformRequest(
    later,
    { ...q, session: "?" },
    "another-invalid",
    undefined,
    wall,
  );
  const cutoff = { ...noSessionB.store, clock: noSessionA.rejection.at + sessionRetentionMs };
  assert.equal(rejectionExpired(cutoff, noSessionA.rejection), true);
  assert.equal(rejectionExpired(cutoff, noSessionB.rejection), false);
});

test("an active operation or waiter protects its entire session; an offline terminal trace and an unfinished upload cannot keep content forever", () => {
  let s = fresh();
  const q = request(s, "shared", { task: "inspect" });
  const first = send(s, q, "early"),
    done = advance(first.store, wall + 4000);
  const live = send(done, { ...q, scenario: "longRunning" }, "live", "active-box", wall + 5000);
  const waiting = send(
    live.store,
    request(live.store, "waiter", { instance: live.run.sandbox }),
    "queued",
    undefined,
    wall + 5100,
  );
  const aged = { ...waiting.store, clock: waiting.store.clock + 2 * sessionRetentionMs };
  assert.ok(retentionWindow(aged, project, "shared").active);
  assert.ok(retentionWindow(aged, project, "waiter").active);
  const kept = pruneSessionHistory(aged);
  assert.ok(row(kept, first.run.id));
  assert.ok(kept.queue.some((w) => w.id === waiting.queued.id));
  const after = tick(kept, wall + 2 * sessionRetentionMs);
  const closed = retentionWindow(after, project, "shared");
  assert.equal(closed.active, false);
  assert.ok(closed.expiresAt > aged.clock);
  s = fresh();
  const audit = send(
    s,
    request(s, "audit-offline", {
      scenario: "auditOffline",
      task: "append",
      needsDiff: true,
      outputs: [{ path: "audit/operations.log", required: true }],
    }),
    "offline",
  );
  s = advance(audit.store, wall + 7000);
  const r = row(s, audit.run.id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.receipt.exportState, "offline");
  assert.equal(r.material.status, "freezing");
  assert.equal(r.deliveries[0].state, "staged");
  const dead = past(s, project, "audit-offline");
  assert.equal(sessionExpired(dead, project, "audit-offline"), true);
  const pruned = pruneSessionHistory(dead);
  assert.equal(pruned.runs.length, 0);
  assert.equal(pruned.outputBlobs.length, 0);
  assert.equal(
    replay(dead, r.id).runs.some((v) => v.id === r.id && v.published),
    false,
  );
  assert.equal(
    advanceSessionRetentionClock(s, wall).runs.some((v) => v.id === r.id),
    false,
  );
});

test("expiring a pending native release purges its commands and bytes without freeing an unconfirmed physical reservation", () => {
  const s = fresh(),
    q = request(s, "offline-hold", { scenario: "releaseLag" }),
    a = send(s, q, "private-step");
  // The original command exits. The deletion worker has yet to receive a response.
  let pending = advance(a.store, wall + 1500),
    r = row(pending, a.run.id);
  assert.equal(r.receipt.release, "pending");
  assert.equal(providerObject(pending, project, r.sandbox).state, "ready");
  const m = pending.managers.find((v) => v.id === manager);
  pending = disableManager(pending, manager).store;
  const removed = pruneSessionHistory(past(pending, project, q.session));
  assert.equal(removed.runs.length, 0);
  assert.equal(removed.sessions.length, 0);
  assert.equal(removed.pendingNativeReleases.length, 1);
  assert.equal(removed.pendingNativeReleases[0].externalId, r.resource.externalId);
  assert.deepEqual(allocated(removed, r.resource.id), q.size);
  assert.deepEqual(projectUsage(removed, project), q.size);
  const native = providerObject(removed, project, r.sandbox);
  assert.deepEqual(native.commands, []);
  assert.deepEqual(native.markers, []);
  assert.equal(native.creationKey, "");
  const otherEngine = { ...m, config: { ...m.config, endpoint: "unix:///another-engine.sock" } };
  let wrong = probeManager(saveManager(removed, otherEngine, manager).store, manager).store;
  wrong = tick(wrong, wall + 1);
  assert.deepEqual(allocated(wrong, r.resource.id), q.size);
  const restored = probeManager(saveManager(wrong, m, manager).store, manager).store;
  const released = tick(restored, wall + 3);
  assert.deepEqual(allocated(released, r.resource.id), empty);
  assert.deepEqual(projectUsage(released, project), empty);
  assert.equal(providerObject(released, project, r.sandbox), undefined);
  assert.equal(released.pendingNativeReleases.length, 0);
});

async function sourcedHandle() {
  const s = fresh(),
    session = "finished-source-owner";
  const opened = send(
    s,
    request(s, session, { workspaceSource: exampleWorktree(["tests/local-case.txt"]) }),
    "open-old-source",
    "old-handle",
  );
  let state = advance(opened.store, wall + 5_000);
  const box = state.instances.find((i) => i.id === opened.run.sandbox);
  const note = "private note from the expired chain";
  const before = workspaceNote(state, box);
  const wrote = send(
    state,
    request(state, session, {
      task: "write",
      instance: box.id,
      note,
      preparedWrite: {
        before,
        digest: await digestMaterial(JSON.stringify([before, note])),
      },
    }),
    "old-source-write",
    undefined,
    wall + 6_000,
  );
  state = advance(wrote.store, wall + 11_000);
  assert.equal(workspaceNote(state, box), note);
  return { state, box, session, note };
}
test("a single seven-day jump erases the reusable checkpoint and its provider when TTL closes the now ownerless workspace", async () => {
  const { state, box, session, note } = await sourcedHandle();
  const snap = saveSnapshot(state, project, box.id, "old-checkpoint");
  assert.ok(snap.id);
  const cleaned = advanceSessionRetentionClock(snap.store, wall + 12_000);
  assert.equal(
    cleaned.runs.some((r) => r.request.project === project && r.request.session === session),
    false,
  );
  assert.equal(
    cleaned.instances.some((i) => i.id === box.id),
    false,
  );
  assert.equal(providerObject(cleaned, project, box.id), undefined);
  assert.equal(
    cleaned.snapshots.some((v) => v.id === snap.id),
    false,
  );
  assert.equal(JSON.stringify(cleaned).includes(note), false);
  assert.equal(
    restoreStore(JSON.stringify(cleaned)).instances.some((i) => i.id === box.id),
    false,
  );
});
test("a live ownerless checkpoint remains usable until its actual close, which removes it without a new retention period", async () => {
  const { state, box, session, note } = await sourcedHandle();
  let s = state;
  for (let n = 0; n < 8; n++) s = changeInstance(s, project, box.id, "renew", 1440).store;
  const live = pruneSessionHistory(past(s, project, session));
  const working = live.instances.find((i) => i.id === box.id);
  assert.equal(working.phase, "running");
  assert.equal(workspaceNote(live, working), note);
  const closed = changeInstance(live, project, box.id, "terminate");
  assert.equal(closed.id, box.id);
  assert.equal(
    closed.store.instances.some((i) => i.id === box.id),
    false,
  );
  assert.equal(providerObject(closed.store, project, box.id), undefined);
  assert.equal(JSON.stringify(closed.store).includes(note), false);
});
test("termination keeps current files for a second unexpired session on that handle, then purges after its own cutoff", async () => {
  const { state, box, session } = await sourcedHandle();
  const firstEnd = retentionWindow(state, project, session).expiresAt;
  const before = moveDemoTime(state, 60_000),
    recent = "newer-workspace-owner",
    text = "still in the second session";
  const w = send(
    before,
    request(before, recent, {
      task: "write",
      instance: box.id,
      note: text,
      preparedWrite: {
        before: workspaceNote(before, box),
        digest: await digestMaterial(JSON.stringify([workspaceNote(before, box), text])),
      },
    }),
    "newer-write",
    undefined,
    wall + 80_000,
  );
  const done = advance(w.store, wall + 85_000);
  const retained = tick({ ...done, clock: firstEnd, lastTickWall: wall + 86_000 }, wall + 86_000, true);
  assert.equal(
    retained.runs.some((r) => r.request.session === session),
    false,
  );
  assert.ok(row(retained, w.run.id));
  const stopped = retained.instances.find((i) => i.id === box.id);
  assert.equal(stopped.phase, "terminated");
  assert.equal(workspaceNote(retained, stopped), text);
  const cleaned = pruneSessionHistory(past(retained, project, recent));
  assert.equal(
    cleaned.instances.some((i) => i.id === box.id),
    false,
  );
  assert.equal(providerObject(cleaned, project, box.id), undefined);
});
