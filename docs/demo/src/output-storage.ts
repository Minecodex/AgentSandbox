import type { ProjectRecord, Request, Resource, Store } from "./model.ts";
import type { OutputSpec } from "./operation-outputs.ts";
import {
  defaultWorkspaceFiles,
  filesForInstance,
  freezeWorkspaceSource,
  manifestPath,
  markerPath,
  notePath,
  sharesWorkspace,
  validWorkspaceSource,
  type WorkspaceFile,
  type WorkspaceFiles,
} from "./workspace-source.ts";
import { pruneSessionHistory } from "./session-retention.ts";

export interface OutputStoragePolicy {
  limitBytes: number;
  maxFileBytes: number;
}
export interface CaptureLimits {
  stdoutBytes: number;
  optionalDiffBytes: number;
}
export interface OutputEstimate {
  path: string;
  estimatedBytes: number | null;
  reservedBytes: number;
}
export const defaultOutputStorage: OutputStoragePolicy = {
  limitBytes: 1024 ** 3,
  maxFileBytes: 256 * 1024 ** 2,
};
export const defaultCaptureLimits: CaptureLimits = {
  stdoutBytes: 64 * 1024,
  optionalDiffBytes: 256 * 1024,
};
const encoder = new TextEncoder();

function validBytes(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
export function validOutputStorage(p: OutputStoragePolicy, c: CaptureLimits) {
  return (
    !!p && !!c && [p.limitBytes, p.maxFileBytes, c.stdoutBytes, c.optionalDiffBytes].every(validBytes)
  );
}
export function saveOutputStorage(
  s: Store,
  project: string,
  policy: OutputStoragePolicy,
  capture: CaptureLimits,
) {
  if (!validOutputStorage(policy, capture)) return { store: s, error: "invalidStoragePolicy" as const };
  if (!s.projects.some((p) => p.id === project)) return { store: s, error: "missing" as const };
  const live = pruneSessionHistory(s);
  return {
    store: {
      ...live,
      projects: live.projects.map((p) =>
        p.id === project ? { ...p, outputStorage: { ...policy }, captureLimits: { ...capture } } : p,
      ),
    },
  };
}
export function outputBudget(p?: ProjectRecord) {
  const policy = p?.outputStorage;
  return policy && validBytes(policy.limitBytes) && validBytes(policy.maxFileBytes)
    ? policy
    : defaultOutputStorage;
}
export function captureBudget(p?: ProjectRecord) {
  const policy = p?.captureLimits;
  return policy && validBytes(policy.stdoutBytes) && validBytes(policy.optionalDiffBytes)
    ? policy
    : defaultCaptureLimits;
}

// The object store accounts for raw file bytes. Base64 expansion belongs to this browser fixture.
export function base64Bytes(data: string) {
  const text = /[\t\n\f\r ]/.test(data) ? data.replace(/[\t\n\f\r ]/g, "") : data;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return Math.floor(((text.length - padding) * 3) / 4);
}
export function fileSize(file: WorkspaceFile) {
  return "text" in file ? encoder.encode(file.text).length : base64Bytes(file.base64);
}
export function outputUsage(s: Store, project: string, excludeReservation?: string) {
  const live = pruneSessionHistory(s),
    policy = outputBudget(live.projects.find((p) => p.id === project));
  const usedBytes = (live.outputBlobs ?? []).reduce(
    (sum, b) => sum + (b.project === project ? base64Bytes(b.base64) : 0),
    0,
  );
  const seen = new Set<string>();
  let reservedBytes = 0;
  for (const r of live.runs) {
    if (r.request.project !== project || r.id === excludeReservation) continue;
    seen.add(r.id);
    for (const d of r.deliveries ?? [])
      if (d.state === "pending") reservedBytes += d.reservedBytes ?? 0;
  }
  for (const w of live.queue ?? [])
    if (
      w.request.project === project &&
      w.id !== excludeReservation &&
      !seen.has(w.id) &&
      w.state === "waiting"
    ) {
      for (const d of w.outputReservations ?? []) reservedBytes += d.reservedBytes;
    }
  return {
    usedBytes,
    reservedBytes,
    availableBytes: Math.max(0, policy.limitBytes - usedBytes - reservedBytes),
    ...policy,
  };
}
function knownBytes(q: Request, path: string, files: WorkspaceFiles): number | null {
  const task = q.task ?? "fixture";
  if (task === "write" && path === notePath && typeof q.note === "string")
    return encoder.encode(q.note).length;
  if (changedPath(q) === path) return null;
  return Object.hasOwn(files, path) ? fileSize(files[path]) : null;
}
export function estimatesFromFiles(
  q: Request,
  files: WorkspaceFiles,
  prior: readonly OutputEstimate[] = [],
): OutputEstimate[] {
  return (q.outputs ?? []).map((o: OutputSpec) => {
    const estimatedBytes = knownBytes(q, o.path, files);
    return {
      path: o.path,
      estimatedBytes,
      reservedBytes: o.required
        ? (estimatedBytes ?? prior.find((p) => p.path === o.path)?.reservedBytes ?? 0)
        : 0,
    };
  });
}
function changedPath(q: Request): string | undefined {
  const task = q.task ?? "fixture";
  return task === "fixture"
    ? manifestPath
    : task === "write"
      ? notePath
      : task === "append"
        ? markerPath
        : task === "package"
          ? "dist/app.zip"
          : undefined;
}
export function estimateOutputStorage(
  s: Store,
  q: Request,
  node: Resource,
  promotionId?: string,
): OutputEstimate[] {
  // Runtime-generated files have no final size to look up in the input tree.
  if (q.outputs?.every((o) => o.path === changedPath(q))) return estimatesFromFiles(q, {});
  const box = q.instance
    ? s.instances.find((i) => i.id === q.instance && i.project === q.project)
    : undefined;
  if (q.instance && !box) return [];
  if (!validWorkspaceSource(q.workspaceSource, q.backend)) return [];
  const files = box
    ? filesForInstance(s, box)
    : q.workspaceSource
      ? freezeWorkspaceSource(s, q.workspaceSource, q, node).files
      : defaultWorkspaceFiles();
  const estimates = estimatesFromFiles(q, files);
  if (!q.instance) return estimates;
  const mutable = new Set<string | undefined>();
  for (const r of s.runs)
    if (
      r.request.project === q.project &&
      ["running", "provisioning", "unknown"].includes(r.phase) &&
      sharesWorkspace(s, q.project, r.sandbox, q.instance, r.workspaceSource?.targetKey)
    )
      mutable.add(changedPath(r.request));
  for (const w of s.queue ?? []) {
    if (w.id === promotionId) break;
    if (
      w.state === "waiting" &&
      w.request.project === q.project &&
      sharesWorkspace(s, q.project, w.sandbox, q.instance)
    )
      mutable.add(changedPath(w.request));
  }
  return estimates.map((e) =>
    mutable.has(e.path) && !(q.task === "write" && e.path === notePath)
      ? { ...e, estimatedBytes: null, reservedBytes: 0 }
      : e,
  );
}
export function storageIssue(
  s: Store,
  q: Request,
  node: Resource,
  promotionId?: string,
): "storageFull" | null {
  if (!q.outputs?.some((o) => o.required)) return null;
  const estimates = estimateOutputStorage(s, q, node, promotionId);
  if (!estimates.some((e) => e.reservedBytes > 0)) return null;
  const usage = outputUsage(s, q.project, promotionId);
  const prior = promotionId
    ? (s.queue?.find((w) => w.id === promotionId && w.request.project === q.project)
        ?.outputReservations ?? [])
    : [];
  let protectedBytes = 0,
    additional = 0;
  for (const e of estimates) {
    if (!e.reservedBytes) continue;
    const previous = prior.find((p) => p.path === e.path)?.reservedBytes ?? 0;
    if (e.reservedBytes > usage.maxFileBytes && e.reservedBytes > previous) return "storageFull";
    const guaranteed = Math.min(previous, e.reservedBytes);
    protectedBytes += guaranteed;
    additional += e.reservedBytes - guaranteed;
  }
  return additional > Math.max(0, usage.availableBytes - protectedBytes) ? "storageFull" : null;
}
