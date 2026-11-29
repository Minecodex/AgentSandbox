import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkPlatformRequest,
  recoverByKey,
  recoveryCandidates,
  submitPlatformRequest,
} from "../src/admission.ts";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { advance, defaultRequest, inspectProviderObject, projectUsage } from "../src/model.ts";
import { advanceWorkspaceQueue, waitSubmissionIssue, cancelWaiting } from "../src/workspace-queue.ts";

const projectId = "agent-lab";
const keyFor = (s, project) => s.projects.find((p) => p.id === project).keys.find((k) => k.active).id;
function request(s, extra = {}) {
  return {
    ...defaultRequest(projectId),
    managerId: "mgr-lab-docker",
    session: "review-day",
    task: "append",
    credential: keyFor(s, projectId),
    ...extra,
  };
}

test("an authenticated rejection is a request receipt without a run, body, confirmed placement, or reservation", () => {
  const s = initialStore();
  const q = request(s, {
    requiredEvidence: ["workspace_diff"],
    scenario: "captureUnavailable",
    sessionLabels: [{ key: "title", value: "Review" }],
    labels: [{ key: "step", value: "edit" }],
    note: "private-workspace-bytes",
  });
  const before = JSON.stringify(s);
  assert.equal(waitSubmissionIssue(s, q, "missing-material", "new-workspace"), "coverage");
  assert.equal(JSON.stringify(s), before);
  const result = submitPlatformRequest(s, q, "missing-material", "new-workspace", 100);
  assert.equal(result.error, "coverage");
  assert.equal(result.run, null);
  assert.equal(result.queued, null);
  assert.equal(result.store.runs, s.runs);
  assert.equal(result.store.instances, s.instances);
  assert.equal(result.store.providerObjects, s.providerObjects);
  assert.deepEqual(projectUsage(result.store, projectId), projectUsage(s, projectId));
  const rejected = result.rejection;
  assert.equal(rejected.project, projectId);
  assert.equal(rejected.session, q.session);
  assert.equal(rejected.reason, "coverage");
  assert.match(rejected.id, /^req-/);
  assert.deepEqual(rejected.labels, q.labels);
  assert.equal(rejected.sandbox, undefined);
  for (const field of [
    "attempt",
    "exitCode",
    "started",
    "duration",
    "resource",
    "note",
    "credential",
    "request",
  ])
    assert.equal(Object.hasOwn(rejected, field), false);
  assert.doesNotMatch(JSON.stringify(rejected), /private-workspace-bytes/);
  const cached = restoreStore(JSON.stringify(result.store));
  const found = recoverByKey(cached, projectId, "missing-material", q.credential);
  assert.equal(found.run, undefined);
  assert.deepEqual(found.rejections, [rejected]);
  assert.deepEqual(
    recoveryCandidates(cached, projectId, q.session, q.credential).items.map((x) => [x.kind, x.id]),
    [["rejection", rejected.id]],
  );
});

test("recovery is read-only and project-scoped even after credential rotation or loss of the original client", () => {
  const s = initialStore(),
    q = request(s),
    key = "workflow-824/step-4",
    workspace = "workflow-824/open";
  const suspended = {
    ...s,
    projects: s.projects.map((p) => (p.id === projectId ? { ...p, enabled: false } : p)),
  };
  const denied = submitPlatformRequest(suspended, q, key, workspace, 0);
  assert.equal(denied.rejection.reason, "projectDisabled");
  const restored = { ...denied.store, projects: s.projects };
  const accepted = submitPlatformRequest(restored, q, key, workspace, 0);
  assert.ok(accepted.run);
  const reopened = restoreStore(JSON.stringify(advance(accepted.store, 5000)));
  const rotated = {
    ...reopened,
    projects: reopened.projects.map((p) =>
      p.id === projectId
        ? {
            ...p,
            keys: [
              ...p.keys.map((k) => ({ ...k, active: false })),
              { id: "rotated-local-ref", label: "new", active: true, issued: reopened.clock },
            ],
          }
        : p,
    ),
  };
  const before = JSON.stringify(rotated);
  const hit = recoverByKey(rotated, projectId, key, "rotated-local-ref");
  assert.equal(hit.run.id, accepted.run.id);
  assert.equal(hit.run.phase, "succeeded");
  assert.deepEqual(
    hit.rejections.map((r) => r.id),
    [denied.rejection.id],
  );
  assert.deepEqual(inspectProviderObject(rotated, hit.run).markers, [accepted.run.id]);
  assert.deepEqual(recoverByKey(rotated, projectId, key, q.credential), {
    error: "credential",
    rejections: [],
  });
  for (const foreign of [keyFor(s, "atlas-search"), undefined]) {
    assert.deepEqual(recoverByKey(rotated, projectId, key, foreign), {
      error: "credential",
      rejections: [],
    });
    assert.deepEqual(recoveryCandidates(rotated, projectId, q.session, foreign), {
      error: "credential",
      items: [],
    });
    const denied = submitPlatformRequest(rotated, { ...q, credential: foreign }, key, workspace, 8000);
    assert.equal(denied.store, rotated);
    assert.equal(denied.rejection, null);
    assert.equal(denied.error, "credential");
  }
  const none = recoverByKey(rotated, "atlas-search", key, keyFor(s, "atlas-search"));
  assert.equal(none.run, undefined);
  assert.equal(none.rejections.length, 0);
  assert.deepEqual(
    recoveryCandidates(rotated, "atlas-search", q.session, keyFor(s, "atlas-search")).items,
    [],
  );
  assert.equal(recoverByKey(rotated, projectId, "", "rotated-local-ref").error, "invalidKey");
  assert.equal(JSON.stringify(rotated), before);

  const again = submitPlatformRequest(
    rotated,
    { ...q, credential: "rotated-local-ref" },
    key,
    workspace,
    8000,
  );
  assert.equal(again.run.id, accepted.run.id);
  const another = submitPlatformRequest(
    again.store,
    { ...q, credential: "rotated-local-ref" },
    "workflow-824/step-5",
    workspace,
    8000,
  );
  assert.ok(another.run);
  assert.notEqual(another.run.id, accepted.run.id);
  const candidates = recoveryCandidates(another.store, projectId, q.session, "rotated-local-ref").items;
  assert.deepEqual(candidates.map((c) => c.kind).sort(), ["operation", "operation", "rejection"]);
});

test("the same step key recovers a waiting, cancelled, or promoted operation without duplicating timeline candidates", () => {
  const s = initialStore(),
    q = request(s, { task: "inspect", scenario: "longRunning" }),
    k = "later-step";
  const started = submitPlatformRequest(s, q, "first", "held-workspace", 0);
  assert.ok(started.run);
  const follow = request(s, { instance: started.run.sandbox, task: "inspect", waitTimeoutMs: 120000 });
  const queued = submitPlatformRequest(started.store, follow, k, undefined, 100);
  assert.ok(queued.queued);
  assert.equal(queued.run, null);
  const saved = restoreStore(JSON.stringify(queued.store));
  assert.equal(recoverByKey(saved, projectId, k, q.credential).queued.id, queued.queued.id);
  assert.equal(
    recoveryCandidates(saved, projectId, q.session, q.credential).items.filter(
      (x) => x.id === queued.queued.id,
    ).length,
    1,
  );
  const cancelled = cancelWaiting(saved, queued.queued.id);
  assert.equal(recoverByKey(cancelled, projectId, k, q.credential).queued.state, "cancelled");
  const promoted = advanceWorkspaceQueue(advance(saved, 61000), 61000);
  const recovered = recoverByKey(promoted, projectId, k, q.credential);
  assert.equal(recovered.run?.id, queued.queued.id);
  assert.equal(recovered.queued, undefined);
  assert.deepEqual(
    recoveryCandidates(promoted, projectId, q.session, q.credential)
      .items.filter((i) => i.id === queued.queued.id)
      .map((i) => i.kind),
    ["operation"],
  );
  assert.equal(submitPlatformRequest(promoted, follow, k, undefined, 62000).run?.id, queued.queued.id);
  const retry = submitPlatformRequest(cancelled, follow, k, undefined, 200);
  assert.equal(retry.run, null);
  assert.equal(retry.queued.id, queued.queued.id);
  assert.equal(retry.queued.state, "cancelled");
});

test("the example session contains overlapping operations in distinct workspaces and an authenticated refusal", () => {
  const s = initialStore(),
    id = "sess-7cf2a0";
  const ops = s.runs.filter((r) => r.request.project === "atlas-search" && r.request.session === id);
  assert.equal(ops.length, 2);
  assert.notEqual(ops[0].sandbox, ops[1].sandbox);
  assert.ok(Math.max(...ops.map((r) => r.started)) < Math.min(...ops.map((r) => r.ended)));
  assert.equal(
    s.rejections.filter(
      (r) => r.project === "atlas-search" && r.session === id && r.reason === "coverage",
    ).length,
    1,
  );
});

test("an explicit server check labels its refusal and can never dispatch after admission conditions change", () => {
  const s = initialStore(),
    q = request(s, { requiredEvidence: ["workspace_diff"], scenario: "captureUnavailable" });
  const refuse = checkPlatformRequest(s, q, "preflight", "future-box");
  assert.equal(refuse.rejection.intent, "check");
  assert.equal(refuse.error, "coverage");
  assert.equal(refuse.store.providerObjects, s.providerObjects);
  const allowed = checkPlatformRequest(
    refuse.store,
    { ...q, scenario: "normal" },
    "preflight",
    "future-box",
  );
  assert.equal(allowed.store, refuse.store);
  assert.equal(allowed.run, null);
  assert.equal(allowed.queued, null);
  assert.equal(allowed.error, null);
  assert.equal(allowed.rejection, null);
  const unauth = checkPlatformRequest(allowed.store, { ...q, credential: "wrong-project" }, "preflight");
  assert.equal(unauth.error, "credential");
  assert.equal(unauth.store, allowed.store);
  assert.equal(recoveryCandidates(allowed.store, projectId, q.session, q.credential).items.length, 1);
});
