import type { OutputEstimate } from "./output-storage.ts";
import { providerObject, providerReachable } from "./provider-ledger.ts";
import type { Label } from "./labels.ts";
import { fileWriteVersion, sharesWorkspace } from "./workspace-source.ts";
import { validRequirements, withEvidenceFloor, type EvidenceRequirement } from "./audit-policy.ts";
import { validNetworkPolicy, withNetworkFloor, type NetworkPolicy } from "./network-policy.ts";
import {
  allocated,
  blocksWorkspace,
  identityIssue,
  metrics,
  placementIssue,
  projectUsage,
  submit,
  workspaceNote,
  type Exclusion,
  type Request,
  type Store,
} from "./model.ts";

export type WorkspaceBinding = {
  managerId: string;
  nodeId: string;
  externalId: string;
  sourceKey: string;
  creationKey: string;
};
export interface QueuedCall {
  outputReservations?: OutputEstimate[];
  id: string;
  key: string;
  sandbox: string;
  request: Request;
  requiredEvidenceAtAcceptance?: EvidenceRequirement[];
  networkAtAcceptance?: NetworkPolicy;
  workspaceKey?: string;
  originalRequest?: Request;
  binding: WorkspaceBinding;
  writeVersion?: string;
  trace: string;
  span: string;
  parentSpan?: string;
  traceFlags?: string;
  sessionLabels: Label[];
  labels: Label[];
  created: number;
  deadline: number;
  finishedAt: number | null;
  state: "waiting" | "dispatched" | "cancelled" | "timedOut" | "blocked";
  blockedBy: string | null;
  error?: Exclusion;
}
export function activeIn(s: Store, project: string, sandbox: string) {
  return s.runs.find(
    (r) =>
      r.request.project === project &&
      blocksWorkspace(r) &&
      sharesWorkspace(s, project, r.sandbox, sandbox, r.workspaceSource?.targetKey),
  );
}
export function pendingIn(s: Store, project: string, sandbox: string) {
  return (s.queue ?? []).filter(
    (w) =>
      w.request.project === project &&
      w.state === "waiting" &&
      sharesWorkspace(s, project, w.sandbox, sandbox),
  );
}
export function bindingFor(s: Store, q: Request): WorkspaceBinding | undefined {
  const box = s.instances.find((i) => i.id === q.instance && i.project === q.project);
  if (!box) return;
  const o = providerObject(s, q.project, box.id);
  if (
    !o ||
    !providerReachable(s, o) ||
    o.state !== "ready" ||
    o.managerId !== box.managerId ||
    o.nodeId !== box.resourceId ||
    o.origin !== box.origin ||
    o.externalId !== box.externalId
  )
    return;
  return {
    managerId: o.managerId,
    nodeId: o.nodeId,
    externalId: o.externalId,
    sourceKey: o.sourceKey,
    creationKey: o.creationKey,
  };
}
function originalBinding(s: Store, w: QueuedCall) {
  const now = bindingFor(s, w.request),
    then = w.binding;
  return (
    now &&
    now.managerId === then.managerId &&
    now.nodeId === then.nodeId &&
    now.externalId === then.externalId &&
    now.sourceKey === then.sourceKey &&
    now.creationKey === then.creationKey
  );
}
// The same reserved workspace is charged once; a reduced quota or node budget may still prohibit dispatch.
export function reservationIssue(s: Store, q: Request): Exclusion | null {
  const box = s.instances.find((i) => i.id === q.instance && i.project === q.project);
  if (!box || box.origin === "attached") return null;
  const project = s.projects.find((p) => p.id === q.project)!;
  const node = s.resources.find((r) => r.id === box.resourceId);
  if (!node) return "instanceUnavailable";
  const total = projectUsage(s, q.project),
    reserved = allocated(s, node.id);
  if (metrics.some((m) => total[m] > project.limit[m])) return "quota";
  return metrics.some((m) => reserved[m] > node.capacity[m]) ? "capacity" : null;
}
export function noteVersion(s: Store, q: Request) {
  return fileWriteVersion(s, q.project, q.instance);
}
export function validWrite(s: Store, q: Request) {
  if (q.task !== "write") return true;
  const box = s.instances.find((i) => i.id === q.instance && i.project === q.project);
  const pre = q.preparedWrite;
  return (
    !!box &&
    !!pre &&
    pre.before === workspaceNote(s, box) &&
    (pre.digest === null || /^[0-9a-f]{64}$/.test(pre.digest))
  );
}

function finish(
  s: Store,
  w: QueuedCall,
  state: Exclude<QueuedCall["state"], "waiting">,
  error?: Exclusion,
  blockedBy = w.blockedBy,
): Store {
  return {
    ...s,
    queue: s.queue!.map((v) =>
      v.id === w.id && v.state === "waiting"
        ? { ...v, state, finishedAt: s.clock, blockedBy, ...(error && { error }) }
        : v,
    ),
  };
}
export function cancelWaiting(s: Store, id: string, project?: string): Store {
  const w = s.queue?.find((v) => v.id === id && (!project || v.request.project === project));
  if (w?.state !== "waiting") return s;
  return finish(s, w, s.clock >= w.deadline ? "timedOut" : "cancelled");
}

export function advanceWorkspaceQueue(s: Store, wall: number): Store {
  let next = s;
  // Append order is transaction order, including calls admitted at the same timestamp.
  for (const w of s.queue ?? []) {
    if (w.state !== "waiting") continue;
    if (w.deadline <= next.clock) {
      next = finish(next, w, "timedOut");
      continue;
    }
    const holder = activeIn(next, w.request.project, w.sandbox);
    if (holder) {
      if (holder.phase === "unknown") next = finish(next, w, "blocked", "workspaceUncertain", holder.id);
      else if (w.blockedBy !== holder.id)
        next = {
          ...next,
          queue: next.queue!.map((v) => (v.id === w.id ? { ...v, blockedBy: holder.id } : v)),
        };
      continue;
    }
    const q = w.request;
    // An older wait record without the accepted policies cannot attest their restrictions.
    if (
      !w.requiredEvidenceAtAcceptance || !validRequirements(w.requiredEvidenceAtAcceptance) ||
      !w.networkAtAcceptance || !validNetworkPolicy(w.networkAtAcceptance)
    ) {
      next = finish(next, w, "blocked", "conflict", null);
      continue;
    }
    const checked = withNetworkFloor(
      withEvidenceFloor(q, w.requiredEvidenceAtAcceptance),
      w.networkAtAcceptance,
    );
    const issue =
      identityIssue(next, q, w.key) ??
      placementIssue(next, checked, false, false, w.id) ??
      reservationIssue(next, q);
    if (issue) {
      next = finish(next, w, "blocked", issue, null);
      continue;
    }
    if (!originalBinding(next, w)) {
      next = finish(next, w, "blocked", "instanceUnavailable", null);
      continue;
    }
    if (q.task === "write" && (w.writeVersion !== noteVersion(next, q) || !validWrite(next, q))) {
      next = finish(next, w, "blocked", "conflict", null);
      continue;
    }
    const dispatched = submit(next, q, w.key, wall, w);
    next = dispatched.run
      ? finish(dispatched.store, w, "dispatched", undefined, null)
      : finish(next, w, "blocked", dispatched.error ?? "invalid", null);
  }
  return next;
}
