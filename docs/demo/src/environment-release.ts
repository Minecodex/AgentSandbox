import { awaitsEvidenceStaging, holdsLease, instanceFootprint, requestCancellation, reconcileCancellation, confirmExit, type Instance, type Store } from "./model.ts";
import { closeProviderObject, newProviderObject, providerObject, providerReachable, storeObject } from "./provider-ledger.ts";
import { resourceGate } from "./infrastructure.ts";
import { stopServiceByRun } from "./background-services.ts";
import { isBackground } from "./request-types.ts";
import { expireShellSessions } from "./shell-sessions.ts";
import { pruneSessionHistory } from "./session-retention.ts";
import type { WorkspaceBinding } from "./workspace-waiters.ts";

export interface EnvironmentReleaseIntent {
  requestedAt: number;
  confirmedAt: number | null;
  cause: "expire" | "terminate";
  binding: WorkspaceBinding | null;
  affectedOperations: string[];
  cancelledQueue: string[];
  commandStopConfirmed?: boolean;
}
export interface ReleaseReceipt {
  projectId: string;
  sandboxId: string;
  action: "delete" | "detach";
  state: "pending" | "confirmed";
  requestedAt: number;
  confirmedAt: number | null;
  affectedOperations: string[];
  cancelledQueue: string[];
  pendingOperations: string[];
  commandStopConfirmed: boolean;
  reason: "commands_pending" | "evidence_staging" | "backend_unavailable" | "identity_mismatch" | null;
}
const work = (s: Store, i: Instance) => s.runs.filter(r => r.request.project === i.project && r.sandbox === i.id);
function original(s: Store, i: Instance) {
  const o = providerObject(s, i.project, i.id), b = i.release?.binding;
  return o && b && o.managerId === i.managerId && o.nodeId === i.resourceId && o.origin === i.origin &&
    o.externalId === i.externalId && o.creationKey === (i.createKey ?? "instance/" + i.id) && o.managerId === b.managerId && o.nodeId === b.nodeId &&
    o.externalId === b.externalId && o.sourceKey === b.sourceKey && o.creationKey === b.creationKey ? o : undefined;
}
/** Read-only: a pending receipt never implies process exit, backend deletion or returned capacity. */
export function getEnvironmentRelease(s: Store, project: string, id: string): ReleaseReceipt | null {
  const i = s.instances.find(i => i.id === id && i.project === project);
  if (!i?.release) return null;
  const all = work(s, i), active = all.filter(holdsLease), o = original(s, i);
  const confirmed = i.release.confirmedAt !== null;
  const nativePending = o?.commands.some(c => c.state === "running" || c.tree?.exitedAt === null);
  return {
    projectId: project, sandboxId: id, action: i.origin === "attached" ? "detach" : "delete",
    state: confirmed ? "confirmed" : "pending", requestedAt: i.release.requestedAt, confirmedAt: i.release.confirmedAt,
    affectedOperations: [...i.release.affectedOperations], cancelledQueue: [...i.release.cancelledQueue],
    pendingOperations: active.map(r => r.id),
    commandStopConfirmed: i.release.commandStopConfirmed ?? (!active.length && !nativePending && all.every(r => !i.release!.affectedOperations.includes(r.id) ||
      r.request.task === "write" || r.supervision?.remoteExitConfirmed === true)),
    reason: confirmed ? null : !o ? "identity_mismatch" : !providerReachable(s, o) ? "backend_unavailable" :
      active.length || nativePending ? "commands_pending" : all.some(awaitsEvidenceStaging) ? "evidence_staging" : null,
  };
}
/** One transaction fences new submissions and cancels every undispatched call for this exact box. */
function beginRelease(s: Store, i: Instance, cause: EnvironmentReleaseIntent["cause"]): Store {
  if (i.release) return cause === "terminate" && i.release.cause === "expire" ? {
    ...s,instances:s.instances.map(row => row === i ? {...row,release:{...i.release!,cause}} : row),
  } : s;
  let next = s, o = providerObject(s, i.project, i.id);
  const node = s.resources.find(r => r.id === i.resourceId && r.managerId === i.managerId);
  if (!o && !i.providerTracked && i.externalId && node && !resourceGate(s, node, i.backend)) {
    o = newProviderObject(s, i.project, i.id, i, i.resourceId, i.createKey ?? "instance/" + i.id, s.clock, i.connection);
    next = storeObject(next, o);
  }
  const release: EnvironmentReleaseIntent = {
    requestedAt: s.clock, confirmedAt: null, cause,
    binding: node ? {managerId:i.managerId,nodeId:i.resourceId,externalId:i.externalId,sourceKey:node.sourceKey,creationKey:i.createKey ?? "instance/"+i.id} : null,
    affectedOperations: work(s, i).filter(holdsLease).map(r => r.id),
    cancelledQueue: (s.queue ?? []).filter(w => w.state === "waiting" && w.request.project === i.project && w.sandbox === i.id).map(w => w.id),
  };
  return {...next,
    queue: next.queue?.map(w => release.cancelledQueue.includes(w.id) ? {...w,state:"cancelled",finishedAt:s.clock} : w),
    instances: next.instances.map(row => row.id === i.id && row.project === i.project ? {
      ...row, release, phase:"draining", drainingReservation:{...instanceFootprint(row)},
      history: row.phase === "draining" ? row.history : [...row.history,{at:s.clock,action:"drain"}],
    } : row),
  };
}
/** Durable intent retries the original managed commands after outages; it never dispatches replacement work. */
function progressEnvironmentRelease(s: Store, instance: Instance, cause: EnvironmentReleaseIntent["cause"]): Store {
  if (instance.phase === "terminated") return s;
  let next = beginRelease(s, instance, cause);
  const i = next.instances.find(row => row.id === instance.id && row.project === instance.project)!;
  const effectiveCause = i.release!.cause;
  const o = original(next, i);
  if (o) for (const old of work(next, i).filter(holdsLease)) {
    let r = next.runs.find(r => r.id === old.id)!;
    if (r.receipt?.cancel === "requested") {
      if (instance.release) next = reconcileCancellation(next, r.id);
    }
    else {
      // Ordinary foreground work retains its existing TTL drain behavior; explicit kill interrupts it.
      if (effectiveCause === "expire" && !isBackground(r.request) && r.request.scenario !== "residualChild" && r.phase !== "unknown") continue;
      if (r.phase === "unknown") next = confirmExit(next, r.id, "failed");
      r = next.runs.find(r => r.id === old.id)!;
      if (holdsLease(r)) next = r.service ? stopServiceByRun(next, r, effectiveCause === "expire" ? "workspace_ttl" : "operator") :
        requestCancellation(next, r.id, effectiveCause === "expire" ? "workspace_ttl" : "operator");
    }
  }
  const current = original(next, i);
  if (!work(next, i).some(r => holdsLease(r) || awaitsEvidenceStaging(r)) && current && providerReachable(next, current)) {
    const closed = closeProviderObject(current, next.clock);
    next = storeObject(next, closed);
    if (closed.state === (i.origin === "attached" ? "detached" : "deleted")) {
      const commandStopConfirmed = getEnvironmentRelease(next,i.project,i.id)!.commandStopConfirmed;
      next = {...next,instances:next.instances.map(row => row.id === i.id && row.project === i.project ? {
        ...row, phase:"terminated", release:{...row.release!,confirmedAt:closed.releasedAt ?? next.clock,commandStopConfirmed},
        history:[...row.history,{at:next.clock,action:i.origin === "attached" ? "detach" : row.release!.cause}],
      } : row)};
    }
  }
  return expireShellSessions(next);
}

/** Preserve the immediate receipt even when an already-expired history checkpoint is pruned on close. */
export function requestEnvironmentRelease(s: Store, i: Instance, cause: EnvironmentReleaseIntent["cause"]) {
  const next = progressEnvironmentRelease(s,i,cause);
  const receipt = getEnvironmentRelease(next,i.project,i.id);
  return {store:i.retentionHistoryExpired && receipt?.state === "confirmed" ? pruneSessionHistory(next) : next,receipt};
}
export function releaseEnvironment(s: Store, i: Instance, cause: EnvironmentReleaseIntent["cause"]): Store {
  return requestEnvironmentRelease(s,i,cause).store;
}
