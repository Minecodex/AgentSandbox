import type { Label } from "./labels.ts";
import type { Run, Store, Task } from "./model.ts";
import type { QueuedCall } from "./workspace-queue.ts";
import type { RejectedRequest } from "./admission.ts";
import { sessionExpired, rejectionExpired } from "./session-retention.ts";

export interface Observation {
  id: string;
  project: string;
  session: string;
  task?: Task;
  managerId?: string;
  sandbox?: string;
  language?: string;
  labels: Label[];
  sessionLabels: Label[];
  submitted: number;
  run?: Run;
  queue?: QueuedCall;
  rejected?: RejectedRequest;
}

export const sessionKey = (project: string, id: string) => JSON.stringify([project, id]);

export function observations(s: Store, project?: string): Observation[] {
  const calls = new Map<string, Observation>();
  for (const q of s.queue ?? []) {
    const r = q.request;
    if (sessionExpired(s, r.project, r.session)) continue;
    if (project && r.project !== project) continue;
    calls.set(sessionKey(r.project, q.id), {
      id: q.id,
      project: r.project,
      session: r.session,
      task: r.task,
      managerId: r.managerId,
      sandbox: q.sandbox,
      labels: q.labels,
      sessionLabels: q.sessionLabels,
      language: r.language,
      submitted: q.created,
      queue: q,
    });
  }
  for (const run of s.runs) {
    if (project && run.request.project !== project) continue;
    const r = run.request,
      key = sessionKey(r.project, run.id),
      queued = calls.get(key);
    if (sessionExpired(s, r.project, r.session)) continue;
    calls.set(key, {
      id: run.id,
      project: r.project,
      session: r.session,
      task: r.task,
      managerId: run.resource.managerId,
      sandbox: run.sandbox,
      labels: run.labels,
      sessionLabels: run.sessionLabels,
      language: r.language,
      submitted: queued?.submitted ?? run.created,
      queue: queued?.queue,
      run,
    });
  }
  for (const r of s.rejections ?? []) {
    if (rejectionExpired(s, r)) continue;
    if (project && r.project !== project) continue;
    const key = sessionKey(r.project, r.id);
    if (!calls.has(key))
      calls.set(key, {
        id: r.id,
        project: r.project,
        session: r.session,
        task: r.task,
        managerId: r.managerId,
        sandbox: r.sandbox,
        language: r.language,
        labels: r.labels,
        sessionLabels: r.sessionLabels,
        submitted: r.at,
        rejected: r,
      });
  }
  return [...calls.values()].sort((a, b) => b.submitted - a.submitted || a.id.localeCompare(b.id));
}
