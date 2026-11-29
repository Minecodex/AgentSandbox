import type { Resource, Run, Store } from "./model.ts";
import { filesAtOperation, type WorkspaceFiles } from "./workspace-source.ts";
import { fromBase64, packageWorkspace, toBase64, workspaceBytes } from "./workspace-archive.ts";
import { fileSize, outputUsage, type OutputEstimate } from "./output-storage.ts";
import { pruneSessionHistory, sessionExpired } from "./session-retention.ts";

export interface OutputSpec {
  path: string;
  required: boolean;
}
export interface OperationOutput extends OutputSpec {
  settledAt?: number;
  estimatedBytes?: number | null;
  reservedBytes?: number;
  id: string;
  state: "pending" | "staged" | "ready" | "missing" | "failed";
  stagedAt: number | null;
  readyAt: number | null;
  size: number | null;
  sha256: string | null;
  reason?:
    | "file_missing"
    | "file_transport_unavailable"
    | "not_started"
    | "capture_unconfirmed"
    | "staging_failed"
    | "storage_full"
    | "file_too_large"
    | "hash_unavailable";
}
export interface OutputBlob {
  project: string;
  operation: string;
  attempt: string;
  output: string;
  base64: string;
}
export type OutputSummary = "none" | "pending" | "ready" | "partial" | "failed";
export function validOutputPath(path: unknown): path is string {
  if (
    typeof path !== "string" ||
    !path ||
    path !== path.trim() ||
    path.startsWith("/") ||
    /^[a-z]:/i.test(path)
  )
    return false;
  if (/[\\*?\x00-\x1f\x7f]/.test(path)) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}
export function validOutputs(outputs: unknown): outputs is OutputSpec[] | undefined {
  if (outputs === undefined) return true;
  if (!Array.isArray(outputs)) return false;
  const paths = new Set<string>();
  return outputs.every((o) => {
    if (!o || !validOutputPath(o.path) || typeof o.required !== "boolean" || paths.has(o.path))
      return false;
    paths.add(o.path);
    return true;
  });
}
export function sameOutputs(a: OutputSpec[] | undefined, b: OutputSpec[] | undefined) {
  const left = a ?? [],
    right = b ?? [];
  if (left.length !== right.length) return false;
  const required = new Map(right.map((o) => [o.path, o.required]));
  return left.every((o) => required.get(o.path) === o.required);
}
export const canCaptureOutputs = (r: Pick<Resource, "collector">) => r.collector === "runner";
export function buildOutputArchive(run: Run) {
  const before = run.workspaceBefore ?? filesAtOperation(run);
  const bytes = packageWorkspace(before);
  const base64 = toBase64(bytes);
  const previous = Object.hasOwn(before, "dist/app.zip") ? workspaceBytes(before["dist/app.zip"]) : null;
  const beforeBase64 = previous === null ? null : toBase64(previous);
  return {
    base64,
    size: bytes.length,
    beforeBase64,
    beforeBytes: previous?.length ?? null,
    changed: beforeBase64 !== base64,
  };
}
export function pendingOutputs(
  outputs: OutputSpec[],
  op: string,
  estimates: readonly OutputEstimate[] = [],
): OperationOutput[] {
  return outputs.map((o, i) => ({
    path: o.path,
    required: o.required,
    estimatedBytes: estimates[i]?.estimatedBytes ?? null,
    reservedBytes: o.required ? (estimates[i]?.reservedBytes ?? 0) : 0,
    id: op + "-out-" + (i + 1),
    state: "pending",
    stagedAt: null,
    readyAt: null,
    size: null,
    sha256: null,
  }));
}
export function outputSummary(items: readonly OperationOutput[] = []): OutputSummary {
  if (!items.length) return "none";
  const absent = (o: OperationOutput) => o.state === "missing" || o.state === "failed";
  if (items.some((o) => o.required && absent(o))) return "failed";
  if (items.some((o) => o.state === "pending" || o.state === "staged")) return "pending";
  return items.some(absent) ? "partial" : "ready";
}
function stageFile(
  o: OperationOutput,
  file: WorkspaceFiles[string] | undefined,
  at: number,
  reason?: OperationOutput["reason"],
): { record: OperationOutput; bytes?: string } {
  const record = { ...o, reservedBytes: 0 };
  if (reason) return { record: { ...record, state: "failed", reason, settledAt: at } };
  if (!file) return { record: { ...record, state: "missing", reason: "file_missing", settledAt: at } };
  try {
    const bytes = workspaceBytes(file);
    return {
      record: { ...record, state: "staged", size: bytes.byteLength, stagedAt: at },
      bytes: toBase64(bytes),
    };
  } catch {
    return { record: { ...record, state: "failed", reason: "staging_failed", settledAt: at } };
  }
}

/** Save the actual file versions along with the terminal receipt, before native cleanup can run. */
export function stageDeclaredOutputs(s: Store, run: Run, terminalFiles?: WorkspaceFiles): { store: Store; run: Run } {
  const requested = run.deliveries ?? [];
  if (!requested.length && run.request.task !== "package") return { store: s, run };
  s = pruneSessionHistory(s);
  const prior = s.runs.find(
    (r) => r.id === run.id && r.request.project === run.request.project && r.attempt === run.attempt,
  );
  if (!prior) return { store: s, run };
  const workspaceRetained = Boolean(run.request.instance || run.workspaceSource?.targetKey);
  if (
    workspaceRetained &&
    run.request.task === "package" &&
    run.phase === "succeeded" &&
    !run.generatedFiles &&
    run.supervision?.terminalSource === "ssh_receipt"
  ) {
    // The simulated original command can modify the target directory. Reading its
    // bytes back for delivery still requires a separate verified file transport.
    run = { ...run, generatedFiles: { "dist/app.zip": { base64: buildOutputArchive(run).base64 } } };
  }
  const readable = canCaptureOutputs(run.resource);
  const started = Boolean(run.receipt?.commandId);
  const reason: OperationOutput["reason"] = !readable
    ? "file_transport_unavailable"
    : !started
      ? "not_started"
      : run.manual || run.ended === null
        ? "capture_unconfirmed"
        : undefined;
  const files: WorkspaceFiles = reason ? {} : terminalFiles ?? { ...filesAtOperation(run), ...run.generatedFiles };
  const blobs: OutputBlob[] = [];
  const at = run.confirmedAt ?? s.clock;
  const live = outputUsage(s, run.request.project, run.id);
  let available = live.availableBytes;
  const records = new Map(prior.deliveries?.filter((o) => o.state !== "pending").map((o) => [o.id, o]));
  const requestedFiles = requested
    .filter((o) => !records.has(o.id))
    .map((o) => {
      const file = Object.hasOwn(files, o.path) ? files[o.path] : undefined;
      const size = file ? fileSize(file) : null;
      const guaranteed = o.required && size !== null && size <= (o.reservedBytes ?? 0);
      return { o, file, size, guaranteed, priority: guaranteed ? 0 : o.required ? 1 : 2 };
    })
    .sort((a, b) => a.priority - b.priority);
  for (const { o, file, size, guaranteed } of requestedFiles) {
    let failure: OperationOutput["reason"] = reason;
    if (!failure && size !== null && !guaranteed) {
      if (size > live.maxFileBytes) failure = "file_too_large";
      else if (size > Math.max(0, available)) failure = "storage_full";
    }
    const staged = stageFile(o, file, at, failure);
    if (failure === "storage_full" || failure === "file_too_large") staged.record.size = size;
    if (staged.bytes !== undefined) {
      available -= staged.record.size ?? 0;
      blobs.push({
        project: run.request.project,
        operation: run.id,
        attempt: run.attempt,
        output: o.id,
        base64: staged.bytes,
      });
    }
    records.set(o.id, staged.record);
  }
  const deliveries = requested.map((o) => records.get(o.id)!);
  return {
    store: blobs.length ? { ...s, outputBlobs: [...(s.outputBlobs ?? []), ...blobs] } : s,
    run: {
      ...run,
      ...(run.terminalOutputFiles && {terminalOutputFiles: undefined}),
      ...(!workspaceRetained && { generatedFiles: undefined }),
      ...(requested.length ? { deliveries } : {}),
    },
  };
}

function blobFor(s: Store, run: Run, id: string) {
  return s.outputBlobs?.find(
    (b) =>
      b.project === run.request.project &&
      b.operation === run.id &&
      b.attempt === run.attempt &&
      b.output === id,
  );
}
export async function outputDigest(base64: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", fromBase64(base64));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
export type OutputUpload = Omit<OutputBlob, "base64"> & { base64: string | null };
export function pendingOutputUploads(s: Store): OutputUpload[] {
  return s.runs
    .filter((r) => !sessionExpired(s, r.request.project, r.request.session))
    .flatMap((r) =>
      (r.deliveries ?? [])
        .filter((o) => o.state === "staged")
        .map(
          (o) =>
            blobFor(s, r, o.id) ?? {
              project: r.request.project,
              operation: r.id,
              attempt: r.attempt,
              output: o.id,
              base64: null,
            },
        ),
    );
}
export function finishOutputUpload(s: Store, job: OutputUpload, digest: string | null): Store {
  const r = s.runs.find(
    (r) => r.id === job.operation && r.attempt === job.attempt && r.request.project === job.project,
  );
  const o = r?.deliveries?.find((o) => o.id === job.output);
  if (r && sessionExpired(s, r.request.project, r.request.session)) return s;
  if (!r || o?.state !== "staged" || (blobFor(s, r, o.id)?.base64 ?? null) !== job.base64) return s;
  const ok = Boolean(job.base64 !== null && digest && /^[0-9a-f]{64}$/.test(digest));
  const next: OperationOutput = ok
    ? {
        ...o,
        state: "ready",
        sha256: digest,
        readyAt: Math.max(s.clock, o.stagedAt ?? 0),
        settledAt: s.clock,
        reason: undefined,
      }
    : {
        ...o,
        state: "failed",
        settledAt: o.settledAt ?? s.clock,
        reason: job.base64 === null ? "staging_failed" : "hash_unavailable",
      };
  return {
    ...s,
    runs: s.runs.map((v) =>
      v === r ? { ...r, deliveries: r.deliveries!.map((f) => (f === o ? next : f)) } : v,
    ),
  };
}
export function retryOutputUpload(s: Store, project: string, operation: string, id: string): Store {
  const r = s.runs.find((r) => r.request.project === project && r.id === operation),
    o = r?.deliveries?.find((o) => o.id === id);
  if (r && sessionExpired(s, r.request.project, r.request.session)) return s;
  if (!r || !o || o.state !== "failed" || o.reason !== "hash_unavailable" || !blobFor(s, r, id))
    return s;
  return {
    ...s,
    runs: s.runs.map((v) =>
      v === r
        ? {
            ...r,
            deliveries: r.deliveries!.map((f) =>
              f === o ? { ...f, state: "staged", reason: undefined } : f,
            ),
          }
        : v,
    ),
  };
}
export type ReadOutputResult =
  | { bytes: Uint8Array<ArrayBuffer>; path: string; sha256: string }
  | { error: "credential" | "not_found" | "not_ready" | "integrity" };
export async function readConsoleOutput(
  s: Store,
  project: string,
  operation: string,
  id: string,
): Promise<ReadOutputResult> {
  const r = s.runs.find((r) => r.id === operation && r.request.project === project);
  const o = r?.deliveries?.find((o) => o.id === id);
  if (r && sessionExpired(s, r.request.project, r.request.session)) return { error: "not_found" };
  if (!r || !o) return { error: "not_found" };
  if (o.state !== "ready" || !o.sha256) return { error: "not_ready" };
  const blob = blobFor(s, r, id);
  if (!blob) return { error: "integrity" };
  try {
    if ((await outputDigest(blob.base64)) !== o.sha256) return { error: "integrity" };
    return { bytes: fromBase64(blob.base64), sha256: o.sha256, path: o.path };
  } catch {
    return { error: "integrity" };
  }
}
export async function readProjectOutput(
  s: Store,
  project: string,
  operation: string,
  id: string,
  credential: string,
): Promise<ReadOutputResult> {
  if (
    !credential ||
    !s.projects.find((p) => p.id === project)?.keys.some((k) => k.active && k.id === credential)
  )
    return { error: "credential" };
  return readConsoleOutput(s, project, operation, id);
}
