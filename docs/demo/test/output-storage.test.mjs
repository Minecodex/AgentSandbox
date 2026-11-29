import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { createInstance } from "../src/control.ts";
import {
  advance,
  defaultRequest,
  digestMaterial,
  heartbeat,
  traceStatus,
  workspaceNote,
} from "../src/model.ts";
import { submitPlatformRequest } from "../src/admission.ts";
import { advanceWorkspaceQueue, cancelWaiting } from "../src/workspace-queue.ts";
import { exampleWorktree } from "../src/workspace-source.ts";
import {
  finishOutputUpload,
  outputDigest,
  outputSummary,
  pendingOutputUploads,
  readConsoleOutput,
  retryOutputUpload,
  stageDeclaredOutputs,
} from "../src/operation-outputs.ts";
import {
  defaultCaptureLimits,
  defaultOutputStorage,
  outputBudget,
  outputUsage,
  saveOutputStorage,
} from "../src/output-storage.ts";
import { limitCapturedEvidence } from "../src/evidence-limits.ts";
import { sessionRetentionMs } from "../src/session-retention.ts";
const owner = "agent-lab",
  binary = "fixtures/payload.bin",
  extra = "fixtures/local-extra.bin",
  archive = "dist/app.zip";
const output = (path, required = true) => ({ path, required });
const req = (s, fields = {}) => ({
  ...defaultRequest(owner),
  managerId: "mgr-lab-docker",
  session: "q15-storage",
  task: "inspect",
  credential: s.projects.find((p) => p.id === owner).keys.find((k) => k.active).id,
  workspaceSource: exampleWorktree([extra]),
  ...fields,
});
const get = (s, id) => s.runs.find((r) => r.id === id);
function policy(s, limitBytes, maxFileBytes = limitBytes, capture = defaultCaptureLimits) {
  const v = saveOutputStorage(s, owner, { limitBytes, maxFileBytes }, capture);
  assert.ok(!v.error, v.error);
  return v.store;
}
const submit = (s, q, key, wall = 0) => submitPlatformRequest(s, q, key, undefined, wall);
async function upload(s) {
  for (const job of pendingOutputUploads(s))
    if (job.base64 !== null) s = finishOutputUpload(s, job, await outputDigest(job.base64));
  return s;
}
function box(s) {
  const opened = createInstance(s, {
    project: owner,
    name: "storage-box",
    managerId: "mgr-lab-docker",
    backend: "docker",
    image: "python:3.12-slim",
    ttl: 30,
    size: { cpu: 1, memory: 2, disk: 4 },
    workspaceSource: exampleWorktree([extra]),
  });
  assert.ok(opened.id, opened.error);
  return { s: opened.store, id: opened.id };
}
test("known required outputs reserve before dispatch; failed hashing, retries and reduced quotas preserve the exact old bytes", async () => {
  let s = initialStore();
  assert.deepEqual(outputBudget(s.projects.find((p) => p.id === owner)), defaultOutputStorage);
  assert.deepEqual(defaultOutputStorage, { limitBytes: 1073741824, maxFileBytes: 268435456 });
  assert.equal(
    saveOutputStorage(s, owner, { limitBytes: -1, maxFileBytes: 3 }, defaultCaptureLimits).error,
    "invalidStoragePolicy",
  );
  s = policy(s, 8, 8);
  const q = req(s, { outputs: [output(binary)] }),
    first = submit(s, q, "known");
  assert.ok(first.run, first.error);
  assert.equal(first.run.deliveries[0].estimatedBytes, 5);
  assert.equal(outputUsage(first.store, owner).reservedBytes, 5);
  const refused = submit(first.store, q, "other");
  assert.equal(refused.rejection?.reason, "storageFull");
  assert.equal(refused.store.runs.length, first.store.runs.length);
  assert.equal(submit(refused.store, q, "known").run.id, first.run.id);
  assert.equal(outputUsage(refused.store, owner).reservedBytes, 5);
  s = advance(refused.store, 5000);
  let usage = outputUsage(s, owner);
  assert.equal(usage.usedBytes, 5);
  assert.equal(usage.reservedBytes, 0);
  const job = pendingOutputUploads(s).find((j) => j.operation === first.run.id);
  assert.ok(job);
  s = finishOutputUpload(s, job, null);
  assert.equal(get(s, first.run.id).deliveries[0].reason, "hash_unavailable");
  assert.equal(outputUsage(s, owner).usedBytes, 5);
  s = await upload(retryOutputUpload(restoreStore(JSON.stringify(s)), owner, first.run.id, job.output));
  s = policy(s, 1, 1);
  usage = outputUsage(s, owner);
  assert.equal(usage.usedBytes, 5);
  assert.equal(usage.availableBytes, 0);
  assert.equal(outputUsage(s, "atlas-search").usedBytes, 0, "another project's store is independent");
  const read = await readConsoleOutput(s, owner, first.run.id, job.output);
  assert.deepEqual([...read.bytes], [0, 1, 2, 3, 255]);
  const again = stageDeclaredOutputs(s, get(s, first.run.id));
  assert.equal(outputUsage(again.store, owner).usedBytes, 5);
  assert.equal(again.run.deliveries[0].state, "ready");
  const empty = submit(
    s,
    req(s, { workspaceSource: undefined, outputs: [output("notes.md")] }),
    "empty",
    10000,
  );
  assert.ok(empty.run);
  const zero = await upload(advance(empty.store, 16000)),
    z = get(zero, empty.run.id).deliveries[0];
  assert.equal(z.size, 0);
  assert.deepEqual([...(await readConsoleOutput(zero, owner, empty.run.id, z.id)).bytes], []);
  assert.ok(submit(zero, req(zero, { outputs: [] }), "only-metadata", 17000).run);
});

test("generated sizes stay unknown until completion; required and optional failures preserve exit 0 and keep other complete files", async () => {
  let s = policy(initialStore(), 5, 100000);
  const a = submit(
    s,
    req(s, { task: "package", outputs: [output(archive), output(binary, false)] }),
    "unknown",
  );
  assert.ok(a.run, a.error);
  assert.equal(a.run.deliveries[0].estimatedBytes, null);
  assert.equal(outputUsage(a.store, owner).reservedBytes, 0);
  s = await upload(advance(a.store, 5000));
  const r = get(s, a.run.id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.exitCode, 0);
  assert.equal(outputSummary(r.deliveries), "failed");
  assert.equal(r.deliveries[0].reason, "storage_full");
  assert.ok(r.deliveries[0].size > 5);
  assert.equal(r.deliveries[0].sha256, null);
  assert.equal(r.deliveries[1].state, "ready");
  assert.equal(outputUsage(s, owner).usedBytes, 5);
  const b = submit(
    policy(initialStore(), 100000, 4),
    req(s, { task: "package", outputs: [output(archive, false)] }),
    "too-large",
  );
  const finished = get(advance(b.store, 5000), b.run.id);
  assert.equal(finished.exitCode, 0);
  assert.equal(outputSummary(finished.deliveries), "partial");
  assert.equal(finished.deliveries[0].reason, "file_too_large");
  const no = submit(
    policy(initialStore(), 100000, 4),
    req(s, { outputs: [output(binary)] }),
    "known-over-cap",
  );
  assert.equal(no.error, "storageFull");
});

test("a lowered budget honours previously reserved required bytes and obligations take precedence over optional files listed first", async () => {
  let s = policy(initialStore(), 5, 5);
  const left = submit(s, req(s, { outputs: [output(extra, false), output(binary)] }), "promised");
  assert.ok(left.run);
  s = policy(left.store, 1, 1);
  assert.equal(outputUsage(s, owner).reservedBytes, 5);
  const right = submit(s, req(s, { outputs: [output(binary)] }), "blocked");
  assert.equal(right.error, "storageFull");
  s = await upload(advance(s, 5000));
  const [soft, hard] = get(s, left.run.id).deliveries;
  assert.equal(soft.state, "failed");
  assert.equal(hard.state, "ready");
  assert.equal(outputUsage(s, owner).usedBytes, 5);
  assert.equal((await readConsoleOutput(s, owner, left.run.id, hard.id)).bytes.length, 5);
});

test("waiters reserve known bytes exactly once, release on cancellation, and transfer a reservation on FIFO dispatch", async () => {
  const b = box(policy(initialStore(), 5));
  const q = req(b.s, { instance: b.id, workspaceSource: undefined });
  const one = submit(b.s, q, "first");
  assert.ok(one.run);
  const wait = submit(one.store, { ...q, outputs: [output(binary)] }, "wait");
  assert.ok(wait.queued, wait.error);
  assert.equal(outputUsage(wait.store, owner).reservedBytes, 5);
  const no = submit(wait.store, req(b.s, { outputs: [output(binary)] }), "competing");
  assert.equal(no.error, "storageFull");
  assert.equal(outputUsage(cancelWaiting(wait.store, wait.queued.id, owner), owner).reservedBytes, 0);
  const lowered = policy(wait.store, 1, 1);
  let s = advanceWorkspaceQueue(advance(lowered, 5000), 5000);
  assert.equal(get(s, wait.queued.id).deliveries[0].reservedBytes, 5);
  assert.equal(outputUsage(s, owner).reservedBytes, 5);
  s = await upload(advance(s, 12000));
  assert.equal(get(s, wait.queued.id).deliveries[0].state, "ready");
  assert.equal(outputUsage(s, owner).usedBytes, 5);
});

test("a file that a prior workspace operation may change is checked at promotion, independent of its previous size", async () => {
  const b = box(policy(initialStore(), 3, 3)),
    instance = b.s.instances.find((i) => i.id === b.id);
  const q = req(b.s, { instance: b.id, workspaceSource: undefined }),
    note = "ok",
    before = workspaceNote(b.s, instance);
  assert.ok(Buffer.byteLength(before) > 3);
  const writer = submit(
    b.s,
    {
      ...q,
      task: "write",
      note,
      preparedWrite: { before, digest: await digestMaterial(JSON.stringify([before, note])) },
    },
    "writer",
  );
  assert.ok(writer.run, writer.error);
  const queued = submit(writer.store, { ...q, task: "verify", outputs: [output("notes.md")] }, "follow");
  assert.ok(queued.queued, queued.error);
  assert.equal(queued.queued.outputReservations[0].estimatedBytes, null);
  let s = advanceWorkspaceQueue(advance(queued.store, 5000), 5000);
  assert.equal(get(s, queued.queued.id).deliveries[0].reservedBytes, 2);
  s = await upload(advance(s, 12000));
  assert.equal(get(s, queued.queued.id).deliveries[0].size, 2);
});

test("seven-day expired output bytes make room first; lowering a live budget never evicts a retained file", async () => {
  let s = policy(initialStore(), 5);
  const q = req(s, { outputs: [output(binary)], session: "old-output" }),
    one = submit(s, q, "old");
  assert.ok(one.run);
  s = await upload(advance(one.store, 5000));
  const old = get(s, one.run.id).deliveries[0];
  assert.equal(outputUsage(s, owner).availableBytes, 0);
  s = { ...s, clock: Math.max(s.clock, old.readyAt) + sessionRetentionMs + 2 };
  s = heartbeat(s, s.resources.find((n) => n.managerId === "mgr-lab-docker").id);
  const accepted = submit(s, req(s, { session: "new-output", outputs: [output(binary)] }), "new", 10000);
  assert.ok(accepted.run, accepted.error);
  assert.equal(
    accepted.store.outputBlobs.some((b) => b.operation === one.run.id),
    false,
  );
  assert.equal(outputUsage(accepted.store, owner).reservedBytes, 5);
  assert.equal(outputUsage(accepted.store, owner).usedBytes, 0);
});

test("optional capture limits retain whole UTF-8 code points and name the omitted diff; declared files and required evidence remain complete", async () => {
  let s = policy(initialStore(), 256, 256, { stdoutBytes: 6, optionalDiffBytes: 1 });
  const q = req(s, { task: "fixture", outputs: [output(binary)] }),
    call = submit(s, q, "soft");
  assert.ok(call.run, call.error);
  s = await upload(advance(call.store, 5000));
  const r = get(s, call.run.id),
    event = r.received.find((e) => e.kind === "output");
  assert.equal(r.exitCode, 0);
  assert.equal(r.material, null);
  assert.deepEqual(r.audit.gaps, [{ source: "workspace", reason: "captureLimit" }]);
  assert.ok(r.received.some((e) => e.kind === "file"));
  assert.ok(Buffer.byteLength(event.value) <= 6 && event.previewOriginalBytes > 6);
  assert.equal(traceStatus(r), "partial");
  assert.deepEqual(
    [...(await readConsoleOutput(s, owner, r.id, r.deliveries[0].id)).bytes],
    [0, 1, 2, 3, 255],
  );
  const sample = {
    ...r,
    outbox: [{ ...event, value: "A🌲中B" }],
    captureLimits: { stdoutBytes: 4, optionalDiffBytes: 1 },
  };
  const limited = limitCapturedEvidence(sample);
  assert.equal(limited.outbox[0].value, "A");
  assert.equal(limited.outbox[0].previewOriginalBytes, 9);
  const strict = submit(s, { ...q, outputs: [], requiredEvidence: ["workspace_diff"] }, "strict", 6000);
  assert.ok(strict.run);
  const enforced = get(advance(strict.store, 13000), strict.run.id);
  assert.ok(enforced.material.bytes.length > 1);
  assert.ok(!enforced.audit.gaps.some((g) => g.reason === "captureLimit"));
});

test("command output chunks share one UTF-8 preview budget", () => {
  const s = initialStore(),
    base = s.runs.find((r) => r.outbox.some((e) => e.kind === "output"));
  const output = base.outbox.find((e) => e.kind === "output");
  const split = {
    ...base,
    captureLimits: { stdoutBytes: 7, optionalDiffBytes: 262144 },
    outbox: [
      { ...output, id: "chunk-a", value: "ab中" },
      { ...output, id: "chunk-b", seq: output.seq + 1, value: "CD🌲" },
      { ...output, id: "chunk-c", seq: output.seq + 2, value: "ef" },
    ],
  };
  const captured = limitCapturedEvidence(split),
    events = captured.outbox;
  assert.deepEqual(
    events.map((e) => e.value),
    ["ab中", "CD", ""],
  );
  assert.equal(
    events.reduce((n, e) => n + Buffer.byteLength(e.value), 0),
    7,
  );
  assert.equal(events[1].previewOriginalBytes, 6);
  assert.equal(events[2].previewOriginalBytes, 2);
  assert.ok(!events.some((e) => e.value.includes("\uFFFD")));
  const cut = limitCapturedEvidence({
    ...split,
    captureLimits: { ...split.captureLimits, stdoutBytes: 4 },
    outbox: [
      { ...output, value: "A🌲" },
      { ...output, id: "later", value: "xy" },
    ],
  });
  assert.deepEqual(
    cut.outbox.map((e) => e.value),
    ["A", ""],
  );
});
