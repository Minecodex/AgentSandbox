import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore } from "../src/fixtures.ts";
import { advance, defaultRequest } from "../src/model.ts";
import { recoverByKey, recoveryCandidates, submitPlatformRequest } from "../src/admission.ts";
import { observations } from "../src/request-history.ts";
import { exampleWorktree } from "../src/workspace-source.ts";
import {
  pendingOutputUploads,
  finishOutputUpload,
  outputDigest,
  readProjectOutput,
  retryOutputUpload,
} from "../src/operation-outputs.ts";
import { pruneSessionHistory, retentionWindow, sessionRetentionMs } from "../src/session-retention.ts";

const project = "agent-lab",
  session = "all-content-ttl",
  key = "workflow/first-package";
async function completed() {
  let s = initialStore();
  const credential = s.projects.find((p) => p.id === project).keys.find((k) => k.active).id;
  const request = {
    ...defaultRequest(project),
    managerId: "mgr-lab-docker",
    credential,
    session,
    task: "package",
    workspaceSource: exampleWorktree(),
    outputs: [{ path: "dist/app.zip", required: true }],
  };
  const launched = submitPlatformRequest(s, request, key, undefined, 0);
  assert.ok(launched.run);
  s = advance(launched.store, 5000);
  for (const job of pendingOutputUploads(s))
    s = finishOutputUpload(s, job, await outputDigest(job.base64));
  return { s, credential, request, id: launched.run.id };
}

test("direct reads cannot disclose an expired chain while a cleanup pass has not run", async () => {
  const { s, credential, id } = await completed(),
    window = retentionWindow(s, project, session);
  assert.equal(window.active, false);
  assert.equal(window.expiresAt - window.lastActivityAt, sessionRetentionMs);
  const r = s.runs.find((r) => r.id === id),
    output = r.deliveries[0];
  const before = { ...s, clock: window.expiresAt - 1 };
  const bytes = await readProjectOutput(before, project, id, output.id, credential);
  assert.ok(bytes.bytes.length);
  const original = JSON.stringify(before);
  assert.equal(recoverByKey(before, project, key, credential).run.id, id);
  assert.equal(recoveryCandidates(before, project, session, credential).items.length, 1);
  assert.deepEqual(retentionWindow(before, project, session), window);
  assert.equal(JSON.stringify(before), original);

  const expired = { ...s, clock: window.expiresAt };
  assert.equal(
    (await readProjectOutput(expired, project, id, output.id, credential)).error,
    "not_found",
  );
  assert.equal(recoverByKey(expired, project, key, credential).run, undefined);
  assert.deepEqual(recoveryCandidates(expired, project, session, credential).items, []);
  assert.ok(!observations(expired).some((e) => e.id === id));
  const collected = pruneSessionHistory(expired);
  assert.ok(!collected.runs.some((r) => r.id === id));
  assert.ok(!collected.outputBlobs.some((b) => b.operation === id));
  assert.ok(!collected.sessions.some((v) => v.project === project && v.id === session));
  assert.equal(
    (await readProjectOutput(collected, project, id, output.id, credential)).error,
    "not_found",
  );
  assert.ok(collected.projects.find((p) => p.id === project).keys.some((k) => k.id === credential));
});

test("a delayed upload or retry cannot resurrect bytes whose whole session is past seven days", async () => {
  const base = initialStore(),
    credential = base.projects.find((p) => p.id === project).keys[0].id;
  const q = {
    ...defaultRequest(project),
    managerId: "mgr-lab-docker",
    credential,
    session,
    task: "package",
    outputs: [{ path: "dist/app.zip", required: true }],
    scenario: "auditOffline",
  };
  const accepted = submitPlatformRequest(base, q, key, undefined, 0);
  const finished = advance(accepted.store, 5000),
    job = pendingOutputUploads(finished).find((j) => j.operation === accepted.run.id);
  assert.ok(job);
  const window = retentionWindow(finished, project, session);
  assert.equal(window.active, false);
  const expired = { ...finished, clock: window.expiresAt + 1 };
  assert.ok(!pendingOutputUploads(expired).some((j) => j.operation === job.operation));
  assert.equal(finishOutputUpload(expired, job, await outputDigest(job.base64)), expired);
  assert.equal(retryOutputUpload(expired, project, job.operation, job.output), expired);
  const after = pruneSessionHistory(expired);
  assert.ok(!after.runs.some((r) => r.id === job.operation));
  assert.equal(finishOutputUpload(after, job, await outputDigest(job.base64)), after);
});
