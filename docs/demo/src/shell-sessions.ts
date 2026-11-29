import type { Change } from "./control.ts";
import { projectCanUse, resourceGate } from "./infrastructure.ts";
import { holdsLease, reconcileCancellation, requestCancellation, type Exclusion, type Instance, type Request, type Run, type Store } from "./model.ts";
import { commandForAttempt, providerObject, providerReachable, type ProviderObject } from "./provider-ledger.ts";
import { absoluteDirectory, shellFixture } from "./shell-fixture.ts";
import type { ShellSession, ShellSessionView } from "./workspace-features-types.ts";

type ShellQuery = { value: ShellSessionView; error?: undefined } | { error: Exclusion; value?: undefined };
const boxFor = (s: Store, project: string, id: string) => s.instances.find(i => i.project === project && i.id === id);
const findShell = (s: Store, project: string, box: string, id?: string) =>
  s.shellSessions?.find(row => row.id === id && row.project === project && row.sandboxId === box);

function nativeMatches(box: Instance, o?: ProviderObject, session?: ShellSession): o is ProviderObject {
  if (!o || o.state !== "ready" || o.managerId !== box.managerId || o.nodeId !== box.resourceId ||
      o.externalId !== box.externalId || o.origin !== box.origin) return false;
  const old = session?.nativeBinding;
  return !old || (old.externalId === o.externalId && old.nodeId === o.nodeId && old.managerId === o.managerId &&
    old.sourceKey === o.sourceKey && old.creationKey === o.creationKey);
}

export function shellCapabilityIssue(s: Store, box: Instance): Exclusion | null {
  const node = s.resources.find(r => r.id === box.resourceId && r.managerId === box.managerId);
  if (box.backend === "windows" || node?.collector === "ssh" ||
      ((box.backend === "local" || box.backend === "ssh") && /^[A-Za-z]:/.test(node?.settings?.workspace ?? "")) ||
      (box.workspaceSource?.spec.kind === "inPlace" && /^[A-Za-z]:/.test(box.workspaceSource.spec.directory)))
    return "shellUnsupported";
  if (!s.projects.find(p => p.id === box.project)?.enabled || !projectCanUse(s, box.project, box.managerId)) return "scope";
  const object = providerObject(s, box.project, box.id);
  if (box.phase !== "running" || box.expires <= s.clock || !node || resourceGate(s, node, box.backend) ||
      !nativeMatches(box, object) || !providerReachable(s, object)) return "shellUnavailable";
  return null;
}
function publicView(row: ShellSession): ShellSessionView {
  const { id, project, sandboxId, cwd, phase, created, closedAt } = row;
  return { id, project, sandboxId, cwd, phase, created, closedAt };
}
export function getShellSession(s: Store, project: string, sandboxId: string, id: string): ShellQuery {
  const box = boxFor(s, project, sandboxId), shell = findShell(s, project, sandboxId, id);
  if (!box || !shell || shell.phase === "closed") return { error: "shellUnavailable" };
  const issue = shellCapabilityIssue(s, box);
  if (issue) return { error: issue };
  return nativeMatches(box, providerObject(s, project, sandboxId), shell)
    ? { value: publicView(shell) } : { error: "shellUnavailable" };
}
export function listShellSessions(s: Store, project: string, sandboxId: string): ShellSessionView[] {
  const box = boxFor(s, project, sandboxId);
  if (!box || shellCapabilityIssue(s, box)) return [];
  const object = providerObject(s, project, sandboxId);
  return (s.shellSessions ?? []).filter(row => row.project === project && row.sandboxId === sandboxId &&
    row.phase !== "closed" && nativeMatches(box, object, row)).map(publicView);
}
function activity(s: Store, project: string, id: string, action: "shellCreate" | "shellClose"): Store {
  return { ...s, instances: s.instances.map(box => box.id === id && box.project === project ?
    { ...box, history: [...box.history, { at: s.clock, action }] } : box) };
}
export function createShellSession(s: Store, project: string, sandboxId: string, cwd = "/workspace"): Change {
  const box = boxFor(s, project, sandboxId);
  if (!box) return { store: s, error: "shellUnavailable" };
  const issue = shellCapabilityIssue(s, box);
  if (issue) return { store: s, error: issue };
  if (!absoluteDirectory(cwd)) return { store: s, error: "invalidShell" };
  const { managerId, nodeId, externalId, creationKey, sourceKey } = providerObject(s, project, sandboxId)!;
  const serial = s.serial + 1, id = "shell-" + serial.toString(16);
  const shell: ShellSession = {
    id, project, sandboxId, cwd, env: {}, created: s.clock, closedAt: null, phase: "open",
    nativeBinding: { managerId, nodeId, externalId, creationKey, sourceKey },
  };
  return { id, store: { ...activity(s, project, sandboxId, "shellCreate"), serial, shellSessions: [...s.shellSessions ?? [], shell] } };
}
function close(s: Store, row: ShellSession): Store {
  return {
    ...activity(s, row.project, row.sandboxId, "shellClose"),
    shellSessions: s.shellSessions?.map(x => x === row ? { ...x, env: {}, cwd: "", phase: "closed", closedAt: s.clock } : x),
  };
}
function activeShellRun(s: Store, row: ShellSession) {
  return s.runs.find(r => r.request.project === row.project && r.sandbox === row.sandboxId &&
    r.request.task === "shell" && r.request.shellSessionId === row.id && holdsLease(r));
}
export function deleteShellSession(s: Store, project: string, sandboxId: string, id: string): Change {
  const result = getShellSession(s, project, sandboxId, id);
  if (!result.value) return { store: s, error: result.error };
  const shell = findShell(s, project, sandboxId, id)!;
  if (shell.phase === "closing") return { store: s, id };
  const active = activeShellRun(s, shell);
  if (!active) return { id, store: close(s, shell) };
  const next = active.receipt?.cancel === "requested" ? s : requestCancellation(s, active.id);
  if (next.runs.find(r => r.id === active.id)?.receipt?.cancel !== "requested") return { store:s, error:"shellUnavailable" };
  return { id, store: { ...next, shellSessions: next.shellSessions?.map(x => x === shell ? { ...x, phase: "closing" } : x) } };
}
export function shellRequestIssue(s: Store, q: Request): Exclusion | null {
  if (q.task !== "shell") return q.shellSessionId !== undefined || q.shellCommand !== undefined || q.shellCwd !== undefined ? "invalidShell" : null;
  if (q.background) return "shellUnsupported";
  if (!q.instance || !q.shellSessionId || typeof q.shellCommand !== "string" || !q.shellCommand.trim() ||
      (q.shellCwd !== undefined && !absoluteDirectory(q.shellCwd))) return "invalidShell";
  const result = getShellSession(s, q.project, q.instance, q.shellSessionId);
  return result.value?.phase === "open" ? null : result.error ?? "shellUnavailable";
}
export function beginShellRun(s: Store, r: Run): { stdout: string; exitCode: number } {
  const shell = findShell(s, r.request.project, r.sandbox, r.request.shellSessionId);
  if (!shell || shell.phase !== "open") return { stdout: "Shell 会话不可用 / Shell session unavailable", exitCode: 127 };
  const { stdout, exitCode } = shellFixture(shell, r.request.shellCommand!, r.request.shellCwd);
  return { stdout, exitCode };
}
export function finalizeShellRun(s: Store, r: Run): Store {
  if (r.request.task !== "shell" || !r.receipt?.commandId) return s;
  const shell = findShell(s, r.request.project, r.sandbox, r.request.shellSessionId);
  const box = boxFor(s, r.request.project, r.sandbox), object = providerObject(s, r.request.project, r.sandbox);
  if (!box || !shell || shell.phase === "closed" || !nativeMatches(box, object, shell)) return s;
  const cmd = commandForAttempt(object, r);
  if (!cmd || cmd.id !== r.receipt.commandId || cmd.state === "running" || cmd.endedAt === null ||
      !cmd.tree || cmd.tree.exitedAt === null || r.manual) return s;
  if (shell.phase === "closing") return close(s, shell);
  if (r.phase !== "succeeded" || cmd.exitCode !== 0 || r.shellResult?.exitCode !== 0) return s;
  const result = shellFixture(shell, r.request.shellCommand!, r.request.shellCwd);
  return { ...s, shellSessions: s.shellSessions?.map(x => x === shell ? { ...x, ...result.next } : x) };
}
export function expireShellSessions(s: Store): Store {
  let next = s;
  for (const row of s.shellSessions ?? []) {
    const box = boxFor(next, row.project, row.sandboxId);
    if (!box) {
      next = { ...next, shellSessions: next.shellSessions?.filter(x => x !== row) };
    } else if (row.phase !== "closed" && (box.phase === "terminated" ||
        !nativeMatches(box, providerObject(s, row.project, row.sandboxId), row))) {
      next = close(next, row);
    } else if (row.phase !== "closed" && (box.phase === "draining" || box.expires <= s.clock)) {
      const active = activeShellRun(next, row);
      if (!active) next = close(next, row);
      else {
        // Keep the original Shell identity and state until its command stop is confirmed.
        next = {...next,shellSessions:next.shellSessions?.map(x => x.id === row.id && x.project === row.project &&
          x.sandboxId === row.sandboxId ? {...x,phase:"closing"} : x)};
        if (active.receipt?.cancel === "requested") next = reconcileCancellation(next, active.id);
        else next = requestCancellation(next, active.id, box.expires <= s.clock ? "workspace_ttl" : "operator");
      }
    } else if (row.phase === "closing") {
      const active = activeShellRun(next, row);
      if (active?.receipt?.cancel === "requested") next = reconcileCancellation(next, active.id);
    }
  }
  return next;
}
