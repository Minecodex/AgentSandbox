import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { advance, defaultRequest, inspectProviderObject, projectUsage } from "../src/model.ts";
import { recoverByKey, submitPlatformRequest } from "../src/admission.ts";
import { exampleWorktree, filesAtOperation } from "../src/workspace-source.ts";
import {
  finishOutputUpload,
  outputDigest,
  outputSummary,
  pendingOutputUploads,
  readConsoleOutput,
  readProjectOutput,
  retryOutputUpload,
} from "../src/operation-outputs.ts";

const project = "agent-lab",
  path = "dist/app.zip",
  stable = "build-42/package";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const get = (s, id) => s.runs.find((r) => r.id === id);
const ownerKey = (s, project) => s.projects.find((p) => p.id === project).keys.find((k) => k.active).id;
const q = (s, fields = {}) => ({
  ...defaultRequest(project),
  managerId: "mgr-lab-docker",
  task: "package",
  session: "source-delivery",
  credential: ownerKey(s, project),
  workspaceSource: exampleWorktree(["tests/local-case.txt", "fixtures/local-extra.bin"]),
  outputs: [{ path, required: true }],
  ...fields,
});
async function publish(s) {
  for (const job of pendingOutputUploads(s))
    s = finishOutputUpload(s, job, job.base64 === null ? null : await outputDigest(job.base64));
  return s;
}

// Read the central directory separately from the ZIP writer and follow each entry's local offset.
function zipContents(bytes) {
  const b = Buffer.from(bytes),
    end = b.length - 22;
  assert.equal(b.readUInt32LE(end), 0x06054b50);
  let cursor = b.readUInt32LE(end + 16);
  const result = new Map();
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    assert.equal(b.readUInt32LE(cursor), 0x02014b50);
    assert.equal(b.readUInt16LE(cursor + 10), 0);
    const size = b.readUInt32LE(cursor + 24),
      nameLen = b.readUInt16LE(cursor + 28),
      offset = b.readUInt32LE(cursor + 42);
    const name = b.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    assert.equal(b.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + b.readUInt16LE(offset + 26) + b.readUInt16LE(offset + 28);
    result.set(name, b.subarray(start, start + size));
    cursor += 46 + nameLen + b.readUInt16LE(cursor + 30) + b.readUInt16LE(cursor + 32);
  }
  assert.equal(cursor, end);
  return result;
}

test("a one-shot build freezes exact worktree bytes before cleanup, then delivers the verified ZIP by its original operation", async () => {
  let s = initialStore();
  const req = q(s, {
    outputs: [
      { path, required: true },
      { path: "notes.md", required: false },
    ],
  });
  const baseline = projectUsage(s, project),
    accepted = submitPlatformRequest(s, req, stable, undefined, 0);
  assert.ok(accepted.run);
  const id = accepted.run.id;
  assert.equal(outputSummary(accepted.run.deliveries), "pending");
  s = advance(accepted.store, 6000);
  let r = get(s, id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.exitCode, 0);
  assert.equal(r.receipt.release, "released");
  assert.deepEqual(projectUsage(s, project), baseline);
  assert.equal(inspectProviderObject(s, r).state, "deleted");
  assert.deepEqual(
    r.deliveries.map((o) => o.state),
    ["staged", "staged"],
  );
  assert.equal(s.outputBlobs.filter((b) => b.operation === id).length, 2);
  assert.equal(
    (await readProjectOutput(s, project, id, r.deliveries[0].id, req.credential)).error,
    "not_ready",
  );
  s = await publish(restoreStore(JSON.stringify(s)));
  r = recoverByKey(s, project, stable, req.credential).run;
  assert.equal(outputSummary(r.deliveries), "ready");
  const output = r.deliveries[0];
  assert.ok(output.readyAt >= output.stagedAt);
  const result = await readProjectOutput(s, project, id, output.id, req.credential);
  assert.ok(result.bytes);
  assert.equal(result.bytes.length, output.size);
  assert.equal(sha(result.bytes), output.sha256);
  const archived = zipContents(result.bytes);
  const source = r.workspaceSource.files;
  assert.deepEqual([...archived.keys()].sort(), Object.keys(source).sort());
  for (const [name, original] of Object.entries(source)) {
    assert.deepEqual(
      archived.get(name),
      "text" in original ? Buffer.from(original.text) : Buffer.from(original.base64, "base64"),
      name,
    );
  }
  assert.match(archived.get("notes.md").toString(), /Uncommitted/);
  assert.deepEqual(
    Buffer.from((await readConsoleOutput(s, project, id, r.deliveries[1].id)).bytes),
    archived.get("notes.md"),
  );
  const again = submitPlatformRequest(
    s,
    { ...req, outputs: [...req.outputs].reverse() },
    stable,
    undefined,
    6500,
  );
  assert.equal(again.run.id, id);
  assert.equal(again.store.outputBlobs.length, s.outputBlobs.length);
  assert.equal(
    submitPlatformRequest(s, { ...req, outputs: [{ path, required: false }] }, stable, undefined, 6500)
      .error,
    "idempotencyConflict",
  );
  assert.equal((await readConsoleOutput(s, "atlas-search", id, output.id)).error, "not_found");
  assert.equal(
    (await readProjectOutput(s, project, id, output.id, ownerKey(s, "atlas-search"))).error,
    "credential",
  );
  const tampered = {
    ...s,
    outputBlobs: s.outputBlobs.map((b) => (b.output === output.id ? { ...b, base64: "AA==" } : b)),
  };
  assert.equal((await readConsoleOutput(tampered, project, id, output.id)).error, "integrity");
});

test("missing required, missing optional, empty files and upload failure are independent of command exit", async () => {
  const s = initialStore(),
    req = q(s, {
      workspaceSource: undefined,
      task: "inspect",
      outputs: [
        { path: "notes.md", required: true },
        { path: "dist/missing.bin", required: true },
        { path: "extra.json", required: false },
      ],
    });
  const accepted = submitPlatformRequest(s, req, stable, undefined, 0),
    id = accepted.run.id;
  let finished = advance(accepted.store, 6000);
  let r = get(finished, id);
  assert.equal(r.exitCode, 0);
  assert.equal(r.phase, "succeeded");
  assert.equal(outputSummary(r.deliveries), "failed");
  assert.deepEqual(
    r.deliveries.map((o) => o.state),
    ["staged", "missing", "missing"],
  );
  assert.equal(r.deliveries[0].size, 0);
  const [job] = pendingOutputUploads(finished);
  const failed = finishOutputUpload(finished, job, null);
  assert.equal(get(failed, id).deliveries[0].reason, "hash_unavailable");
  const retry = retryOutputUpload(failed, project, id, job.output);
  finished = await publish(retry);
  r = get(finished, id);
  assert.equal(r.deliveries[0].sha256, sha(Buffer.alloc(0)));
  assert.equal(outputSummary([r.deliveries[0], r.deliveries[2]]), "partial");
  assert.equal(finishOutputUpload(finished, job, null), finished);
  assert.equal(retryOutputUpload(finished, project, id, r.deliveries[1].id), finished);
  const missingStaging = { ...advance(accepted.store, 6000), outputBlobs: [] };
  const lost = await publish(missingStaging);
  assert.equal(get(lost, id).deliveries[0].reason, "staging_failed");
});

test("an undeclared ZIP survives in the reusable workspace for a later explicit delivery and has no implicit download", async () => {
  const s = initialStore(),
    req = q(s, { outputs: [] }),
    open = submitPlatformRequest(s, req, "build", "held", 0);
  const built = advance(open.store, 6000),
    r = get(built, open.run.id);
  assert.ok(r.generatedFiles[path]);
  assert.ok(filesAtOperation(r)[path]);
  assert.equal(r.deliveries, undefined);
  const later = submitPlatformRequest(
    built,
    { ...req, task: "inspect", outputs: [{ path, required: true }] },
    "fetch",
    "held",
    7000,
  );
  assert.ok(later.run);
  const finished = await publish(advance(later.store, 14000));
  const read = get(finished, later.run.id);
  assert.equal(read.sandbox, r.sandbox);
  const file = await readConsoleOutput(finished, project, read.id, read.deliveries[0].id);
  assert.equal(Buffer.from(file.bytes).toString("base64"), r.generatedFiles[path].base64);
});

test("invalid export paths and unsupported compulsory transport refuse dispatch without changing the source workspace", () => {
  const s = initialStore();
  for (const paths of [
    ["../outside"],
    ["/absolute"],
    ["C:/drive"],
    ["dist//file"],
    ["dist/*.zip"],
    ["a", "a"],
  ]) {
    const r = submitPlatformRequest(
      s,
      q(s, { outputs: paths.map((path) => ({ path, required: true })) }),
      "invalid",
      "new",
      0,
    );
    assert.equal(r.error, "invalidOutputs");
    assert.equal(r.store.runs, s.runs);
    assert.equal(r.store.instances, s.instances);
  }
  const ssh = s.resources.find((r) => r.id === "res-ssh-builder-07"),
    proj = "atlas-search",
    input = {
      ...defaultRequest(proj, ssh),
      task: "inspect",
      credential: ownerKey(s, proj),
      outputs: [{ path: "notes.md", required: true }],
    };
  const refused = submitPlatformRequest(s, input, "ssh-outputs", undefined, 0);
  assert.equal(refused.error, "outputUnsupported");
  const optional = submitPlatformRequest(
    s,
    { ...input, outputs: [{ path: "notes.md", required: false }] },
    "ssh-optional",
    undefined,
    0,
  );
  assert.ok(optional.run);
  const r = get(advance(optional.store, 6000), optional.run.id);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.deliveries[0].reason, "file_transport_unavailable");
});

test("one-shot in-place packaging keeps the host file when its connection is detached; SSH still needs a separate file transport", async () => {
  const project = "atlas-search";
  for (const resId of ["res-local-runner-01", "res-ssh-builder-07"]) {
    const s = initialStore(),
      node = s.resources.find((n) => n.id === resId);
    const req = {
      ...defaultRequest(project, node),
      credential: ownerKey(s, project),
      session: "in-place-build",
      task: "package",
      workspaceSource: { kind: "inPlace", directory: "/srv/agent/parser" },
      outputs: [{ path, required: false }],
    };
    const result = submitPlatformRequest(s, req, "source-package", undefined, 0);
    assert.ok(result.run);
    let finished = advance(result.store, 5500);
    const run = get(finished, result.run.id);
    assert.equal(run.phase, "succeeded");
    assert.equal(run.receipt.release, "detached");
    assert.ok(run.generatedFiles[path]);
    if (node.collector === "ssh") assert.equal(run.deliveries[0].reason, "file_transport_unavailable");
    const next = submitPlatformRequest(
      finished,
      { ...req, task: "inspect", outputs: [] },
      "inspect-existing",
      undefined,
      6000,
    );
    assert.ok(next.run);
    assert.deepEqual(next.run.workspaceBefore[path], run.generatedFiles[path]);
  }
});
test("the bundled disconnected SSH request uses the real clock epoch for subsequent receipt checks", async () => {
  const { tick } = await import("../src/control.ts");
  const s = initialStore(),
    wall = Date.now();
  const run = tick(s, wall, true).runs.find((r) => r.key === "seed-3");
  assert.ok(run.supervision.ssh.nextAt !== null && Math.abs(run.supervision.ssh.nextAt - wall) < 125000);
});

test("a command-only SSH target accepts in-place use and refuses to materialize an uploaded source tree", () => {
  const s = initialStore(),
    p = "atlas-search",
    n = s.resources.find((r) => r.id === "res-ssh-builder-07");
  const req = {
    ...defaultRequest(p, n),
    credential: ownerKey(s, p),
    workspaceSource: exampleWorktree(),
    task: "inspect",
  };
  const v = submitPlatformRequest(s, req, "copy-to-ssh", "fresh-ssh", 0);
  assert.equal(v.error, "sourceTransferUnavailable");
  assert.equal(v.store.instances, s.instances);
  assert.equal(v.store.providerObjects, s.providerObjects);
  assert.ok(
    submitPlatformRequest(
      s,
      { ...req, workspaceSource: { kind: "inPlace", directory: "/srv/agent/parser" } },
      "use-at-ssh",
      "fresh-ssh",
      0,
    ).run,
  );
});

test("two SSH identities at the same hostname and path do not share observed in-place files", () => {
  const p = "atlas-search",
    s = initialStore(),
    node = s.resources.find((r) => r.id === "res-ssh-builder-07");
  const req = {
    ...defaultRequest(p, node),
    credential: ownerKey(s, p),
    workspaceSource: { kind: "inPlace", directory: "/srv/agent/parser" },
    task: "append",
  };
  const launched = submitPlatformRequest(s, req, "at-ssh", undefined, 0);
  const closed = advance(launched.store, 6000);
  for (const connection of [
    { ...req.connection, credentialRef: "vault/other-account" },
    { ...req.connection, trustRef: "trust/another-host-ca" },
  ]) {
    const next = submitPlatformRequest(
      closed,
      { ...req, task: "inspect", connection },
      "independent-read",
      undefined,
      7000,
    );
    assert.ok(next.run);
    assert.notEqual(next.run.workspaceSource.targetKey, launched.run.workspaceSource.targetKey);
    assert.equal(next.run.workspaceBefore["audit/operations.log"], undefined);
  }
});
