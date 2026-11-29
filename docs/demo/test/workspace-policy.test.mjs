import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import {
  advance,
  allocated,
  defaultRequest,
  digestMaterial,
  environmentReserved,
  holdsLease,
  inspectProviderObject,
  placementIssue,
  projectUsage,
  recoverPlacement,
  submit,
  traceStatus,
  workspaceNote,
} from "../src/model.ts";
import { changeInstance, submitWorkspace, workspaceSubmissionIssue } from "../src/control.ts";
import { saveExecutionConfig } from "../src/infrastructure.ts";

const request = () => ({
  ...defaultRequest("agent-lab"),
  managerId: "mgr-lab-docker",
  session: "edit-and-test",
  task: "inspect",
});
const reread = (s, id) => s.runs.find((r) => r.id === id);

test("the default SDK flow opens one workspace, reads, edits and checks its file with separate operation identities", async () => {
  let s = initialStore();
  const q = request(),
    handle = "open-workspace-1",
    baseline = s.instances.length;
  assert.equal(q.scenario, "normal");
  assert.equal(q.needsDiff, false);
  assert.equal(workspaceSubmissionIssue(s, q, "read-1", handle), null);
  const open = submitWorkspace(s, q, "read-1", handle, 0);
  assert.ok(open.run);
  const id = open.run.sandbox,
    box = open.store.instances.find((i) => i.id === id);
  assert.equal(open.store.instances.length, baseline + 1);
  assert.equal(open.run.request.instance, id);
  assert.deepEqual(allocated(open.store, box.resourceId), box.size);
  s = advance(open.store, 4000);
  assert.match(reread(s, open.run.id).received.find((e) => e.kind === "output").value, /revision=41/);
  const note = "修复解析器\n";
  const write = {
    ...q,
    task: "write",
    note,
    preparedWrite: { before: "", digest: await digestMaterial(JSON.stringify(["", note])) },
  };
  const edit = submitWorkspace(s, write, "edit-1", handle, 5000);
  assert.ok(edit.run);
  s = advance(edit.store, 9000);
  assert.equal(workspaceNote(s, box), note);
  const verified = submitWorkspace(s, { ...q, task: "verify" }, "test-1", handle, 10000);
  s = advance(verified.store, 14000);
  const finished = reread(s, verified.run.id);
  assert.match(finished.received.find((e) => e.kind === "output").value, /PASS notes.md/);
  assert.equal(finished.workspaceCheck.bytes, new TextEncoder().encode(note).length);
  assert.deepEqual(new Set([open.run.sandbox, edit.run.sandbox, verified.run.sandbox]), new Set([id]));
  assert.equal(new Set([open.run.id, edit.run.id, verified.run.id]).size, 3);
  assert.equal(inspectProviderObject(s, finished).commands.length, 3);
  assert.equal(finished.receipt.release, "retained");
  assert.deepEqual(projectUsage(s, q.project), q.size);
  assert.equal(submitWorkspace(s, write, "edit-1", handle, 20000).run.id, edit.run.id);
  assert.equal(
    submitWorkspace(s, { ...write, note: "changed" }, "edit-1", handle, 20000).error,
    "idempotencyConflict",
  );
  assert.equal(submitWorkspace(s, q, "read-1", "another-handle", 25000).error, "idempotencyConflict");
  const second = submitWorkspace(s, q, "read-2", "another-handle", 25000);
  assert.ok(second.run);
  assert.notEqual(second.run.sandbox, id, "one session may open multiple workspaces");
  s = changeInstance(s, q.project, id, "terminate").store;
  assert.equal(submitWorkspace(s, q, "new-call", handle, 30000).error, "instanceUnavailable");
  assert.equal(submitWorkspace(s, q, "read-1", handle, 30000).run.id, open.run.id);
});

test("one-shot opt-in frees its own environment, while separate projects can use the same open and call keys independently", () => {
  let s = initialStore();
  const a = submitWorkspace(s, request(), "shared-key", "open", 0);
  s = advance(a.store, 5000);
  const other = { ...request(), project: "atlas-search", managerId: "mgr-core-docker" };
  const b = submitWorkspace(s, other, "shared-key", "open", 5500);
  assert.ok(b.run);
  assert.notEqual(a.run.sandbox, b.run.sandbox);
  const temp = submit(s, { ...request(), task: "verify" }, "temp", 6000);
  assert.equal(temp.run.request.instance, undefined);
  const ended = reread(advance(temp.store, 10000), temp.run.id);
  assert.equal(ended.phase, "failed");
  assert.equal(ended.receipt.release, "released");
});

test("an ordinary project retains execution truth when optional sources are unavailable; missing coverage survives replay and refresh", () => {
  const s = initialStore(),
    q = { ...request(), scenario: "captureUnavailable", task: "fixture", needsDiff: false };
  const result = submit(s, q, "soft", 0);
  assert.ok(result.run);
  const archived = restoreStore(JSON.stringify(advance(result.store, 4500))),
    run = reread(archived, result.run.id);
  assert.equal(run.phase, "succeeded");
  assert.equal(run.exitCode, 0);
  assert.deepEqual(run.audit.required, []);
  assert.deepEqual(run.audit.gaps, [
    { source: "workspace", reason: "unavailable" },
    { source: "egress", reason: "unavailable" },
  ]);
  assert.equal(traceStatus(run), "partial");
  assert.deepEqual(Object.keys(run.sourceTails), ["manager", "executor"]);
  assert.ok(!run.received.some((e) => e.kind === "file" || e.kind === "network"));
  assert.equal(run.material, null);
  assert.equal(run.receipt.release, "released");
  assert.ok(!environmentReserved(run) && !holdsLease(run));
  assert.equal(submit(archived, q, "soft", 5000).run.id, run.id);
});

test("project and invocation evidence floors are combined; a failed preflight never creates an object or reserves capacity", () => {
  const s = initialStore(),
    q = { ...request(), task: "append", scenario: "captureUnavailable" };
  assert.equal(
    submitWorkspace(s, { ...q, requiredEvidence: ["workspace_diff"] }, "op", "open", 0).error,
    "coverage",
  );
  assert.equal(
    submitWorkspace(s, { ...q, requiredEvidence: ["egress_destination"] }, "op", "open", 0).store,
    s,
  );
  const p = s.projects.find((p) => p.id === q.project);
  const strict = saveExecutionConfig(s, p.id, p.managerIds, p.defaults, [
    "egress_destination",
    "egress_destination",
  ]).store;
  assert.deepEqual(strict.projects.find((x) => x.id === p.id).requiredEvidence, ["egress_destination"]);
  assert.equal(placementIssue(strict, { ...q, requiredEvidence: [] }), "egressCoverage");
  const denied = submitWorkspace(strict, q, "reject", "ws", 0);
  assert.equal(denied.error, "egressCoverage");
  assert.equal(denied.store, strict);
  const ok = submit(
    strict,
    { ...q, scenario: "normal", requiredEvidence: ["workspace_diff"] },
    "ok",
    100,
  );
  assert.deepEqual(ok.run.audit.required, ["workspace_diff", "egress_destination"]);
  assert.equal(
    submit(
      ok.store,
      { ...q, scenario: "normal", requiredEvidence: ["workspace_diff", "egress_destination"] },
      "ok",
      100,
    ).error,
    "idempotencyConflict",
  );
  const changed = saveExecutionConfig(ok.store, p.id, p.managerIds, p.defaults, []).store;
  assert.deepEqual(reread(changed, ok.run.id).audit.required, ["workspace_diff", "egress_destination"]);
  assert.equal(saveExecutionConfig(s, p.id, p.managerIds, p.defaults, ["bogus"]).error, "invalid");
});

test("an optional unavailable file digest does not undo an authorized write; strict evidence blocks the same write", () => {
  let s = initialStore();
  const q = request(),
    handle = "edit-box";
  const write = { ...q, task: "write", note: "checked", preparedWrite: { before: "", digest: null } };
  const result = submitWorkspace(s, write, "write", handle, 0);
  assert.ok(result.run);
  s = advance(result.store, 5000);
  const r = reread(s, result.run.id),
    box = s.instances.find((i) => i.id === r.sandbox);
  assert.equal(workspaceNote(s, box), "checked");
  assert.equal(r.phase, "succeeded");
  assert.equal(traceStatus(r), "partial");
  assert.deepEqual(r.audit.gaps, [{ source: "workspace", reason: "unavailable" }]);
  assert.equal(r.material, null);
  const strict = submitWorkspace(
    s,
    { ...write, needsDiff: true, preparedWrite: { before: "checked", digest: null } },
    "strict",
    handle,
    5500,
  );
  assert.equal(strict.error, "coverage");
  assert.equal(strict.store, s);
});

test("delayed dispatch rechecks the original node and evidence floor before registering a command", () => {
  for (const required of [true, false]) {
    const q = {
      ...request(),
      task: "append",
      scenario: "createLost",
      requiredEvidence: required ? ["workspace_diff"] : [],
    };
    const accepted = submit(initialStore(), q, "delayed-capture", 0);
    assert.equal(accepted.run.phase, "provisioning");
    const { id, resource } = accepted.run;
    const changed = {
      ...accepted.store,
      resources: accepted.store.resources.map((r) =>
        r.id === resource.id ? { ...r, capture: { ...r.capture, workspaceDiff: false } } : r,
      ),
    };
    let store = recoverPlacement(changed, id, 500);
    const run = reread(store, id);
    const object = inspectProviderObject(store, run);
    if (required) {
      assert.equal(run.phase, "cancelled");
      assert.equal(run.receipt.dispatchIssue, "coverage");
      assert.equal(object.commands.length, 0);
      assert.equal(object.markers.length, 0);
    } else {
      assert.equal(object.commands.length, 1);
      store = advance(store, 5000);
      const finished = reread(store, id);
      assert.equal(finished.phase, "succeeded");
      assert.equal(traceStatus(finished), "partial");
      assert.deepEqual(finished.audit.gaps, [{ source: "workspace", reason: "unavailable" }]);
      assert.equal(inspectProviderObject(store, finished).markers.length, 1);
      assert.equal(finished.material, null);
    }
  }
});
