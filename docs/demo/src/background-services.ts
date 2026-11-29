import {
  boundProviderObject,
  holdsLease,
  replaceRun,
  requestCancellation,
  reconcileCancellation,
  seal,
  type Run,
  type Request,
  type Store,
} from "./model.ts";
import {
  commandForAttempt,
  originalSshChannel,
  providerReachable,
  finishCommand,
  storeObject,
  type ProviderObject,
} from "./provider-ledger.ts";
import { supervisionNow, type CancelCause } from "./execution-supervision.ts";
import { filesAtOperation, filesForInstance, sharesWorkspace } from "./workspace-source.ts";
import type { ManagedService } from "./service-types.ts";
import { isBackground } from "./request-types.ts";

export function getService(s: Store, project: string, id: string) {
  return s.runs.find((r) => r.request.project === project && r.service?.id === id);
}
export function originalService(s: Store, r: Run) {
  const box = s.instances.find((b) => b.id === r.sandbox && b.project === r.request.project);
  const o = boundProviderObject(s, r);
  if (
    !box ||
    !o ||
    o.state !== "ready" ||
    !providerReachable(s, o) ||
    box.managerId !== o.managerId ||
    box.resourceId !== o.nodeId ||
    box.externalId !== o.externalId ||
    box.phase === "terminated"
  )
    return;
  const c = commandForAttempt(o, r);
  if (
    !c ||
    c.id !== r.receipt?.commandId ||
    !c.tree ||
    !c.listener ||
    !r.service ||
    c.listener.id !== r.service.id ||
    c.listener.port !== r.service.port
  )
    return;
  return { o, c, box };
}
// Workspace reconstruction uses native exit order even if receipt delivery is delayed.
function editAtNativeExit(s: Store, r: Run, cutoff: number): Run | undefined {
  if (r.manual) return;
  if (r.phase === "succeeded" && r.ended !== null && r.ended <= cutoff)
    return { ...r, confirmedAt: r.ended };
  if (!holdsLease(r) || !r.nativeBinding || !r.receipt?.commandId) return;
  const command = commandForAttempt(boundProviderObject(s, r), r);
  if (!command || command.id !== r.receipt.commandId || command.state !== "succeeded" ||
      command.endedAt === null || command.endedAt > cutoff ||
      (r.request.task !== "write" && command.tree?.exitedAt !== command.endedAt)) return;
  // This private projection never publishes a platform receipt or changes the writer's state.
  return { ...r, phase: "succeeded", ended: command.endedAt, confirmedAt: command.endedAt };
}

/** Capture declared files at native process exit, independently of when its receipt arrives. */
export function captureBackgroundOutputs(s: Store, run: Run) {
  if (!isBackground(run.request) || !run.deliveries?.length) return undefined;
  const o = boundProviderObject(s, run);
  const box = s.instances.find((i) => i.id === run.sandbox && i.project === run.request.project);
  const command = commandForAttempt(o, run);
  if (!box || !o || !run.nativeBinding || o.externalId !== box.externalId || o.nodeId !== box.resourceId ||
      o.managerId !== box.managerId || !command || command.id !== run.receipt?.commandId ||
      command.endedAt === null) return {};
  const target = box.workspaceSource?.targetKey;
  const edits: Run[] = [];
  for (const other of s.runs) {
    if (other.id === run.id || other.request.project !== box.project) continue;
    if (target ? other.workspaceSource?.targetKey !== target : other.sandbox !== box.id) continue;
    const edit = editAtNativeExit(s, other, command.endedAt);
    if (edit) edits.push(edit);
  }
  const previousFiles = filesForInstance({ ...s, runs: edits }, box);
  const files = filesAtOperation({ ...run, workspaceBefore: previousFiles });
  return Object.fromEntries(
    run.deliveries.filter((d) => Object.hasOwn(files, d.path)).map((d) => [d.path, files[d.path]]),
  );
}
function overlapMarker(s: Store, run: Run, other: Run) {
  if (run.request.task === "write" || other.request.task === "write" ||
      !(isBackground(other.request) || isBackground(run.request))) return;
  const id = other.receipt?.commandId;
  if (!id) return;
  const sameProject = run.request.project === other.request.project;
  const sameWorkspace =
    sameProject && sharesWorkspace(s, run.request.project, other.sandbox, run.sandbox);
  const directory = run.workspaceSource?.physicalDirectoryKey;
  const sameDirectory = directory && directory === other.workspaceSource?.physicalDirectoryKey;
  if (sameWorkspace || sameDirectory) return sameProject ? id : "shared-directory";
}
function executing(s: Store, run: Run) {
  if (!holdsLease(run) || run.phase === "provisioning") return false;
  const object = boundProviderObject(s, run);
  if (run.resource.collector === "ssh") {
    const channel = originalSshChannel(object, run);
    return Boolean(channel && !channel.receipt);
  }
  const cmd = commandForAttempt(object, run);
  return cmd && cmd.id === run.receipt?.commandId && cmd.state === "running";
}
export function concurrentCommands(s: Store, run: Run) {
  const markers = new Set<string>();
  for (const other of s.runs) {
    const marker = overlapMarker(s, run, other);
    if (marker && executing(s, other)) markers.add(marker);
  }
  return [...markers];
}
export function observeCommandStart(s: Store, other: Run) {
  if (!executing(s, other)) return s.runs;
  return s.runs.map((run) => {
    const marker = overlapMarker(s, run, other);
    if (!marker || run.concurrentCommandIds?.includes(marker) || !executing(s, run)) return run;
    return { ...run, concurrentCommandIds: [...(run.concurrentCommandIds ?? []), marker] };
  });
}
export function nativePortBusy(s: Store, o: ProviderObject, port: number) {
  return s.providerObjects?.some(
    (other) =>
      other.state === "ready" &&
      ((other.project === o.project && other.sandboxId === o.sandboxId) ||
        (other.origin === "attached" &&
          o.origin === "attached" &&
          other.externalId.replace(/^[^:]+:\/\//, "").toLowerCase() ===
            o.externalId.replace(/^[^:]+:\/\//, "").toLowerCase())) &&
      other.commands.some(
        (c) => c.state === "running" && c.listener?.port === port && !c.listener.bindFailed,
      ),
  );
}
function servesPath(s: Store, box: Store["instances"][number], path: string) {
  return path === "/" || Object.hasOwn(filesForInstance(s, box), path.slice(1));
}
export function probeDestination(s: Store, q: Request) {
  const service = q.serviceId ? getService(s, q.project, q.serviceId) : undefined;
  const bound = service?.sandbox === q.instance ? service?.service : undefined;
  return { port: q.servicePort ?? bound?.port ?? 8000, path: q.servicePath ?? bound?.readyPath ?? "/" };
}
export function probeService(s: Store, probe: Run) {
  const q = probe.request;
  const run = q.serviceId ? getService(s, q.project, q.serviceId)
    : s.runs.find((r) => r.sandbox === probe.sandbox && r.request.project === q.project &&
      r.service?.port === (q.servicePort ?? 8000) && r.phase === "running" && originalService(s, r)?.c.state === "running");
  if (
    !run?.service ||
    run.sandbox !== probe.sandbox ||
    run.request.scenario === "readinessTimeout" ||
    run.phase !== "running"
  )
    return false;
  const native = originalService(s, run);
  const { port, path } = probeDestination(s, probe.request);
  return (
    !!native &&
    native.c.state === "running" &&
    native.c.tree!.exitedAt === null &&
    !native.c.listener!.bindFailed &&
    native.c.listener!.port === port &&
    native.c.listener!.availableAt <= probe.started + 1500 &&
    servesPath(s, native.box, path)
  );
}
function changed(s: Store, r: Run, patch: Partial<ManagedService>, at: number, phase = r.phase) {
  return replaceRun(s, { ...r, phase, service: { ...r.service!, ...patch } }, at);
}
export function stopServiceByRun(s: Store, r: Run, cause: CancelCause = "operator") {
  if (!r.service || !holdsLease(r) || r.receipt?.cancel === "requested") return s;
  if (originalService(s, r)) {
    const requested = requestCancellation(s, r.id, cause);
    if (requested !== s) return requested;
  }
  if (r.service.stopRequestedAt !== null && r.service.state === "unknown") return s;
  return changed(
    s,
    r,
    { state: "unknown", stopRequestedAt: r.service.stopRequestedAt ?? s.clock },
    s.clock,
    "unknown",
  );
}
export function stopService(s: Store, project: string, id: string) {
  const r = getService(s, project, id);
  return r ? stopServiceByRun(s, r) : s;
}
export function reconcileServiceStop(s: Store, project: string, id: string) {
  const r = getService(s, project, id);
  return r && originalService(s, r) ? reconcileCancellation(s, r.id) : s;
}
export function advanceService(s: Store, r: Run, wall: number) {
  const v = r.service!;
  const at = supervisionNow(s, r, wall);
  const native = originalService(s, r);
  if (!native)
    return v.state === "unknown" && r.phase === "unknown"
      ? s
      : changed(s, r, { state: "unknown" }, at, "unknown");
  const { o, c } = native;
  if (c.state !== "running" && c.tree!.exitedAt !== null) {
    if (c.state === "cancelled" && r.receipt?.cancel === "requested")
      return reconcileCancellation(s, r.id, at);
    const terminal = seal(
      { ...r, service: { ...v, reason: v.reason ?? "process_exit" } },
      c.state,
      false,
      at,
      c.frozenDiff,
      c.endedAt!,
    );
    return replaceRun(s, terminal, at);
  }
  if (v.stopRequestedAt !== null)
    return stopServiceByRun(s, r, r.supervision?.cancelCause ?? "operator");
  const listener = c.listener!;
  if (at >= listener.availableAt && (listener.bindFailed || r.request.scenario === "failure")) {
    const ended = listener.availableAt;
    const reason = listener.bindFailed ? "port_in_use" : "startup_failed";
    const next = storeObject(s, finishCommand(o, r, "failed", ended));
    return replaceRun(
      next,
      seal({ ...r, service: { ...v, reason } }, "failed", false, at, undefined, ended),
      at,
    );
  }
  if (at >= listener.availableAt && c.backgroundLog === "") {
    s = storeObject(s, { ...o, commands: o.commands.map((cmd) => cmd === c
      ? { ...cmd, backgroundLog: "Serving HTTP on port " + listener.port + "\n" } : cmd) });
  }
  const hasResponse = r.request.scenario !== "readinessTimeout" && servesPath(s, native.box, v.readyPath);
  if (hasResponse && at >= listener.availableAt)
    return v.state === "ready" && r.phase === "running"
      ? s
      : changed(s, r, { state: "ready", reason: undefined, readyAt: v.readyAt ?? at }, at, "running");
  if (at >= v.readyDeadlineAt && v.reason !== "readiness_timeout")
    return changed(s, r, { state: "starting", reason: "readiness_timeout" }, at, "running");
  return v.state === "unknown" ? changed(s, r, { state: "starting" }, at, "running") : s;
}
