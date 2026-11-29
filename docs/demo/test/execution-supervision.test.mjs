import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceDemoClock, advanceToSshCheck, createInstance, tick } from "../src/control.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { disableManager, probeManager } from "../src/infrastructure.ts";
import {
  allocated,
  confirmExit,
  confirmGuestReady,
  defaultRequest,
  holdsLease,
  inspectProviderObject,
  placementIssue,
  reconcileCancellation,
  requestCancellation,
  submissionIssue,
  submit,
  traceStatus,
} from "../src/model.ts";
import { captureSshExit, originalSshChannel, storeObject } from "../src/provider-ledger.ts";
import { scheduleSshReceipt, sshBackoffMs, sshProbeTimeoutMs } from "../src/execution-supervision.ts";
import { submitWithWait } from "../src/workspace-queue.ts";

const W = 1_000_000;
const project = "agent-lab",
  docker = "mgr-lab-docker",
  ssh = "mgr-lab-ssh";
const zero = { cpu: 0, memory: 0, disk: 0 };
const read = (s, id) => s.runs.find((r) => r.id === id);
const object = (s, id) => inspectProviderObject(s, read(s, id));
const restore = (s) => restoreStore(JSON.stringify(s));
function fresh() {
  return {
    ...initialStore(),
    lastTickWall: W,
    runs: [],
    instances: [],
    sessions: [],
    snapshots: [],
    providerObjects: [],
    queue: [],
    rejections: [],
  };
}
function request(patch = {}) {
  return {
    ...defaultRequest(project),
    managerId: docker,
    task: "inspect",
    scenario: "longRunning",
    ttl: 10,
    needsDiff: false,
    ...patch,
  };
}
function sshRequest(patch = {}) {
  return request({
    backend: "ssh",
    managerId: ssh,
    scenario: "disconnect",
    connection: {
      host: "build.example.invalid",
      credentialRef: "vault/team/id",
      trustRef: "trust/team/hosts",
    },
    ...patch,
  });
}
function start(s, q, key = "supervised", wall = W) {
  const res = submit(s, q, key, wall);
  assert.ok(res.run, res.error ?? "accepted");
  return { s: res.store, r: res.run };
}
function untilTerminal(s, id, wall) {
  for (let n = 0; n < 12 && read(s, id).phase === "unknown"; n++) s = advanceToSshCheck(s, id, wall);
  assert.notEqual(read(s, id).phase, "unknown");
  return s;
}

test("runtime limits validate independently of queue waits, requested evidence, and environment leases", () => {
  const s = fresh(),
    q = request();
  for (const n of [null, 0, 999, 1000.1, 86400001, Infinity])
    assert.equal(submissionIssue(s, { ...q, runTimeoutMs: n }, "x"), "invalidRunTimeout");
  for (const n of [undefined, 1000, 86400000])
    assert.equal(submissionIssue(s, { ...q, runTimeoutMs: n }, "x"), null);
  assert.equal(
    submissionIssue(s, { ...sshRequest(), runTimeoutMs: 1000 }, "x"),
    "runTimeoutUnsupported",
  );
  assert.equal(
    submissionIssue(s, { ...q, task: "write", scenario: "normal", runTimeoutMs: 5000 }, "x"),
    "runTimeoutUnsupported",
  );
  const a = start(s, { ...q, runTimeoutMs: 2000 });
  assert.equal(submit(a.s, { ...q, runTimeoutMs: 3000 }, a.r.key, W).error, "idempotencyConflict");
  assert.equal(submit(a.s, { ...q, runTimeoutMs: 2000 }, a.r.key, W).run.id, a.r.id);
  const timed = sshRequest({
    project: "atlas-search",
    managerId: "mgr-core-ssh",
    scenario: "normal",
    connection: {
      host: "runner-02.example.invalid",
      credentialRef: "vault/test",
      trustRef: "trust/test",
    },
    runTimeoutMs: 4000,
  });
  const resident = start(s, timed);
  assert.equal(resident.r.resource.collector, "runner");
  assert.ok(resident.r.receipt.commandId);
});

test("the clock deadline sends a cancel to the registered command and waits for its own terminal receipt", () => {
  const q = request({ runTimeoutMs: 1000 }),
    a = start(fresh(), q),
    id = a.r.id,
    node = a.r.resource.id;
  const run = a.r.supervision,
    cmd = a.r.receipt.commandId;
  assert.equal(run.runDeadlineAt, run.commandStartedAt + 1000);
  let s = tick(a.s, W + 999, true);
  assert.equal(read(s, id).receipt.cancel, "none");
  s = tick(s, W + 1050, true);
  let r = read(s, id);
  assert.equal(r.phase, "running");
  assert.equal(r.receipt.cancel, "requested");
  assert.equal(r.ended, null);
  assert.ok(holdsLease(r));
  assert.deepEqual(allocated(s, node), q.size);
  assert.equal(r.supervision.cancelCause, "run_timeout");
  assert.equal(r.supervision.deadlineReachedAt, run.runDeadlineAt);
  assert.ok(r.supervision.cancelRequestedAt >= run.runDeadlineAt);
  assert.equal(r.supervision.cancelConfirmedAt, null);
  assert.deepEqual(
    object(s, id).commands.map((c) => [c.id, c.state]),
    [[cmd, "cancelled"]],
  );
  s = tick(restore(s), W + 1300, true);
  r = read(s, id);
  assert.equal(r.phase, "cancelled");
  assert.equal(r.supervision.terminalSource, "executor");
  assert.equal(r.supervision.remoteExitConfirmed, true);
  assert.ok(r.supervision.cancelConfirmedAt >= r.supervision.cancelRequestedAt);
  const at = object(s, id).releasedAt;
  assert.equal(object(s, id).state, "deleted");
  assert.deepEqual(allocated(s, node), zero);
  const repeated = tick(s, W + 35_000);
  assert.equal(object(repeated, id).releasedAt, at);
  assert.equal(object(repeated, id).commands.length, 1);
});

test("a queue or guest handshake does not consume a command's runtime allowance", () => {
  let s = fresh();
  const head = submitWithWait(s, request(), "head", "workspace", W);
  const q = { ...request({ scenario: "normal", runTimeoutMs: 1700 }), instance: head.run.sandbox };
  const pending = submitWithWait(head.store, q, "wait", undefined, W);
  assert.equal(pending.queued.state, "waiting");
  s = tick(pending.store, W + 5000);
  assert.equal(read(s, pending.queued.id), undefined);
  s = reconcileCancellation(requestCancellation(s, head.run.id), head.run.id);
  s = tick(s, W + 5100, true);
  let r = read(s, pending.queued.id);
  assert.equal(r.phase, "running");
  assert.ok(r.supervision.commandStartedAt > pending.queued.created + 1700);
  assert.equal(r.supervision.runDeadlineAt, r.supervision.commandStartedAt + 1700);
  const guest = request({
    project: "atlas-search",
    managerId: "mgr-core-windows",
    backend: "windows",
    image: "dockurr/windows:latest",
    size: { cpu: 2, memory: 4, disk: 64 },
    scenario: "guestBoot",
    runTimeoutMs: 1000,
  });
  const b = start(fresh(), guest, "guest");
  s = tick(b.s, W + 15000);
  assert.equal(read(s, b.r.id).phase, "provisioning");
  assert.equal(read(s, b.r.id).supervision?.runDeadlineAt ?? null, null);
  s = confirmGuestReady(s, b.r.id, W + 15000);
  r = read(s, b.r.id);
  assert.equal(r.supervision.runDeadlineAt, r.started + 1000);
  assert.equal(read(tick(s, W + 15500, true), r.id).receipt.cancel, "none");
  assert.equal(read(tick(s, W + 16100, true), r.id).receipt.cancel, "requested");
});

test("deadline while the provider is unreachable preserves uncertainty and the original eventual outcome", () => {
  const a = start(fresh(), request({ runTimeoutMs: 2000 })),
    id = a.r.id,
    n = a.r.resource.id;
  let s = tick(disableManager(a.s, docker).store, W + 3000);
  assert.equal(read(s, id).phase, "unknown");
  assert.equal(read(s, id).supervision.cancelRequestedAt, null);
  assert.equal(object(s, id).commands[0].state, "running");
  assert.ok(holdsLease(read(s, id)));
  s = tick(s, W + 60500);
  const actual = object(s, id).commands[0];
  assert.equal(actual.state, "succeeded");
  assert.equal(read(s, id).phase, "unknown");
  assert.deepEqual(allocated(s, n), a.r.request.size);
  s = tick(probeManager(s, docker).store, W + 62000);
  const r = read(s, id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.ended, actual.endedAt);
  assert.equal(r.supervision.cancelRequestedAt, null);
  assert.equal(r.supervision.remoteExitCode, 0);
});

test("an awake worker claims only the original command; a completed process is never retroactively cancelled after sleep", () => {
  const a = start(fresh(), request({ runTimeoutMs: 1000 })),
    id = a.r.id,
    o = object(a.s, id);
  const mismatched = { ...o, commands: o.commands.map((c) => ({ ...c, id: "cmd/unrelated" })) };
  let s = tick(storeObject(a.s, mismatched), W + 2000);
  assert.equal(read(s, id).phase, "unknown");
  assert.equal(read(s, id).supervision.cancelRequestedAt, null);
  assert.equal(object(s, id).commands[0].state, "running");
  s = tick(storeObject(s, o), W + 2100, true);
  assert.equal(read(s, id).receipt.commandId, o.commands[0].id);
  assert.equal(read(s, id).receipt.cancel, "requested");
  const resumed = tick(restore(a.s), W + 62000);
  const r = read(resumed, id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.supervision.cancelRequestedAt, null);
  assert.equal(r.supervision.deadlineReachedAt, r.supervision.runDeadlineAt);
});

test("operator cancellation and a shorter job lease keep their original stop cause", () => {
  const a = start(fresh(), request({ runTimeoutMs: 90_000, ttl: 1 }));
  const ttl = advanceDemoClock(a.s, 1, W + 20);
  assert.equal(read(ttl, a.r.id).phase, "cancelled");
  assert.equal(read(ttl, a.r.id).supervision.cancelCause, "workspace_ttl");
  const manual = requestCancellation(a.s, a.r.id);
  const confirmed = reconcileCancellation(manual, a.r.id);
  const later = tick(confirmed, W + 95_000);
  assert.equal(read(later, a.r.id).supervision.cancelCause, "operator");
  assert.equal(object(later, a.r.id).commands.length, 1);
});

test("five distinct SSH receipt lookups time out, release only the platform handle and never report a remote exit", () => {
  const a = start(fresh(), sshRequest()),
    id = a.r.id;
  let s = tick(a.s, W + 1700, true);
  let r = read(s, id);
  assert.equal(r.phase, "unknown");
  assert.equal(r.receipt.commandId, null);
  assert.equal(object(s, id).commands.length, 0);
  assert.equal(object(s, id).sshChannels.length, 1);
  assert.equal(confirmExit(s, id, "succeeded"), s);
  assert.equal(requestCancellation(s, id), s);
  let last = r.supervision.ssh.lostAt;
  for (let n = 1; n <= 5; n++) {
    assert.equal(read(s, id).supervision.ssh.nextAt, last + sshBackoffMs[n - 1]);
    s = advanceToSshCheck(restore(s), id, W + 1700);
    r = read(s, id);
    const current = r.supervision.ssh.attempts.at(-1);
    assert.equal(current.number, n);
    assert.equal(current.startedAt, last + sshBackoffMs[n - 1]);
    assert.equal(current.outcome, "checking");
    assert.equal(current.finishedAt, null);
    assert.equal(current.deadline, current.startedAt + sshProbeTimeoutMs);
    assert.ok(holdsLease(r));
    assert.equal(object(s, id).state, "ready");
    const again = tick(s, W + 1700, true);
    assert.deepEqual(read(again, id).supervision.ssh, r.supervision.ssh);
    s = advanceToSshCheck(again, id, W + 1700);
    r = read(s, id);
    const finished = r.supervision.ssh.attempts.at(-1);
    assert.equal(finished.outcome, "timedOut");
    assert.equal(finished.finishedAt, finished.deadline);
    last = finished.finishedAt;
    if (n < 5) assert.equal(r.phase, "unknown");
  }
  assert.deepEqual(
    [
      r.phase,
      r.exitCode,
      r.ended,
      r.manual,
      r.supervision.terminalSource,
      r.supervision.reason,
      r.supervision.remoteExitCode,
      r.supervision.remoteExitConfirmed,
    ],
    ["failed", 1, null, false, "policy", "ssh_retries_exhausted", null, false],
  );
  assert.equal(r.supervision.ssh.nextAt, null);
  assert.equal(r.supervision.ssh.attempts.length, 5);
  assert.equal(holdsLease(r), false);
  assert.equal(r.receipt.release, "detached");
  assert.equal(object(s, id).state, "detached");
  assert.equal(object(s, id).markers.length, 0);
  assert.ok(!r.outbox.some((e) => ["exit", "network", "file", "output"].includes(e.kind)));
  assert.equal(traceStatus(r), "partial");
  const later = tick(restore(s), W + 100_000);
  assert.equal(object(later, id).releasedAt, object(s, id).releasedAt);
  assert.equal(read(later, id).supervision.ssh.attempts.length, 5);
});

test("a long tab suspension cannot invent past starts or consume five checks from elapsed time", () => {
  const a = start(fresh(), sshRequest()),
    id = a.r.id;
  let s = tick(a.s, W + 1700);
  s = tick(restore(s), W + 10 * 60_000);
  let sr = read(s, id).supervision.ssh;
  assert.equal(sr.attempts.length, 1);
  assert.equal(sr.attempts[0].startedAt, s.clock);
  assert.equal(sr.attempts[0].outcome, "checking");
  s = tick(restore(s), W + 2 * 60 * 60_000);
  sr = read(s, id).supervision.ssh;
  assert.equal(sr.attempts.length, 1);
  assert.equal(sr.attempts[0].outcome, "timedOut");
  assert.equal(sr.attempts[0].finishedAt, s.clock);
  assert.equal(sr.nextAt, s.clock + sshBackoffMs[1]);
  assert.equal(read(s, id).phase, "unknown");
  assert.ok(holdsLease(read(s, id)));
  assert.equal(read(tick(s, W + 2 * 60 * 60_000), id).supervision.ssh.attempts.length, 1);
});

test("only a recorded exit-status from the original channel can satisfy a retry, including an authentic nonzero exit", () => {
  const a = start(fresh(), sshRequest()),
    id = a.r.id,
    o = object(a.s, id);
  // Feed a genuine simulated connector receipt before dropping the link. The UI's delivery switch cannot select its code.
  let s = storeObject(a.s, captureSshExit(o, a.r, 17, a.r.started + 1500));
  s = tick(s, W + 1700, true);
  s = scheduleSshReceipt(s, id, 3);
  s = untilTerminal(s, id, W + 1700);
  const r = read(s, id);
  assert.deepEqual(
    r.supervision.ssh.attempts.map((p) => p.outcome),
    ["timedOut", "timedOut", "found"],
  );
  assert.deepEqual(
    [
      r.phase,
      r.exitCode,
      r.supervision.terminalSource,
      r.supervision.remoteExitCode,
      r.supervision.remoteExitConfirmed,
      r.ended,
    ],
    ["failed", 17, "ssh_receipt", 17, true, null],
  );
  assert.equal(r.received.find((e) => e.kind === "exit").value, "17");
  assert.ok(!r.received.some((e) => e.kind === "output"));
  assert.equal(object(s, id).commands.length, 0);
  assert.equal(submit(s, a.r.request, a.r.key, W + 2000).run.id, id);
});
test("wrong attempt, source revision endpoint or missing actual receipt can never be used as evidence", () => {
  const a = start(fresh(), sshRequest()),
    id = a.r.id;
  const base = scheduleSshReceipt(tick(a.s, W + 1700, true), id, 1);
  const o = object(base, id),
    c = originalSshChannel(o, read(base, id));
  const substitutions = [
    { ...o, sshChannels: [{ ...c, receipt: undefined }] },
    { ...o, sshChannels: [{ ...c, receipt: { ...c.receipt, attemptId: "another-attempt" } }] },
    { ...o, sshChannels: [{ ...c, receipt: { ...c.receipt, channelId: "another-channel" } }] },
    { ...o, sshChannels: [{ ...c, receipt: { ...c.receipt, receivedAt: Infinity } }] },
    { ...o, sourceKey: "replacement-provider" },
    { ...o, sshConnectionKey: "replacement-ssh-identity" },
    { ...o, externalId: "ssh://another-machine" },
  ];
  for (const foreign of substitutions) {
    let s = untilTerminal(storeObject(base, foreign), id, W + 1700),
      r = read(s, id);
    assert.equal(r.supervision.terminalSource, "policy");
    assert.equal(r.supervision.ssh.attempts.filter((p) => p.outcome === "found").length, 0);
    assert.equal(r.supervision.remoteExitCode, null);
    if (foreign.externalId !== o.externalId || foreign.sourceKey !== o.sourceKey || foreign.sshConnectionKey !== o.sshConnectionKey)
      assert.equal(object(s, id).state, "ready");
  }
});

test("late original evidence is appended once without reopening the operation, authorizing a replacement, or releasing twice", () => {
  const q = sshRequest(),
    original = submitWithWait(fresh(), q, "first", "handle", W);
  const id = original.run.id,
    box = original.run.sandbox;
  const q2 = {
    ...q,
    instance: box,
    target: original.run.resource.id,
    scenario: "normal",
    task: "inspect",
    waitTimeoutMs: 120000,
  };
  const queued = submitWithWait(original.store, q2, "next", undefined, W);
  assert.ok(queued.queued);
  let s = tick(queued.store, W + 1700, true);
  assert.equal(s.queue[0].state, "blocked");
  s = untilTerminal(s, id, W + 1700);
  const before = read(s, id),
    closed = object(s, id).releasedAt;
  assert.equal(s.instances.find((i) => i.id === box).phase, "terminated");
  assert.equal(placementIssue(s, q2), "instanceUnavailable");
  assert.equal(submitWithWait(s, q2, "next", undefined, W).queued.state, "blocked");
  assert.equal(submitWithWait(s, { ...q, scenario: "normal" }, "new-call", "handle", W).run, null);
  s = tick(scheduleSshReceipt(restore(s), id, "late"), W + 1800, true);
  const late = read(s, id);
  assert.deepEqual(
    [late.phase, late.exitCode, late.ended, late.confirmedAt],
    ["failed", 1, null, before.confirmedAt],
  );
  assert.equal(late.supervision.ssh.lateReceipt.exitCode, 0);
  assert.equal(late.supervision.remoteExitCode, null);
  assert.equal(late.supervision.ssh.lateReceipt.channelId, before.supervision.ssh.channelId);
  assert.deepEqual(late.received, before.received);
  const repeated = tick(restore(s), W + 2500, true);
  assert.deepEqual(read(repeated, id).supervision.ssh.lateReceipt, late.supervision.ssh.lateReceipt);
  assert.equal(object(repeated, id).releasedAt, closed);
  assert.equal(object(repeated, id).sshChannels.length, 1);
  assert.equal(object(repeated, id).commands.length, 0);
});

test("an intact SSH channel delivers observed fixture output and its exit-status without inventing a remote time",()=>{
  const a=start(fresh(),sshRequest({scenario:"normal"})),s=tick(a.s,W+4000),r=read(s,a.r.id);
  const frame=originalSshChannel(object(s,r.id),r).receipt;
  assert.equal(r.phase,"succeeded");assert.equal(r.supervision.terminalSource,"ssh_receipt");
  assert.equal(r.ended,null);assert.equal(r.supervision.remoteExitCode,0);
  assert.ok(frame.output.includes("fixtures/manifest.json"));
  assert.equal(r.received.find(e=>e.kind==="output").value,frame.output);
});
test("a real original exit frame first delivered after local detach supplements only the archived policy decision",()=>{
  const a=start(fresh(),sshRequest()),id=a.r.id;
  let s=tick(a.s,W+1700,true),o=object(s,id);
  s=storeObject(s,{...o,sshChannels:o.sshChannels.map(c=>({...c,receipt:undefined}))});
  s=untilTerminal(s,id,W+1700);const policy=read(s,id);
  assert.equal(policy.supervision.reason,"ssh_retries_exhausted");
  o=object(s,id);assert.equal(o.state,"detached");
  const actual=captureSshExit(o,policy,32,s.clock+1);
  s=tick(storeObject(s,actual),W+1900,true);
  const late=read(s,id);
  assert.equal(late.supervision.ssh.lateReceipt.exitCode,32);
  assert.equal(late.exitCode,1);
  assert.equal(late.supervision.remoteExitCode,null);
  assert.equal(late.confirmedAt,policy.confirmedAt);
  assert.deepEqual(late.received,policy.received);
  assert.equal(object(s,id).releasedAt,o.releasedAt);
});
test("runtime cancellation sent before a manager outage holds its slot until the original receipt is verified",()=>{
  const a=start(fresh(),request({runTimeoutMs:1000})),id=a.r.id;
  let s=tick(a.s,W+1100,true);
  const issued=read(s,id).supervision.cancelRequestedAt;
  s=tick(disableManager(s,docker).store,W+2600,true);
  assert.equal(read(s,id).supervision.cancelConfirmedAt,null);
  assert.ok(holdsLease(read(s,id)));
  const restored=restore(s),o=object(restored,id);
  const wrong=storeObject(restored,{...o,commands:o.commands.map(c=>({...c,id:"different-id"}))});
  s=tick(probeManager(wrong,docker).store,W+3100,true);
  assert.ok(holdsLease(read(s,id)));
  s=tick(storeObject(s,o),W+3400,true);
  assert.equal(read(s,id).supervision.cancelRequestedAt,issued);
  assert.ok(read(s,id).supervision.cancelConfirmedAt>issued);
  assert.equal(read(s,id).phase,"cancelled");
  assert.equal(object(s,id).commands.length,1);
});

