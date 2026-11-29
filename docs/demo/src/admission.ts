import { cleanLabels, sessionLabels, type Label } from "./labels.ts";
import {
  blocksWorkspace,
  type Backend,
  type Exclusion,
  type Language,
  type Request,
  type Run,
  type Store,
  type Task,
} from "./model.ts";
import { validSubmissionKey } from "./operation-protocol.ts";
import { managerForRequest } from "./infrastructure.ts";
import { observations } from "./request-history.ts";
import { pruneSessionHistory } from "./session-retention.ts";
import { submitWithWait, waitSubmissionIssue, type QueuedCall } from "./workspace-queue.ts";

export type AdmissionError = Exclusion | "conflict";

/** A request that reached the platform but never started. Payloads and credentials stay out of this record. */
export interface RejectedRequest {
  intent?: "dispatch" | "check";
  id: string;
  project: string;
  session: string;
  key: string;
  task?: Task;
  sandbox?: string;
  managerId?: string;
  resourceId?: string;
  backend: Backend;
  language: Language;
  sessionLabels: Label[];
  labels: Label[];
  at: number;
  reason: AdmissionError;
  blockedBy?: string;
}

export interface SubmissionReceipt {
  store: Store;
  run: Run | null;
  queued: QueuedCall | null;
  rejection: RejectedRequest | null;
  error: AdmissionError | null;
}

function authenticated(s: Store, project: string, credential?: string) {
  return (
    !!credential &&
    s.projects.some((p) => p.id === project && p.keys.some((k) => k.active && k.id === credential))
  );
}

const sessionId = (value: string) => (/^[A-Za-z0-9_.-]{1,64}$/.test(value.trim()) ? value.trim() : "");

function recordRejection(
  s: Store,
  q: Request,
  key: string,
  reason: AdmissionError,
  intent: "dispatch" | "check",
): SubmissionReceipt {
  const serial = s.serial + 1;
  const session = sessionId(q.session);
  const grants = s.projects.find((p) => p.id === q.project)?.managerIds ?? [];
  const box = s.instances.find((i) => i.id === q.instance && i.project === q.project);
  const node = s.resources.find((r) => r.id === q.target && grants.includes(r.managerId));
  const managerId = grants.find((id) => id === managerForRequest(s, q));
  const resourceId = box?.resourceId ?? node?.id;
  const blocking =
    box &&
    s.runs.find(
      (r) =>
        r.sandbox === box.id &&
        r.request.project === q.project &&
        blocksWorkspace(r) &&
        (r.phase === "unknown" || reason === "instanceBusy" || reason === "workspaceUncertain"),
    );
  const rejection: RejectedRequest = {
    intent,
    id: "req-" + serial.toString(16).padStart(8, "0"),
    project: q.project,
    session,
    key: validSubmissionKey(key) ? key : "",
    task: q.task ?? "fixture",
    backend: q.backend,
    language: q.language,
    at: s.clock,
    reason,
    ...(box && { sandbox: box.id }),
    ...(resourceId && { resourceId }),
    ...(managerId && { managerId }),
    ...(blocking && { blockedBy: blocking.id }),
    sessionLabels: cleanLabels(q.sessionLabels ?? sessionLabels(s, q.project, session)) ?? [],
    labels: cleanLabels(q.labels ?? []) ?? [],
  };
  return {
    store: pruneSessionHistory({ ...s, serial, rejections: [rejection, ...(s.rejections ?? [])] }),
    run: null,
    queued: null,
    rejection,
    error: reason,
  };
}

export function submitPlatformRequest(
  s: Store,
  q: Request,
  callKey: string,
  workspaceKey: string | undefined,
  wall: number,
): SubmissionReceipt {
  if (!authenticated(s, q.project, q.credential)) {
    return { store: s, run: null, queued: null, rejection: null, error: "credential" };
  }
  s = pruneSessionHistory(s);
  const accepted = submitWithWait(s, q, callKey, workspaceKey, wall);
  if (accepted.run || accepted.queued) {
    return {
      ...accepted,
      run: accepted.run ?? null,
      queued: accepted.queued ?? null,
      rejection: null,
      error: null,
    };
  }
  return recordRejection(accepted.store, q, callKey, accepted.error ?? "invalid", "dispatch");
}

/** A server-side check can issue a rejection receipt. Its success never opens a workspace or runs a call. */
export function checkPlatformRequest(
  s: Store,
  q: Request,
  callKey: string,
  workspaceKey?: string,
): SubmissionReceipt {
  if (!authenticated(s, q.project, q.credential))
    return { store: s, run: null, queued: null, rejection: null, error: "credential" };
  s = pruneSessionHistory(s);
  const issue = waitSubmissionIssue(s, q, callKey, workspaceKey);
  return issue
    ? recordRejection(s, q, callKey, issue, "check")
    : { store: s, run: null, queued: null, rejection: null, error: null };
}

interface KeyRecovery {
  run?: Run;
  queued?: QueuedCall;
  rejections: RejectedRequest[];
  error?: "credential" | "invalidKey";
}

/** Read-only exact lookup, even if the manager is offline or the project has paused dispatch. */
export function recoverByKey(s: Store, project: string, key: string, credential?: string): KeyRecovery {
  if (!authenticated(s, project, credential)) return { error: "credential", rejections: [] };
  if (!validSubmissionKey(key)) return { error: "invalidKey", rejections: [] };
  s = pruneSessionHistory(s);
  const run = s.runs.find((r) => r.request.project === project && r.key === key);
  return {
    run,
    queued: run ? undefined : s.queue?.find((q) => q.request.project === project && q.key === key),
    rejections: (s.rejections ?? []).filter((r) => r.project === project && r.key === key),
  };
}

export interface RecoveryCandidate {
  id: string;
  kind: "operation" | "queue" | "rejection";
  at: number;
  task?: Task;
}

export function recoveryCandidates(
  s: Store,
  project: string,
  session: string,
  credential?: string,
): { items: RecoveryCandidate[]; error?: "credential" | "invalid" } {
  if (!authenticated(s, project, credential)) return { items: [], error: "credential" };
  const target = sessionId(session);
  if (!target) return { items: [], error: "invalid" };
  const items = observations(s, project)
    .filter((e) => e.session === target)
    .map(
      (e): RecoveryCandidate => ({
        id: e.id,
        kind: e.run ? "operation" : e.queue ? "queue" : "rejection",
        at: e.submitted,
        task: e.task,
      }),
    );
  return { items };
}
