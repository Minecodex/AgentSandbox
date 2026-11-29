import { estimateOutputStorage } from "./output-storage.ts";
import { prepareWorkspaceCall } from "./control.ts";
import { effectiveRequirements } from "./audit-policy.ts";
import { networkAtAdmission } from "./network-policy.ts";
import { operationContext } from "./operation-protocol.ts";
import {
  defaultWaitTimeout,
  identityIssue,
  matchesSubmission,
  placementIssue,
  submissionMetadata,
  submit,
  type Exclusion,
  type Request,
  type Run,
  type Store,
} from "./model.ts";
import {
  activeIn,
  pendingIn,
  bindingFor,
  reservationIssue,
  noteVersion,
  validWrite,
  type QueuedCall,
  type WorkspaceBinding,
} from "./workspace-waiters.ts";
export { cancelWaiting, advanceWorkspaceQueue, type QueuedCall } from "./workspace-waiters.ts";

export const maxWorkspaceWaiters = 32;
export interface WaitResult {
  store: Store;
  run: Run | null;
  queued: QueuedCall | null;
  error: Exclusion | null;
}
type Plan =
  | { type: "reject"; error: Exclusion }
  | { type: "replay"; run: Run | null; queued: QueuedCall | null }
  | { type: "dispatch"; store: Store; request: Request }
  | {
      type: "enqueue";
      request: Request;
      blockedBy: string;
      uncertain: boolean;
      binding: WorkspaceBinding;
    };

const reject = (error: Exclusion): Plan => ({ type: "reject", error });
function originalSpec(q: Request) {
  const original = structuredClone(q);
  original.session = original.session.trim();
  delete original.preparedWrite;
  return original;
}

function plan(s: Store, q: Request, key: string, workspaceKey?: string): Plan {
  const identity = identityIssue(s, q, key);
  if (identity) return reject(identity);
  if (
    q.instance &&
    workspaceKey !== undefined &&
    !s.instances.some(
      (i) => i.project === q.project && i.id === q.instance && i.createKey === workspaceKey,
    )
  )
    return reject("idempotencyConflict");
  const old = s.queue?.find((w) => w.key === key && w.request.project === q.project);
  if (old) {
    const original =
      q.instance === old.sandbox
        ? old.request
        : !q.instance && old.workspaceKey !== undefined && old.workspaceKey === workspaceKey
          ? old.originalRequest
          : undefined;
    if (!original || !matchesSubmission(original, q)) return reject("idempotencyConflict");
    const run = s.runs.find((r) => r.id === old.id && r.request.project === q.project);
    return { type: "replay", run: run ?? null, queued: run ? null : old };
  }
  const previous = s.runs.find((r) => r.request.project === q.project && r.key === key);
  if (previous?.workspaceOpen && !q.instance) {
    return workspaceKey === previous.workspaceOpen.key &&
      matchesSubmission(previous.workspaceOpen.request, q)
      ? { type: "replay", run: previous, queued: null }
      : reject("idempotencyConflict");
  }
  const prepared =
    workspaceKey === undefined
      ? { store: s, request: q, error: null }
      : prepareWorkspaceCall(s, q, key, workspaceKey);
  if (!prepared.request) return reject(prepared.error!);
  const request = prepared.request,
    working = prepared.store;
  if (previous)
    return matchesSubmission(previous.request, request)
      ? { type: "replay", run: previous, queued: null }
      : reject("idempotencyConflict");
  if (request.instance) {
    const active = activeIn(working, request.project, request.instance);
    const waiters = pendingIn(working, request.project, request.instance);
    if (active || waiters.length) {
      // Being busy may defer the concurrency slot, never identity, capability, ownership or resource checks.
      const issue = placementIssue(working, request, false, true) ?? reservationIssue(working, request);
      if (issue) return reject(issue);
      if ((q.waitTimeoutMs ?? defaultWaitTimeout) === 0) return reject("instanceBusy");
      const binding = bindingFor(working, request);
      if (!binding) return reject("instanceUnavailable");
      if (waiters.length >= maxWorkspaceWaiters && active?.phase !== "unknown")
        return reject("queueFull");
      return {
        type: "enqueue",
        request,
        blockedBy: active?.id ?? waiters[0].id,
        uncertain: active?.phase === "unknown",
        binding,
      };
    }
  }
  const issue = placementIssue(working, request);
  return issue ? reject(issue) : { type: "dispatch", store: working, request };
}

// Preflight intentionally does not require prepared write bytes; the SDK prepares them just before submission.
export function waitSubmissionIssue(
  s: Store,
  q: Request,
  key: string,
  workspaceKey?: string,
): Exclusion | null {
  const p = plan(s, q, key, workspaceKey);
  return p.type === "reject" ? p.error : null;
}

export function submitWithWait(
  s: Store,
  q: Request,
  key: string,
  workspaceKey: string | undefined,
  wall: number,
): WaitResult {
  const p = plan(s, q, key, workspaceKey);
  const failed = (error: Exclusion): WaitResult => ({ store: s, error, run: null, queued: null });
  if (p.type === "reject") return failed(p.error);
  if (p.type === "replay") return { store: s, run: p.run, queued: p.queued, error: null };
  if (p.type === "dispatch") {
    const result = submit(p.store, p.request, key, wall);
    if (!result.run) return failed(result.error ?? "invalid");
    if (workspaceKey !== undefined && !q.instance) {
      const run = { ...result.run, workspaceOpen: { key: workspaceKey, request: originalSpec(q) } };
      return {
        store: { ...result.store, runs: result.store.runs.map((r) => (r === result.run ? run : r)) },
        run,
        queued: null,
        error: null,
      };
    }
    return { store: result.store, run: result.run, queued: null, error: null };
  }
  if (!validWrite(s, p.request)) return failed("conflict");
  const meta = submissionMetadata(s, p.request);
  const project = s.projects.find((v) => v.id === q.project)!;
  const credential = p.request.credential ?? project.keys.find((k) => k.active)?.id;
  const request = { ...meta.request, credential };
  const serial = s.serial + 1,
    created = s.clock;
  const originalRequest = workspaceKey !== undefined && !q.instance ? originalSpec(q) : undefined;
  const node = s.resources.find((r) => r.id === p.binding.nodeId);
  const w: QueuedCall = {
    ...(!p.uncertain && node && request.outputs?.length
      ? { outputReservations: estimateOutputStorage(s, request, node) }
      : {}),
    id: "op-" + serial.toString(16).padStart(8, "0"),
    key,
    sandbox: request.instance!,
    request,
    requiredEvidenceAtAcceptance: effectiveRequirements(project.requiredEvidence, request),
    networkAtAcceptance: networkAtAdmission(s, request),
    ...(originalRequest && { workspaceKey, originalRequest }),
    binding: p.binding,
    ...(request.task === "write" && { writeVersion: noteVersion(s, request) }),
    ...operationContext(q.traceparent),
    sessionLabels: meta.sessionLabels,
    labels: meta.labels,
    created,
    deadline: created + (request.waitTimeoutMs ?? defaultWaitTimeout),
    finishedAt: p.uncertain ? created : null,
    state: p.uncertain ? "blocked" : "waiting",
    blockedBy: p.blockedBy,
    ...(p.uncertain && { error: "workspaceUncertain" as const }),
  };
  return {
    store: { ...s, serial, queue: [...(s.queue ?? []), w], sessions: meta.sessions },
    run: null,
    queued: w,
    error: null,
  };
}
