import type { Store, Run } from "./model.ts";
import { sourceIdentity, verified, type Placement, type SshTarget } from "./infrastructure.ts";
import { networkAllows, runNetworkPolicy } from "./network-policy.ts";

import { isBackground } from "./request-types.ts";

export interface ProviderCommand {
  content?: string;
  backgroundLog?: string;
  tree?: {parentExitedAt:number|null; exitedAt:number|null};
  listener?: {id:string; port:number; availableAt:number; bindFailed:boolean};
  operationId: string;
  attemptId: string;
  id: string;
  state: "running" | "succeeded" | "failed" | "cancelled";
  startedAt: number;
  exitCode: number | null;
  endedAt: number | null;
  frozenDiff?: string;
}
export interface ProviderObject {
  project: string;
  sandboxId: string;
  managerId: string;
  nodeId: string;
  sourceKey: string;
  creationKey: string;
  externalId: string;
  origin: Placement["origin"];
  state: "booting" | "ready" | "deleted" | "detached";
  createdAt: number;
  readyAt: number | null;
  releasedAt: number | null;
  commands: ProviderCommand[];
  markers: string[];
  sshChannels?: OriginalSshChannel[];
  sshConnectionKey?: string;
}
export interface SshIdentity {
  project: string;
  sandboxId: string;
  managerId: string;
  nodeId: string;
  externalId: string;
  sourceKey: string;
  creationKey: string;
  operationId: string;
  attemptId: string;
  channelId: string;
  connectionKey: string;
}
export function sshConnectionIdentity(target?: SshTarget) {
  return target ? JSON.stringify([target.host, target.credentialRef, target.trustRef]) : "";
}
export interface SshExitReceipt extends SshIdentity {
  exitCode: number;
  output?: string;
  receivedAt: number; // Connector receipt time. SSH exit-status carries no remote wall-clock timestamp.
}
export interface OriginalSshChannel extends SshIdentity {
  openedAt: number;
  visibleOn: number | "late" | null;
  visibilitySetAt: number;
  receipt?: SshExitReceipt;
}
export function sshIdentity(o: ProviderObject, r: Run): SshIdentity {
  return {
    project: o.project,
    sandboxId: o.sandboxId,
    managerId: o.managerId,
    nodeId: o.nodeId,
    externalId: o.externalId,
    sourceKey: o.sourceKey,
    creationKey: o.creationKey,
    operationId: r.id,
    attemptId: r.attempt,
    channelId: "ssh-channel/" + r.attempt,
    connectionKey: o.sshConnectionKey ?? "",
  };
}
export function sameSshIdentity(a: SshIdentity, b: SshIdentity) {
  return (
    a.project === b.project &&
    a.sandboxId === b.sandboxId &&
    a.managerId === b.managerId &&
    a.nodeId === b.nodeId &&
    a.externalId === b.externalId &&
    a.sourceKey === b.sourceKey &&
    a.creationKey === b.creationKey &&
    a.operationId === b.operationId &&
    a.attemptId === b.attemptId &&
    a.channelId === b.channelId &&
    a.connectionKey === b.connectionKey
  );
}
export function originalSshChannel(o: ProviderObject | undefined, run: Run) {
  if (
    !o ||
    run.resource.collector !== "ssh" ||
    !run.supervision?.sshIdentity ||
    o.project !== run.request.project ||
    o.sandboxId !== run.sandbox ||
    o.managerId !== run.resource.managerId ||
    o.nodeId !== run.resource.id ||
    o.externalId !== run.resource.externalId ||
    o.origin !== run.resource.origin
  )
    return;
  const expected = sshIdentity(o, run);
  if (!sameSshIdentity(run.supervision.sshIdentity, expected)) return;
  return o.sshChannels?.find((c) => sameSshIdentity(c, expected));
}
export function openSshChannel(o: ProviderObject, r: Run, at: number): ProviderObject {
  const identity = sshIdentity(o, r);
  if (o.sshChannels?.some((c) => sameSshIdentity(c, identity))) return o;
  return {
    ...o,
    sshChannels: [
      ...(o.sshChannels ?? []),
      { ...identity, openedAt: at, visibleOn: null, visibilitySetAt: at },
    ],
  };
}
export function captureSshExit(
  o: ProviderObject,
  r: Run,
  exitCode: number,
  at: number,
  output?: string,
): ProviderObject {
  const channel = originalSshChannel(o, r);
  if (
    !channel ||
    channel.receipt ||
    (o.state !== "ready" && o.state !== "detached") ||
    !Number.isInteger(exitCode) ||
    exitCode < 0 ||
    exitCode > 255 ||
    !Number.isFinite(at) ||
    at < channel.openedAt
  )
    return o;
  const receipt: SshExitReceipt = {
    ...sshIdentity(o, r),
    exitCode,
    receivedAt: at,
    ...(output !== undefined && { output }),
  };
  return {
    ...o,
    sshChannels: o.sshChannels!.map((c) =>
      c === channel
        ? {
            ...c,
            receipt,
            ...(o.state === "detached" && { visibleOn: "late" as const, visibilitySetAt: at }),
          }
        : c,
    ),
  };
}
export function providerObject(s: Store, project: string, id: string) {
  return s.providerObjects?.find((o) => o.project === project && o.sandboxId === id);
}
export function inspectProviderObject(s: Store, run: Run) {
  return providerObject(s, run.request.project, run.sandbox);
}
export function storeObject(s: Store, o: ProviderObject): Store {
  const list = s.providerObjects ?? [];
  const index = list.findIndex((v) => v.project === o.project && v.sandboxId === o.sandboxId);
  if (index !== -1 && list[index] === o) return s;
  return {
    ...s,
    providerObjects: index === -1 ? [o, ...list] : list.map((v, i) => (i === index ? o : v)),
  };
}
export function newProviderObject(
  s: Store,
  project: string,
  sandboxId: string,
  placement: Placement,
  nodeId: string,
  key: string,
  at: number,
  sshTarget?: SshTarget,
): ProviderObject {
  const m = s.managers.find((m) => m.id === placement.managerId)!;
  return {
    project,
    sandboxId,
    managerId: m.id,
    nodeId,
    sourceKey: sourceIdentity(m),
    creationKey: key,
    externalId: placement.externalId,
    origin: placement.origin,
    state: "ready",
    createdAt: at,
    readyAt: at,
    releasedAt: null,
    commands: [],
    markers: [],
    ...(sshTarget && { sshConnectionKey: sshConnectionIdentity(sshTarget) }),
  };
}
export function providerReachable(s: Store, o: ProviderObject) {
  const m = s.managers.find((m) => m.id === o.managerId);
  return !!m && verified(m) && sourceIdentity(m) === o.sourceKey;
}
export function registerCommand(o: ProviderObject, run: Run, at: number, bindFailed = false, content?: string): ProviderObject {
  if (
    o.state !== "ready" ||
    run.resource.collector === "ssh" ||
    o.commands.some((c) => c.operationId === run.id && c.attemptId === run.attempt)
  )
    return o;
  const id = (run.request.task === "write" ? "file/" : "cmd/") + run.attempt;
  return {
    ...o,
    commands: [
      ...o.commands,
      {
        operationId: run.id,
        attemptId: run.attempt,
        id,
        state: "running",
        content,
        ...(isBackground(run.request) && { backgroundLog: "" }),
        startedAt: at,
        ...(run.request.task !== "write" && {tree:{parentExitedAt:null,exitedAt:null}}),
        ...(run.service && {listener:{id:run.service.id,port:run.service.port,availableAt:at+1500,bindFailed}}),
        exitCode: null,
        endedAt: null,
      },
    ],
  };
}
export function commandForAttempt(o: ProviderObject | undefined, run: Run) {
  return o?.commands.find((c) => c.operationId === run.id && c.attemptId === run.attempt);
}
export function recordParentExit(o: ProviderObject, run: Run, at: number): ProviderObject {
  const cmd=commandForAttempt(o,run);
  if (!cmd?.tree || cmd.tree.parentExitedAt !== null || cmd.state !== "running") return o;
  return {...o, commands:o.commands.map(c=>c===cmd ? {...c,tree:{...cmd.tree!,parentExitedAt:at}} : c)};
}
export function finishCommand(
  o: ProviderObject,
  run: Run,
  state: "succeeded" | "failed" | "cancelled",
  at: number,
): ProviderObject {
  const cmd = commandForAttempt(o, run);
  if (!cmd || cmd.state !== "running" || o.state !== "ready") return o;
  const exitCode = run.request.task === "write" || state === "cancelled"
    ? null : state === "failed" ? (run.shellResult?.exitCode || 1) : 0;
  const output = cmd.backgroundLog !== undefined && exitCode !== null ? fixtureCommandOutput(run, exitCode) : "";
  const markers =
    state === "succeeded" && run.request.task === "append" ? [...o.markers, run.id] : o.markers;
  const text = (rows: string[]) => rows.map((id) => id + "\n").join("");
  const frozenDiff =
    markers === o.markers || !run.resource.capture.workspaceDiff
      ? undefined
      : JSON.stringify([text(o.markers), text(markers)]);
  return {
    ...o,
    markers,
    commands: o.commands.map((c) =>
      c === cmd
        ? {
            ...c,
            state,
            endedAt: at,
            ...(c.tree && {tree:{parentExitedAt:c.tree.parentExitedAt ?? at,exitedAt:at}}),
            ...(frozenDiff !== undefined ? { frozenDiff } : {}),
            ...(output && { backgroundLog: cmd.backgroundLog + output + "\n" }),
            exitCode,
          }
        : c,
    ),
  };
}
/** Output produced by the demo task on the provider side; a disconnected transport may not deliver it. */
export function fixtureCommandOutput(run: Run, exitCode: number): string {
  const task = run.request.task ?? "fixture";
  if (task === "shell" && run.shellResult) return run.shellResult.stdout;
  if (task === "probeService") return exitCode === 0 ? "HTTP 200" : "Workspace service probe failed";
  if (task === "serve") return "HTTP service process exited";
  if (task === "verify" && run.workspaceCheck)
    return (
      (exitCode === 0 ? "PASS" : "FAIL") + " notes.md · " + run.workspaceCheck.bytes + " UTF-8 bytes"
    );
  if (exitCode !== 0) {
    const denied =
      !networkAllows(runNetworkPolicy(run), "fixtures.example.invalid") &&
      (task === "fixture" || task === "probe");
    return denied
      ? "request blocked by egress policy"
      : "validation failed (exit " + exitCode + ")";
  }
  if (task === "package") return "created dist/app.zip";
  if (task === "append") return "appended " + run.id + " to audit/operations.log";
  if (task === "inspect") return "fixtures/manifest.json\nrevision=" + (run.baseRevision ?? 41);
  if (task === "probe") return "fixtures.example.invalid:443 reachable";
  return (run.baseRevision ?? 41) !== 42
    ? "updated fixtures/manifest.json\n2 checks passed"
    : "fixtures/manifest.json already at revision 42";
}
export function closeProviderObject(o: ProviderObject, at: number): ProviderObject {
  if ((o.state !== "ready" && o.state !== "booting") || o.commands.some((c) => c.state === "running" || c.tree?.exitedAt === null))
    return o;
  // The provider tombstone keeps command identities and effect counts; staged bytes live with the operation.
  const commands = o.commands.map((c) => {
    if (c.frozenDiff === undefined) return c;
    const { frozenDiff, ...receipt } = c;
    return receipt;
  });
  return { ...o, commands, state: o.origin === "created" ? "deleted" : "detached", releasedAt: at };
}
