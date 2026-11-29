import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import {
  advance,
  defaultRequest,
  digestMaterial,
  freezeMaterial,
  recordDigest,
  requestWorkspaceFiles,
  submit,
  workspaceNote,
} from "../src/model.ts";
import { changeInstance, createInstance, saveSnapshot } from "../src/control.ts";
import { submitPlatformRequest } from "../src/admission.ts";
import { advanceWorkspaceQueue } from "../src/workspace-queue.ts";
import {
  exampleWorktree,
  filesAtOperation,
  filesBeforeOperation,
  filesForInstance,
  gitExamples,
  inPlaceDirectories,
  manifestPath,
  markerPath,
  notePath,
  validWorkspaceSource,
  workspaceText,
} from "../src/workspace-source.ts";

const owner = "atlas-search";
const reread = (s, id) => s.runs.find((r) => r.id === id);
function request(s, backend = "docker", source, project = owner) {
  const manager =
    s.managers.find((m) => m.clusterId === "core" && m.kind === backend) ??
    s.managers.find((m) => m.id === "mgr-core-" + backend);
  const node = s.resources.find((r) => r.managerId === manager.id && r.backend === backend);
  return {
    ...defaultRequest(project, node),
    workspaceSource: source,
    session: "source-provenance",
    task: "inspect",
    credential: s.projects.find((p) => p.id === project).keys.find((k) => k.active).id,
  };
}
async function write(s, box, note, key, wall) {
  const before = workspaceNote(s, box),
    digest = await digestMaterial(JSON.stringify([before, note]));
  return submitPlatformRequest(
    s,
    {
      ...request(s, box.backend),
      instance: box.id,
      task: "write",
      note,
      preparedWrite: { before, digest },
    },
    key,
    undefined,
    wall,
  );
}
const outputs = (r) =>
  r.received
    .filter((e) => e.kind === "output")
    .map((e) => e.value)
    .join("\n");
function open(s, name, backend, source, host, project = owner) {
  const q = request(s, backend, source, project);
  if (host) q.connection = { ...q.connection, host };
  const result = createInstance(s, {
    project,
    name,
    backend,
    workspaceSource: source,
    managerId: q.managerId,
    target: q.target,
    connection: q.connection,
    image: "python:3.12-slim",
    size: q.size,
    ttl: 10,
  });
  assert.ok(result.id, JSON.stringify(result.error));
  return { s: result.store, box: result.store.instances.find((i) => i.id === result.id) };
}

test("worktree snapshots include dirty tracked bytes and exactly the selected new files; handles and retries keep their original source", async () => {
  const s = initialStore(),
    source = exampleWorktree(["tests/local-case.txt"]),
    q = request(s, "docker", source);
  const opened = submitPlatformRequest(s, q, "first-read", "source-handle", 0);
  assert.ok(opened.run, opened.error);
  const box = opened.store.instances.find((i) => i.id === opened.run.sandbox),
    frozen = box.workspaceSource;
  assert.equal(workspaceText(frozen.files, notePath), "Uncommitted parser notes\n本机草稿\n");
  assert.equal(workspaceText(frozen.files, "tests/local-case.txt"), "untracked parser case\n");
  assert.equal(frozen.files["fixtures/local-extra.bin"], undefined);
  assert.deepEqual(
    Buffer.from(frozen.files["fixtures/payload.bin"].base64, "base64"),
    Buffer.from([0, 1, 2, 3, 255]),
  );
  assert.deepEqual(requestWorkspaceFiles(s, q), frozen.files);
  assert.equal(
    submitPlatformRequest(opened.store, q, "first-read", "source-handle", 100).run.id,
    opened.run.id,
  );
  assert.equal(
    submitPlatformRequest(
      opened.store,
      { ...q, workspaceSource: exampleWorktree(["fixtures/local-extra.bin"]) },
      "first-read",
      "source-handle",
      100,
    ).error,
    "idempotencyConflict",
  );
  const settled = advance(opened.store, 5000);
  assert.match(outputs(reread(settled, opened.run.id)), /revision=40/);
  const edited = await write(settled, box, "test copy 审核", "apply-note", 6000);
  assert.ok(edited.run, edited.error);
  const done = advance(edited.store, 12000),
    op = reread(done, edited.run.id);
  assert.equal(
    workspaceText(filesBeforeOperation(op), notePath),
    workspaceText(frozen.files, notePath),
  );
  assert.equal(workspaceText(filesAtOperation(op), notePath), "test copy 审核");
  assert.equal(workspaceNote(done, box), "test copy 审核");
  const verify = submitPlatformRequest(
    done,
    { ...q, instance: box.id, workspaceSource: undefined, task: "verify" },
    "verify-source",
    undefined,
    13000,
  );
  assert.match(
    outputs(reread(advance(verify.store, 19000), verify.run.id)),
    new RegExp(Buffer.byteLength("test copy 审核") + " UTF-8 bytes"),
  );
  const other = open(done, "another checkout", "docker", source);
  assert.deepEqual(other.box.workspaceSource.files, frozen.files);
  assert.equal(
    workspaceText(filesAtOperation(reread(done, opened.run.id)), notePath),
    workspaceText(frozen.files, notePath),
  );
  const git = gitExamples[0];
  assert.equal(
    submit(
      done,
      {
        ...q,
        instance: box.id,
        workspaceSource: { kind: "git", repository: git.repository, commit: git.commit },
      },
      "replace-locked",
      20000,
    ).error,
    "sourceLocked",
  );
  source.includeUntracked.length = 0;
  assert.deepEqual(opened.run.workspaceSource.spec.includeUntracked, ["tests/local-case.txt"]);
});

const gitObject = (type, body) =>
  createHash("sha1")
    .update(Buffer.from(type + " " + body.length + "\0"))
    .update(body)
    .digest();
function gitTree(items) {
  const groups = new Map();
  for (const [path, bytes] of items) {
    const [name, ...rest] = path.split("/");
    if (!rest.length) groups.set(name, bytes);
    else {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push([rest.join("/"), bytes]);
    }
  }
  const gitName = ([key, value]) => Buffer.from(key + (Array.isArray(value) ? "/" : ""));
  const parts = [];
  for (const [name, value] of [...groups].sort((a, b) => Buffer.compare(gitName(a), gitName(b)))) {
    const dir = Array.isArray(value);
    parts.push(
      Buffer.from((dir ? "40000" : "100644") + " " + name + "\0"),
      dir ? gitTree(value) : gitObject("blob", value),
    );
  }
  return gitObject("tree", Buffer.concat(parts));
}
test("offline commits identify exact Git objects; unrelated SHA and branches are rejected without creating workspaces", () => {
  let s = initialStore(),
    parent = "";
  const author = "AgentSandbox Fixture <fixture@example.invalid> 1704067200 +0000";
  for (const g of gitExamples) {
    const spec = { kind: "git", repository: g.repository, commit: g.commit },
      a = open(s, "pinned-" + g.version, "docker", spec);
    const files = a.box.workspaceSource.files,
      entries = Object.entries(files).map(([p, f]) => [
        p,
        "text" in f ? Buffer.from(f.text) : Buffer.from(f.base64, "base64"),
      ]);
    const tree = gitTree(entries).toString("hex");
    const body = Buffer.from(
      "tree " +
        tree +
        "\n" +
        (parent ? "parent " + parent + "\n" : "") +
        "author " +
        author +
        "\ncommitter " +
        author +
        "\n\nParser fixture " +
        g.version +
        "\n",
    );
    assert.equal(gitObject("commit", body).toString("hex"), g.commit);
    assert.equal(a.box.workspaceSource.baselineId, g.commit);
    assert.ok(!files["tests/local-case.txt"]);
    s = a.s;
    parent = g.commit;
  }
  for (const commit of ["main", "a".repeat(40), gitExamples[0].commit.slice(0, 9)]) {
    const q = request(s, "docker", { kind: "git", repository: gitExamples[0].repository, commit });
    const denied = submitPlatformRequest(s, q, "no-" + commit, "never-open", 0);
    assert.equal(denied.error, "sourceInvalid");
    assert.equal(denied.store.instances.length, s.instances.length);
  }
  assert.equal(
    validWorkspaceSource(
      { kind: "worktree", directory: "/unregistered/path", includeUntracked: [] },
      "docker",
    ),
    false,
  );
  assert.equal(validWorkspaceSource(exampleWorktree([".git/config"]), "docker"), false);
  assert.equal(
    validWorkspaceSource({ kind: "inPlace", directory: inPlaceDirectories[0] }, "docker"),
    false,
  );
});

test("the working-tree checkpoint hashes every selected raw byte and the command diff uses the actual uncommitted input", async () => {
  const s = initialStore(),
    a = "tests/local-case.txt",
    b = "fixtures/local-extra.bin";
  for (const extra of [[], [a], [b], [a, b], [b, a]]) {
    const q = request(s, "docker", exampleWorktree(extra)),
      op = submit(s, q, "snapshot-test", 0);
    const source = op.run.workspaceSource,
      entries = Object.entries(source.files).map(([p, f]) => [
        p,
        "text" in f ? Buffer.from(f.text) : Buffer.from(f.base64, "base64"),
      ]);
    assert.equal(source.baselineId, "tree:" + gitTree(entries).toString("hex"));
  }
  const q = { ...request(s, "docker", exampleWorktree()), task: "fixture" },
    call = submit(s, q, "actual-versions", 0);
  let next = advance(call.store, 5000),
    r = reread(next, call.run.id);
  assert.equal(r.material.status, "freezing");
  const [before, after] = JSON.parse(r.material.bytes);
  assert.equal(before, workspaceText(filesBeforeOperation(r), manifestPath));
  assert.equal(after, workspaceText(filesAtOperation(r), manifestPath));
  assert.equal(JSON.parse(before).revision, 40);
  assert.equal(JSON.parse(after).revision, 42);
  const hash = await digestMaterial(r.material.bytes);
  next = advance(freezeMaterial(next, r.id, r.attempt, hash), 6000);
  next = recordDigest(next, r.id, r.attempt, hash);
  r = reread(next, r.id);
  assert.equal(r.material.status, "verified");
  assert.equal(r.received.find((e) => e.kind === "file").digest, hash);
});

test("two handles for an in-place SSH directory see successful shell writes; a different host, directory or project sees its own files", () => {
  let s = initialStore();
  s = {
    ...s,
    projects: s.projects.map((p) =>
      p.id !== "agent-lab" ? p : { ...p, managerIds: [...new Set([...p.managerIds, "mgr-core-ssh"])] },
    ),
  };
  const source = { kind: "inPlace", directory: inPlaceDirectories[0] },
    a = open(s, "original target", "ssh", source, "original.example.invalid"),
    b = open(a.s, "second handle", "ssh", source, "original.example.invalid");
  const q = { ...request(b.s, "ssh"), instance: a.box.id, task: "append" };
  const call = submitPlatformRequest(b.s, q, "append", undefined, 0);
  assert.ok(call.run, call.error);
  const competing = submit(call.store, { ...q, instance: b.box.id }, "parallel-directory-writer", 100);
  assert.equal(competing.error, "instanceBusy");
  const ended = advance(call.store, 5000),
    r = reread(ended, call.run.id);
  assert.equal(r.phase, "succeeded");
  assert.equal(workspaceText(filesForInstance(ended, b.box), markerPath), r.id + "\n");
  const detached = changeInstance(ended, owner, a.box.id, "terminate").store;
  const restored = restoreStore(JSON.stringify(detached)),
    again = open(restored, "reconnect", "ssh", source, "original.example.invalid");
  assert.equal(workspaceText(again.box.workspaceSource.files, markerPath), r.id + "\n");
  for (const [name, host, dir, project] of [
    ["other-host", "other.example.invalid", source.directory, owner],
    ["other-directory", "original.example.invalid", inPlaceDirectories[1], owner],
    ["other-project", "original.example.invalid", source.directory, "agent-lab"],
  ]) {
    const other = open(again.s, name, "ssh", { kind: "inPlace", directory: dir }, host, project);
    assert.equal(other.box.workspaceSource.files[markerPath], undefined);
  }
  assert.ok(
    !r.received.some((e) => e.kind === "file"),
    "plain SSH does not manufacture workspace evidence",
  );
});

test("a sourced workspace snapshot restores its current files while preserving its original baseline", async () => {
  const initial = initialStore(),
    a = open(initial, "snapshot source", "docker", exampleWorktree(["fixtures/local-extra.bin"]));
  const edit = await write(a.s, a.box, "snapshot copy", "new-note", 0);
  assert.ok(edit.run, edit.error);
  const s = advance(edit.store, 5000),
    saved = saveSnapshot(s, owner, a.box.id, "source checkpoint");
  assert.ok(saved.id, saved.error);
  const restored = createInstance(saved.store, {
    name: "restored copy",
    project: owner,
    snapshotId: saved.id,
    ttl: 10,
  });
  assert.ok(restored.id, restored.error);
  const box = restored.store.instances.find((i) => i.id === restored.id);
  assert.equal(workspaceNote(restored.store, box), "snapshot copy");
  assert.notEqual(workspaceText(box.workspaceSource.files, notePath), "snapshot copy");
  assert.deepEqual(filesForInstance(restored.store, box)["fixtures/local-extra.bin"], {
    base64: "/wAQf4A=",
  });
});

test("distinct local handles of the same target directory queue behind the real writer, then verify the committed contents", async () => {
  const s = initialStore(),
    source = { kind: "inPlace", directory: inPlaceDirectories[0] },
    a = open(s, "author", "local", source),
    b = open(a.s, "reviewer", "local", source);
  const q = { ...request(b.s, "local"), instance: b.box.id, task: "verify" },
    first = await write(b.s, a.box, "updated locally", "modify", 0);
  assert.ok(first.run, first.error);
  const second = submitPlatformRequest(first.store, q, "validate", undefined, 5);
  assert.ok(second.queued, second.error);
  assert.equal(second.queued.blockedBy, first.run.id);
  const promoted = advanceWorkspaceQueue(advance(second.store, 5000), 5000);
  const actual = promoted.runs.find((r) => r.id === second.queued.id);
  assert.equal(workspaceText(filesBeforeOperation(actual), notePath), "updated locally");
  const done = advance(promoted, 10000);
  assert.match(outputs(reread(done, actual.id)), /PASS notes.md · 15 UTF-8 bytes/);
});

test("an unknown SSH job blocks a queued alias of the same in-place directory even before the next queue sweep", () => {
  const source = { kind: "inPlace", directory: inPlaceDirectories[0] },
    a = open(initialStore(), "uncertain-a", "ssh", source, "busy.example.invalid"),
    b = open(a.s, "uncertain-b", "ssh", source, "busy.example.invalid");
  const req = request(b.s, "ssh"),
    first = submitPlatformRequest(
      b.s,
      { ...req, instance: a.box.id, scenario: "disconnect" },
      "disconnect",
      undefined,
      0,
    );
  const second = submitPlatformRequest(
    first.store,
    { ...req, instance: b.box.id },
    "wait-alias",
    undefined,
    10,
  );
  assert.ok(second.queued, second.error);
  const emitted = advance(second.store, 5000),
    w = emitted.queue.find((w) => w.id === second.queued.id);
  assert.equal(w.state, "blocked");
  assert.equal(w.error, "workspaceUncertain");
  assert.equal(w.blockedBy, first.run.id);
});
