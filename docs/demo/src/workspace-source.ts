import type { Backend, DiffMaterial, Instance, Request, Resource, Run, Store } from "./model.ts";

export type WorkspaceSource =
  | { kind: "worktree"; directory: string; includeUntracked: string[] }
  | { kind: "git"; repository: string; commit: string }
  | { kind: "inPlace"; directory: string };
export type WorkspaceFile = { text: string } | { base64: string };
export type WorkspaceFiles = Record<string, WorkspaceFile>;
/** Current target contents after compacting its expired execution history. Not a historical download. */
export interface DirectoryCheckpoint {
  project: string;
  targetKey: string;
  files: WorkspaceFiles;
  absorbed: string[];
  noteVersion?: string;
}
export interface FrozenWorkspaceSource {
  spec: WorkspaceSource;
  baselineId: string;
  files: WorkspaceFiles;
  targetKey?: string;
  // Only qualifies shell evidence. Project-scoped targetKey controls file access and replay.
  physicalDirectoryKey?: string;
}

const repository = "https://example.invalid/agent/parser-demo.git";
export const manifestPath = "fixtures/manifest.json",
  notePath = "notes.md",
  markerPath = "audit/operations.log";
const text = (value: string): WorkspaceFile => ({ text: value });
function manifest(revision: number) {
  return JSON.stringify({ revision, format: "json" }, null, 2) + "\n";
}
// The two commit IDs are hashes of the offline fixture's Git trees and commit objects.
export const gitExamples = [
  { repository, commit: "3a26a4821938969feba223b383880b00b62d796c", version: "v1" },
  { repository, commit: "56e26c32f99ded5849c7e2f3e23625abca5abf82", version: "v2" },
];
function committedFiles(version: string): WorkspaceFiles {
  return {
    "README.md": text("# Parser workspace\n"),
    "src/parser.py": text(
      version === "v1"
        ? "def parse(line):\n    return line.rstrip()\n"
        : "def parse(line):\n    return line.strip()\n",
    ),
    [manifestPath]: text(manifest(version === "v1" ? 37 : 39)),
    [notePath]: text(version === "v1" ? "Initial parser checklist\n" : "Committed parser checklist\n"),
    "fixtures/payload.bin": { base64: "AAECA/8=" },
  };
}
const untracked: WorkspaceFiles = {
  "tests/local-case.txt": text("untracked parser case\n"),
  "fixtures/local-extra.bin": { base64: "/wAQf4A=" },
};
// Git tree object IDs of the four possible offline captures. The tests regenerate them from raw bytes.
const capturedTrees: Record<string, string> = {
  "": "ce0193420015f5200931c5a046e925ef3c9d4439",
  "tests/local-case.txt": "27ed80e2604e4e0793b82f1ad5f4b0b844799956",
  "fixtures/local-extra.bin": "4235a4c5cdc88af916023d0f1dc9d8889400e861",
  "fixtures/local-extra.bin,tests/local-case.txt": "0df604baa6bec1516b29315a219c4bc4704847a4",
};
export const worktrees = [
  {
    directory: "D:/demo/parser-worktree",
    baseCommit: gitExamples[1].commit,
    tracked: Object.keys(committedFiles("v2")).sort(),
    modified: [manifestPath, notePath],
    untracked: Object.keys(untracked),
  },
];
export const inPlaceDirectories = ["/srv/agent/parser", "D:/demo/target-parser"];
export function exampleWorktree(includeUntracked: string[] = []): WorkspaceSource {
  return {
    kind: "worktree",
    directory: worktrees[0].directory,
    includeUntracked: [...includeUntracked],
  };
}
export function sourceSignature(source?: WorkspaceSource): string {
  if (source === undefined) return "";
  if (source?.kind === "worktree" && Array.isArray(source.includeUntracked))
    return JSON.stringify([source.kind, source.directory, [...source.includeUntracked].sort()]);
  if (source?.kind === "git") return JSON.stringify([source.kind, source.repository, source.commit]);
  if (source?.kind === "inPlace") return JSON.stringify([source.kind, source.directory]);
  return "invalid";
}
export function validWorkspaceSource(source: WorkspaceSource | undefined, backend: Backend): boolean {
  if (source === undefined) return true;
  if (!source || typeof source !== "object") return false;
  const fields =
    source.kind === "worktree"
      ? ["kind", "directory", "includeUntracked"]
      : source.kind === "git"
        ? ["kind", "repository", "commit"]
        : ["kind", "directory"];
  if (Object.keys(source).some((field) => !fields.includes(field))) return false;
  if (source.kind === "git")
    return gitExamples.some((c) => c.repository === source.repository && c.commit === source.commit);
  if (source.kind === "inPlace")
    return (backend === "local" || backend === "ssh") && inPlaceDirectories.includes(source.directory);
  if (source.kind !== "worktree" || !Array.isArray(source.includeUntracked)) return false;
  return (
    worktrees.some(
      (tree) =>
        tree.directory === source.directory &&
        source.includeUntracked.every((path) => tree.untracked.includes(path)),
    ) && new Set(source.includeUntracked).size === source.includeUntracked.length
  );
}
export function sourceSpecCopy(source: WorkspaceSource): WorkspaceSource {
  return source.kind === "worktree"
    ? { ...source, includeUntracked: [...source.includeUntracked].sort() }
    : { ...source };
}
export function defaultWorkspaceFiles(revision = 41, note = ""): WorkspaceFiles {
  return { [manifestPath]: text(manifest(revision)), [notePath]: text(note) };
}
export function workspaceText(files: WorkspaceFiles, path: string): string | undefined {
  const entry = files[path];
  return entry && "text" in entry ? entry.text : undefined;
}
export function revisionOf(files: WorkspaceFiles): number | undefined {
  try {
    const r = JSON.parse(workspaceText(files, manifestPath) ?? "").revision;
    return Number.isFinite(r) ? r : undefined;
  } catch {
    return undefined;
  }
}
function updatedManifest(files: WorkspaceFiles): WorkspaceFile | undefined {
  const existing = workspaceText(files, manifestPath);
  if (!existing || revisionOf(files) === undefined) return;
  const previous = JSON.parse(existing);
  if (previous.revision === 42) return files[manifestPath];
  return text(JSON.stringify({ ...previous, revision: 42 }, null, 2) + "\n");
}
export function filesBeforeOperation(run: Run): WorkspaceFiles {
  return structuredClone(
    run.workspaceBefore ??
      run.workspaceSource?.files ??
      defaultWorkspaceFiles(run.baseRevision ?? 41, run.request.preparedWrite?.before ?? ""),
  );
}
function applyOperation(run: Run, files: WorkspaceFiles): void {
  if (run.phase !== "succeeded" || run.manual) return;
  const task = run.request.task ?? "fixture";
  if (task === "fixture") {
    const next = updatedManifest(files);
    if (next) files[manifestPath] = next;
  }
  if (task === "write" && typeof run.request.note === "string") files[notePath] = text(run.request.note);
  if (task === "append") {
    const old = workspaceText(files, markerPath) ?? "";
    files[markerPath] = text(appendMarker(old, run.id));
  }
  for (const [path, data] of Object.entries(run.generatedFiles ?? {}))
    files[path] = structuredClone(data);
}
export function filesAtOperation(run: Run): WorkspaceFiles {
  const files = filesBeforeOperation(run);
  applyOperation(run, files);
  return files;
}
function replayEdits(s: Store, baseline: WorkspaceFiles, belongs: (r: Run) => boolean): WorkspaceFiles {
  const files = structuredClone(baseline);
  const edits = s.runs
    .filter((r) => r.phase === "succeeded" && !r.manual && belongs(r))
    .sort(
      (a, b) =>
        (a.confirmedAt ?? a.ended ?? a.started) - (b.confirmedAt ?? b.ended ?? b.started) ||
        a.id.localeCompare(b.id),
    );
  for (const r of edits) applyOperation(r, files);
  return files;
}
const initialTargetFiles = () => ({
  ...committedFiles("v2"),
  [manifestPath]: text(manifest(27)),
  [notePath]: text("Existing target working copy\n"),
});
export function inPlaceKey(
  source: WorkspaceSource | undefined,
  q: Pick<Request, "project" | "backend" | "connection">,
  node: Resource,
): string | undefined {
  if (source?.kind !== "inPlace") return;
  const target =
    q.backend === "ssh"
      ? [
          node.sourceKey,
          (q.connection?.host ?? node.address).trim().toLowerCase(),
          q.connection?.credentialRef,
          q.connection?.trustRef,
        ]
      : [node.sourceKey, node.address];
  return JSON.stringify([q.project, q.backend, target, source.directory]);
}
export function freezeWorkspaceSource(
  s: Store,
  source: WorkspaceSource,
  q: Pick<Request, "project" | "backend" | "connection">,
  node: Resource,
): FrozenWorkspaceSource {
  if (!validWorkspaceSource(source, q.backend)) throw Error("Unrecognized offline workspace source");
  const spec = sourceSpecCopy(source);
  if (spec.kind === "git") {
    const commit = gitExamples.find(
      (c) => c.repository === spec.repository && c.commit === spec.commit,
    )!;
    return { spec, files: committedFiles(commit.version), baselineId: commit.commit };
  }
  if (spec.kind === "worktree") {
    const files = committedFiles("v2");
    files[manifestPath] = text(manifest(40));
    files[notePath] = text("Uncommitted parser notes\n本机草稿\n");
    for (const path of spec.includeUntracked) files[path] = structuredClone(untracked[path]);
    return { spec, files, baselineId: "tree:" + capturedTrees[spec.includeUntracked.join(",")] };
  }
  const targetKey = inPlaceKey(spec, q, node)!;
  const files = filesForTarget(s, q.project, targetKey);
  const host = q.backend === "ssh" ? (q.connection?.host ?? node.address) : node.address;
  const directory = /^[A-Za-z]:\//.test(spec.directory) ? spec.directory.toLowerCase() : spec.directory;
  const physicalDirectoryKey = JSON.stringify([node.managerId, node.sourceKey, host.trim().toLowerCase(), directory]);
  return { spec, targetKey, physicalDirectoryKey, files, baselineId: "target-snapshot/" + (s.serial + 1).toString(16) };
}
export function filesForTarget(s: Store, project: string, targetKey: string) {
  const saved = s.directoryCheckpoints?.find((c) => c.project === project && c.targetKey === targetKey);
  const absorbed = new Set(saved?.absorbed);
  return replayEdits(
    s,
    saved?.files ?? initialTargetFiles(),
    (r) =>
      r.request.project === project && r.workspaceSource?.targetKey === targetKey && !absorbed.has(r.id),
  );
}
export function fileWriteVersion(s: Store, project: string, sandboxId?: string, targetKey?: string) {
  const box = s.instances.find((i) => i.project === project && i.id === sandboxId);
  const target = targetKey ?? box?.workspaceSource?.targetKey;
  const dir = target
    ? s.directoryCheckpoints?.find((c) => c.project === project && c.targetKey === target)
    : undefined;
  const covered = new Set(target ? dir?.absorbed : box?.checkpointRuns);
  const last = s.runs.find(
    (r) =>
      r.request.project === project &&
      r.phase === "succeeded" &&
      r.request.task === "write" &&
      !covered.has(r.id) &&
      (target ? r.workspaceSource?.targetKey === target : r.sandbox === sandboxId),
  );
  return last?.id ?? (target ? dir?.noteVersion : box?.checkpointNoteVersion) ?? "";
}
export function filesForInstance(s: Store, box: Instance): WorkspaceFiles {
  const source = box.workspaceSource;
  if (source?.targetKey) return filesForTarget(s, box.project, source.targetKey);
  const absorbed = new Set(box.checkpointRuns);
  return replayEdits(
    s,
    box.initialFiles ?? source?.files ?? defaultWorkspaceFiles(box.baseRevision, box.baseNote),
    (r) => r.request.project === box.project && r.sandbox === box.id && !absorbed.has(r.id),
  );
}
export function manifestDiff(run: Run): DiffMaterial {
  if (run.workspaceSource && run.workspaceBefore) {
    const before = workspaceText(run.workspaceBefore, manifestPath),
      next = updatedManifest(run.workspaceBefore);
    return {
      bytes: JSON.stringify([before, next && "text" in next ? next.text : undefined]),
      digest: "",
      status: "freezing",
      verifiedAt: null,
    };
  }
  return {
    bytes: JSON.stringify([
      { revision: 41, format: "json" },
      { revision: 42, format: "json" },
    ]),
    digest: "d35f3a46842e87cbf721c7d5559c4fce9d7d923003319ed2f9fe15503e87cb66",
    status: "staged",
    verifiedAt: null,
  };
}
function appendMarker(previous: string, id: string) {
  return previous + (previous && !previous.endsWith("\n") ? "\n" : "") + id + "\n";
}
export function markerDiff(run: Run, providerVersions: string): string {
  const original = run.workspaceBefore && workspaceText(run.workspaceBefore, markerPath);
  return original === undefined
    ? providerVersions
    : JSON.stringify([original, appendMarker(original, run.id)]);
}
export function captureOperationWorkspace(s: Store, q: Request, node: Resource, box?: Instance) {
  const source =
    box?.workspaceSource ??
    (q.workspaceSource ? freezeWorkspaceSource(s, q.workspaceSource, q, node) : undefined);
  return {
    ...(source && { workspaceSource: structuredClone(source) }),
    workspaceBefore: box
      ? filesForInstance(s, box)
      : structuredClone(source?.files ?? defaultWorkspaceFiles()),
  };
}
export function workspaceSourceIssue(
  s: Store,
  node: Resource,
  q: Request,
  active?: (r: Run) => boolean,
) {
  if (!validWorkspaceSource(q.workspaceSource, q.backend)) return "sourceInvalid" as const;
  if (
    !q.instance &&
    q.workspaceSource &&
    q.workspaceSource.kind !== "inPlace" &&
    node.collector === "ssh"
  )
    return "sourceTransferUnavailable" as const;
  const bound = q.instance
    ? s.instances.find((i) => i.id === q.instance && i.project === q.project)
    : undefined;
  if (
    bound &&
    q.workspaceSource &&
    sourceSignature(q.workspaceSource) !== sourceSignature(bound.workspaceSource?.spec)
  )
    return "sourceLocked" as const;
  const key = bound?.workspaceSource?.targetKey ?? inPlaceKey(q.workspaceSource, q, node);
  if (active && key) {
    const other = s.runs.find(
      (run) => run.workspaceSource?.targetKey === key && run.sandbox !== bound?.id && active(run),
    );
    if (other)
      return other.phase === "unknown" ? ("workspaceUncertain" as const) : ("instanceBusy" as const);
  }
  return null;
}
export function sharesWorkspace(
  s: Store,
  project: string,
  left: string,
  right: string | undefined,
  leftTargetKey?: string,
): boolean {
  if (!right) return false;
  if (left === right) return true;
  const target =
    leftTargetKey ??
    s.instances.find((i) => i.project === project && i.id === left)?.workspaceSource?.targetKey;
  return Boolean(
    target &&
      s.instances.some(
        (i) => i.project === project && i.id === right && i.workspaceSource?.targetKey === target,
      ),
  );
}
