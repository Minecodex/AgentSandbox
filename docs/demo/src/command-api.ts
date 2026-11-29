import { boundProviderObject, reconcileCancellation, requestCancellation, type Run, type Store } from "./model.ts";
import { commandForAttempt, providerReachable, type ProviderCommand } from "./provider-ledger.ts";
import { projectCanUse, resourceGate } from "./infrastructure.ts";
import { sessionExpired } from "./session-retention.ts";
import type { BackgroundCommandLogs, CommandQuery, CommandStatus } from "./command-types.ts";
import type { Change } from "./control.ts";

function originalCommand(
  s: Store, project: string, sandboxId: string, commandId: string,
): CommandQuery<{ run: Run; cmd: ProviderCommand }> {
  const runs = s.runs.filter((r) => r.request.project === project && r.sandbox === sandboxId);
  const run = commandId && runs.find((r) => r.receipt?.commandId === commandId);
  if (!run) {
    if (runs.some((r) => r.resource.collector === "ssh" && !sessionExpired(s, project, r.request.session)))
      return { error: "commandUnsupported" };
    return { error: "commandNotFound" };
  }
  if (sessionExpired(s, project, run.request.session)) return { error: "commandNotFound" };
  if (run.resource.collector === "ssh" || run.request.task === "write") return { error: "commandUnsupported" };
  const box = s.instances.find((i) => i.project === project && i.id === sandboxId);
  const object = boundProviderObject(s, run);
  const node = s.resources.find((r) => r.id === run.resource.id && r.managerId === run.resource.managerId);
  const owner = s.projects.find((p) => p.id === project);
  if (!owner?.enabled || !projectCanUse(s, project, run.resource.managerId)) return { error: "scope" };
  if (!run.nativeBinding || !node || resourceGate(s, node, run.resource.backend) ||
      !object || object.state !== "ready" || !providerReachable(s, object)) {
    return { error: "commandUnavailable" };
  }
  if (run.request.instance) {
    if (!box || box.phase !== "running" || box.expires <= s.clock ||
        box.resourceId !== object.nodeId || box.managerId !== object.managerId ||
        box.origin !== object.origin || box.externalId !== object.externalId) {
      return { error: "commandUnavailable" };
    }
  } else if (run.expires <= s.clock) {
    return { error: "commandUnavailable" };
  }
  const cmd = commandForAttempt(object, run);
  if (!cmd || cmd.id !== commandId || !cmd.tree || cmd.content === undefined ||
      (cmd.state !== "running" && (cmd.endedAt === null || cmd.tree.exitedAt === null)))
    return { error: "commandUnavailable" };
  return { value: { run, cmd } };
}

export function getCommandStatus(
  s: Store, project: string, sandboxId: string, commandId: string,
): CommandQuery<CommandStatus> {
  const found = originalCommand(s, project, sandboxId, commandId);
  if (!found.value) return { error: found.error };
  const { run, cmd } = found.value;
  return {
    value: {
      id: cmd.id,
      operationId: run.id,
      content: cmd.content!,
      running: cmd.state === "running",
      exitCode: cmd.exitCode,
      startedAt: cmd.startedAt,
      finishedAt: cmd.endedAt,
      ...(cmd.state === "cancelled" && { error: "interrupted" }),
    },
  };
}

export function getBackgroundCommandLogs(
  s: Store, project: string, sandboxId: string, commandId: string, cursor = 0,
): CommandQuery<BackgroundCommandLogs> {
  const found = originalCommand(s, project, sandboxId, commandId);
  if (!found.value) return { error: found.error };
  const log = found.value.cmd.backgroundLog;
  if (log === undefined) return { error: "foregroundLogs" };
  const bytes = new TextEncoder().encode(log);
  const continuation = (i: number) => (bytes[i] & 0xc0) === 0x80;
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > bytes.length || continuation(cursor))
    return { error: "invalidCursor" };
  let end = Math.min(cursor + 4096, bytes.length);
  while (continuation(end)) end--;
  const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(cursor, end));
  return { value: { content, cursor: end, hasMore: end < bytes.length } };
}

export function interruptCommand(s: Store, project: string, sandboxId: string, commandId: string): Change {
  const found = originalCommand(s, project, sandboxId, commandId);
  if (!found.value) return { store: s, error: found.error };
  const { run, cmd } = found.value;
  if (cmd.state !== "running" || run.receipt?.cancel === "requested") return { store: s, id: run.id };
  const next = requestCancellation(s, run.id);
  if (next === s) return { store: s, error: "commandUnavailable" };
  return { store: reconcileCancellation(next, run.id), id: run.id };
}
