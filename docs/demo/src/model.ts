import {event, ingest} from "./run-events.ts";
import { commandFor, isBackground, type Request } from "./request-types.ts";
import { metadataSignature, validMetadata } from "./sandbox-metadata.ts";
import { beginShellRun, finalizeShellRun, shellRequestIssue, expireShellSessions } from "./shell-sessions.ts";
export {waterline,traceStatus,gaps,ingest,digestMaterial} from "./run-events.ts";
import {serviceProbeArgs,initialService,serviceIssue,sameServiceSpec,serviceCommandArgs,type ManagedService} from "./service-types.ts";
import {observeCommandStart,captureBackgroundOutputs,originalService,probeDestination,nativePortBusy,advanceService,probeService,concurrentCommands,stopServiceByRun} from "./background-services.ts";
export {getService,stopService,reconcileServiceStop} from "./background-services.ts";
import {
  captureBudget,
  estimatesFromFiles,
  storageIssue,
  type CaptureLimits,
  type OutputStoragePolicy,
} from "./output-storage.ts";
import { limitCapturedEvidence } from "./evidence-limits.ts";
import {
  managerGate,
  projectCanUse,
  resourceGate,
  nodeSupports,
  managerForRequest,
  managerBindingIssue,
  validSshTarget,
  isAttached,
  actualPlacement,
} from "./infrastructure.ts";
import type { Cluster, Manager, ExecutionDefaults, SshTarget, Placement } from "./infrastructure.ts";
import { cleanLabels, sameLabels, sessionLabels as currentLabels } from "./labels.ts";
import type { Label, SessionRecord } from "./labels.ts";
import type { QueuedCall } from "./workspace-waiters.ts";
import { pruneSessionHistory, sessionExpired, sessionRetentionMs } from "./session-retention.ts";
import type { RejectedRequest } from "./admission.ts";
import {
  canCaptureOutputs,
  buildOutputArchive,
  pendingOutputs,
  sameOutputs,
  stageDeclaredOutputs,
  validOutputs,
  type OperationOutput,
  type OutputBlob,
} from "./operation-outputs.ts";
import {
  captureOperationWorkspace,
  defaultWorkspaceFiles,
  filesForInstance,
  freezeWorkspaceSource,
  manifestDiff,
  markerDiff,
  notePath,
  revisionOf,
  sharesWorkspace,
  sourceSignature,
  sourceSpecCopy,
  validWorkspaceSource,
  workspaceSourceIssue,
  workspaceText,
  type FrozenWorkspaceSource,
  type WorkspaceFiles,
} from "./workspace-source.ts";
import { defaultSettings } from "./profiles.ts";
import {
  validRunTimeout,
  supervisionAtDispatch,
  supervisionNow,
  missingSshReceipt,
  inspectSshRecovery,
  sshTerminal,
  trackMissingLegacy,
  type ExecutionSupervision,
  type CancelCause,
} from "./execution-supervision.ts";
import {
  auditForOperation,
  callRequirements,
  captureForOperation,
  effectiveRequirements,
  withEvidenceFloor,
  missingRequirement,
  validRequirements,
  type EvidenceRequirement,
  type RunAudit,
} from "./audit-policy.ts";
export type { EvidenceRequirement, RunAudit } from "./audit-policy.ts";
import {
  expectedSources,
  sealedSources,
  parseTraceparent,
  validSubmissionKey,
  operationContext,
  type EvidenceSource,
  type SourceTails,
  type OperationReceipt,
} from "./operation-protocol.ts";
import {
  newProviderObject,
  providerObject,
  inspectProviderObject,
  storeObject,
  commandForAttempt,
  registerCommand,
  recordParentExit,
  fixtureCommandOutput,
  openSshChannel,
  originalSshChannel,
  captureSshExit,
  sameSshIdentity,
  sshConnectionIdentity,
  type SshExitReceipt,
  finishCommand,
  closeProviderObject,
  providerReachable,
  type ProviderObject,
} from "./provider-ledger.ts";
import { providerLaunchIssue } from "./provider-policy.ts";
import {
  networkAllows,
  networkAtAdmission,
  networkSignature,
  recordNetworkPolicy,
  resolveNetworkPolicy,
  runNetworkPolicy,
  validNetworkPolicy,
  withNetworkFloor,
  type NetworkPolicy,
} from "./network-policy.ts";
export { sourceProgress, parseTraceparent } from "./operation-protocol.ts";
export { inspectProviderObject } from "./provider-ledger.ts";
export type Project = string;
export interface ProjectKey {
  id: string;
  label: string;
  active: boolean;
  issued: number;
}
export interface ProjectRecord {
  outputStorage?: OutputStoragePolicy;
  captureLimits?: CaptureLimits;
  requiredEvidence?: EvidenceRequirement[];
  id: Project;
  name: string;
  owner: string;
  description: string;
  enabled: boolean;
  limit: Quantity;
  parallel: number;
  keys: ProjectKey[];
  managerIds: string[];
  defaults: ExecutionDefaults;
  created: number;
}
export const backends = [
  "local",
  "docker",
  "kubernetes",
  "gvisor",
  "kata",
  "ssh",
  "firecracker",
  "windows",
] as const;
export type Backend = (typeof backends)[number];
export const languages = ["Python", "Go", "Rust", "Node.js"] as const;
export type Language = (typeof languages)[number];
export type Quantity = { cpu: number; memory: number; disk: number };
export type Metric = keyof Quantity;
export type Scenario =
  | "normal"
  | "gap"
  | "disconnect"
  | "failure"
  | "guestBoot"
  | "createLost"
  | "auditOffline"
  | "releaseLag"
  | "captureUnavailable"
  | "recovery"
  | "longRunning" | "residualChild" | "readinessTimeout";
export type Phase = "provisioning" | "running" | "succeeded" | "failed" | "unknown" | "cancelled";
export type ResourceStatus = "ready" | "draining" | "stale" | "pending";
export type TraceStatus = "complete" | "pending" | "gap" | "conflict" | "partial";
export type Sample = Quantity & { at: number };
export interface Resource {
  id: string;
  name: string;
  sourceKey: string;
  profiles: Backend[];
  reportedProfiles?: Backend[];
  managerId: string;
  managerRevision: number;
  backend: Backend;
  address: string;
  collector: "runner" | "ssh";
  capture: { workspaceDiff: boolean; egress: boolean };
  admitted: boolean;
  seen: number | null;
  capacity: Quantity;
  measuredCapacity: Quantity | null;
  samples: Sample[];
  settings?: {
    location: string;
    workspace: string;
    namespace: string;
    runtime: string;
    user: string;
    port: number;
  };
}
export { commandFor, tasks, type Request, type Task } from "./request-types.ts";
export interface Blueprint {
  network?: NetworkPolicy;
  id: string;
  project: Project;
  name: string;
  revision: number;
  backend: Backend;
  image: string;
  size: Quantity;
  ttl: number;
  hosts: string[];
  ports: number[];
  created: number;
}
export type InstancePhase = "running" | "paused" | "draining" | "terminated";
export interface Instance extends Placement {
  release?: import("./environment-release.ts").EnvironmentReleaseIntent;
  metadata?: import("./workspace-features-types.ts").SandboxMetadata;
  network?: NetworkPolicy;
  retentionHistoryExpired?: boolean;
  historySession?: string;
  checkpointRuns?: string[];
  checkpointNoteVersion?: string;
  workspaceSource?: FrozenWorkspaceSource;
  initialFiles?: WorkspaceFiles;
  providerTracked?: boolean;
  createKey?: string;
  createSignature?: string;
  id: string;
  name: string;
  project: Project;
  resourceId: string;
  connection?: SshTarget;
  resourceName: string;
  backend: Backend;
  phase: InstancePhase;
  drainingReservation?: Quantity;
  size: Quantity;
  templateId: string;
  templateName: string;
  templateVersion: number;
  image: string;
  hosts: string[];
  ports: number[];
  sourceSnapshot: string;
  baseRevision: number;
  baseNote: string;
  created: number;
  expires: number;
  history: Array<{
    at: number;
    action:
      | "attach"
      | "detach"
      | "create"
      | "restore"
      | "pause"
      | "resume"
      | "renew"
      | "terminate"
      | "expire"
      | "drain"
      | "network"
      | "metadata"
      | "shellCreate"
      | "shellClose";
  }>;
}
export interface Snapshot {
  network?: NetworkPolicy;
  historySessions?: string[];
  workspaceSource?: FrozenWorkspaceSource;
  workspaceFiles?: WorkspaceFiles;
  backend: Backend;
  image: string;
  id: string;
  name: string;
  project: Project;
  source: string;
  created: number;
  revision: number;
  templateId: string;
  size: Quantity;
  hosts: string[];
  ports: number[];
  note: string;
}
export type EventKind = "placement" | "command" | "fileRequest" | "file" | "network" | "output" | "exit";
export interface Evidence {
  previewOriginalBytes?: number;
  binaryChange?: { beforeBytes: number | null; afterBytes: number };
  source?: EvidenceSource;
  sourceSeq?: number;
  id: string;
  project: Project;
  trace: string;
  span: string;
  operation: string;
  attempt: string;
  seq: number;
  kind: EventKind;
  time: number;
  value: string;
  digest?: string;
  decision?: "allow" | "deny";
}
export interface DiffMaterial {
  firstUnavailableAt?: number;
  bytes: string;
  digest: string;
  status: "freezing" | "staged" | "verified" | "unavailable" | "invalid";
  verifiedAt: number | null;
}
export interface Run {
  sandboxMetadata?: Record<string, string>;
  shellResult?: { stdout: string; exitCode: number };
  service?: ManagedService;
  terminalOutputFiles?: WorkspaceFiles;
  nativeBinding?: {sourceKey:string; creationKey:string};
  concurrentCommandIds?: string[];
  network?: NetworkPolicy;
  evidenceActivityAt?: number;
  captureLimits?: CaptureLimits;
  supervision?: ExecutionSupervision;
  deliveries?: OperationOutput[];
  generatedFiles?: WorkspaceFiles;
  workspaceSource?: FrozenWorkspaceSource;
  workspaceBefore?: WorkspaceFiles;
  queuedAt?: number;
  workspaceOpen?: { key: string; request: Request };
  workspaceCheck?: { bytes: number; passed: boolean };
  audit?: RunAudit;
  receipt?: OperationReceipt;
  sourceTails?: SourceTails;
  parentSpan?: string;
  traceFlags?: string;
  image: string;
  expires: number;
  id: string;
  key: string;
  attempt: string;
  trace: string;
  span: string;
  sandbox: string;
  baseRevision?: number;
  networkPolicy?: string[];
  request: Request;
  resource: Pick<Resource, "id" | "name" | "backend" | "collector" | "capture"> & Placement;
  sessionLabels: Label[];
  labels: Label[];
  phase: Phase;
  created: number;
  started: number;
  ended: number | null;
  confirmedAt: number | null;
  exitCode: number | null;
  finalSeq: number | null;
  outbox: Evidence[];
  received: Evidence[];
  finishAt: number;
  publishAt: number;
  published: boolean;
  manual: boolean;
  conflict: boolean;
  lastArrival: number | null;
  material: DiffMaterial | null;
}
export interface Store {
  shellSessions?: import("./workspace-features-types.ts").ShellSession[];
  directoryCheckpoints?: import("./workspace-source.ts").DirectoryCheckpoint[];
  pendingNativeReleases?: import("./session-retention.ts").NativeReservation[];
  outputBlobs?: OutputBlob[];
  queue?: QueuedCall[];
  rejections?: RejectedRequest[];
  lastTickWall?: number;
  version: 4;
  clock: number;
  serial: number;
  resources: Resource[];
  runs: Run[];
  projects: ProjectRecord[];
  instances: Instance[];
  templates: Blueprint[];
  snapshots: Snapshot[];
  providerObjects?: ProviderObject[];
  clusters: Cluster[];
  managers: Manager[];
  sessions: SessionRecord[];
}
export const freshFor = 120_000;
export const metrics: Metric[] = ["cpu", "memory", "disk"];
export const backendNames: Record<Backend, string> = {
  local: "Local Shell",
  docker: "Docker",
  kubernetes: "Kubernetes",
  gvisor: "gVisor",
  kata: "Kata",
  ssh: "SSH",
  firecracker: "Firecracker",
  windows: "Windows VM",
};


export function status(r: Resource, clock: number): ResourceStatus {
  if (r.seen === null) return "pending";
  if (clock - r.seen > freshFor) return "stale";
  return r.admitted ? "ready" : "draining";
}
export function moveDemoTime(s: Store, elapsed: number): Store {
  if (elapsed <= 0) return s;
  const clock = s.clock + elapsed;
  let reported = false;
  const resources = s.resources.map((node) => {
    if (
      node.seen === null ||
      clock - node.seen < 30_000 ||
      status(node, s.clock) === "stale" ||
      resourceGate(s, node)
    )
      return node;
    reported = true;
    // A connected reporter renews its heartbeat; utilization samples keep their sampling timestamps.
    return { ...node, seen: clock };
  });
  return { ...s, clock, resources: reported ? resources : s.resources };
}
export function alignWallClock(s: Store, wall: number, precise = false): Store {
  if (!Number.isFinite(wall)) return s;
  if (s.lastTickWall === undefined || !Number.isFinite(s.lastTickWall))
    return { ...s, lastTickWall: wall };
  const elapsed = wall - s.lastTickWall;
  if (elapsed <= 0 || (!precise && elapsed < 1000)) return s;
  return { ...moveDemoTime(s, elapsed), lastTickWall: wall };
}
export function holdsLease(run: Run) {
  return run.phase === "provisioning" || run.phase === "running" || run.phase === "unknown";
}
export function blocksWorkspace(run: Run) {
  return holdsLease(run) && !(isBackground(run.request) && run.receipt?.commandId);
}
export function environmentReserved(run: Run) {
  if (run.request.instance || run.resource.origin === "attached") return false;
  return run.receipt
    ? run.receipt.release === "held" || run.receipt.release === "pending"
    : holdsLease(run);
}
export function instanceFootprint(instance: Instance): Quantity {
  if (instance.origin === "attached" || instance.phase === "terminated")
    return { cpu: 0, memory: 0, disk: 0 };
  if (instance.phase === "draining" && instance.drainingReservation) return instance.drainingReservation;
  if (instance.phase === "paused" && instance.backend === "firecracker")
    return { cpu: 0, memory: 0, disk: instance.size.disk };
  return instance.size;
}
export function workspaceRevision(s: Store, instance: Instance) {
  if (instance.workspaceSource || instance.initialFiles)
    return revisionOf(filesForInstance(s, instance)) ?? instance.baseRevision;
  return s.runs.some(
    (r) =>
      r.sandbox === instance.id &&
      r.phase === "succeeded" &&
      (r.request.task ?? "fixture") === "fixture",
  )
    ? 42
    : instance.baseRevision;
}
export function workspaceNote(s: Store, instance: Instance): string {
  if (instance.workspaceSource || instance.initialFiles)
    return workspaceText(filesForInstance(s, instance), notePath) ?? "";
  const latest = s.runs.find(
    (r) => r.sandbox === instance.id && r.request.task === "write" && r.phase === "succeeded",
  );
  return latest?.request.note ?? instance.baseNote ?? "";
}
export function requestWorkspaceFiles(
  s: Store,
  q: Request,
  workspaceKey?: string,
): WorkspaceFiles | undefined {
  const box = s.instances.find(
    (i) =>
      i.project === q.project &&
      (q.instance ? i.id === q.instance : Boolean(workspaceKey && i.createKey === workspaceKey)),
  );
  if (box) return filesForInstance(s, box);
  if (q.instance || !validWorkspaceSource(q.workspaceSource, q.backend)) return;
  if (!q.workspaceSource) return defaultWorkspaceFiles();
  const node = candidates(s, q, true)[0];
  if (node) return freezeWorkspaceSource(s, q.workspaceSource, q, node).files;
}
export function allocated(store: Store, resourceId: string): Quantity {
  const used = { cpu: 0, memory: 0, disk: 0 };
  for (const hold of store.pendingNativeReleases ?? [])
    if (hold.nodeId === resourceId) for (const m of metrics) used[m] += hold.size[m];
  for (const instance of store.instances) {
    if (instance.resourceId !== resourceId) continue;
    const cost = instanceFootprint(instance);
    for (const m of metrics) used[m] += cost[m];
  }
  for (const run of store.runs) {
    if (run.resource.id !== resourceId || !environmentReserved(run)) continue;
    for (const m of metrics) used[m] += run.request.size[m];
  }
  return used;
}
export function projectUsage(s: Store, project: Project): Quantity {
  const total = { cpu: 0, memory: 0, disk: 0 };
  for (const hold of s.pendingNativeReleases ?? [])
    if (hold.project === project) for (const m of metrics) total[m] += hold.size[m];
  for (const instance of s.instances)
    if (instance.project === project) {
      const used = instanceFootprint(instance);
      for (const m of metrics) total[m] += used[m];
    }
  for (const run of s.runs)
    if (run.request.project === project && environmentReserved(run)) {
      for (const m of metrics) total[m] += run.request.size[m];
    }
  return total;
}
export type Exclusion =
  | ResourceStatus
  | "commandNotFound" | "commandUnavailable" | "commandUnsupported" | "foregroundLogs" | "invalidCursor"
  | "invalidMetadata" | "invalidShell" | "shellUnavailable" | "shellUnsupported"
  | "serviceWorkspace" | "serviceUnsupported" | "invalidService"
  | "sourceInvalid"
  | "sourceTransferUnavailable"
  | "sourceLocked"
  | "scope"
  | "connection"
  | "managerUnavailable"
  | "managerOffline"
  | "managerRuntime"
  | "managerUnverified"
  | "managerDisabled"
  | "managerProbeFailed"
  | "managerRequired"
  | "placementConflict"
  | "invalidNetwork"
  | "networkUnsupported"
  | "resourceRecheck"
  | "labels"
  | "traceparent"
  | "idempotencyConflict"
  | "invalidKey"
  | "invalidOutputs"
  | "storageFull"
  | "invalidStoragePolicy"
  | "outputUnsupported"
  | "scenario"
  | "providerMinimum"
  | "providerShape"
  | "target"
  | "backend"
  | "coverage"
  | "egressCoverage"
  | "fileApiUnavailable"
  | "noManagerGrant"
  | "capacity"
  | "projectDisabled"
  | "quota"
  | "concurrency"
  | "credential"
  | "instanceUnavailable"
  | "instanceBusy"
  | "invalidWait"
  | "invalidRunTimeout"
  | "runTimeoutUnsupported"
  | "queueFull"
  | "workspaceUncertain"
  | "conflict"
  | "invalid";
export function eligibility(
  s: Store,
  r: Resource,
  q: Request,
  provisioning = false,
  waiting = false,
  promotionId?: string,
): Exclusion | null {
  const requested = managerForRequest(s, q);
  const binding = managerBindingIssue(s, q, requested);
  if (binding) return binding;
  if (
    !projectCanUse(s, q.project, r.managerId) ||
    (requested && !projectCanUse(s, q.project, requested))
  )
    return "scope";
  if (requested !== r.managerId) return "target";
  const gate = resourceGate(s, r, q.backend);
  if (gate) return gate;
  const project = s.projects.find((p) => p.id === q.project);
  if (!project?.enabled) return "projectDisabled";
  if (
    !provisioning &&
    !project.keys.some((k) => k.active && (q.credential === undefined || k.id === q.credential))
  )
    return "credential";
  if (q.target && q.target !== r.id) return "target";
  if (!nodeSupports(r, q.backend)) return "backend";
  const box = q.instance
    ? s.instances.find((i) => i.id === q.instance && i.project === q.project)
    : undefined;
  if (!validNetworkPolicy(q.network) || !validNetworkPolicy(project.defaults.network))
    return "invalidNetwork";
  if (
    isAttached(q.backend) &&
    resolveNetworkPolicy(project.defaults.network, recordNetworkPolicy(box), q.network).mode !== "inherit"
  )
    return "networkUnsupported";
  if (!validRunTimeout(q.runTimeoutMs)) return "invalidRunTimeout";
  if (q.runTimeoutMs !== undefined && (q.task === "write" || r.collector === "ssh"))
    return "runTimeoutUnsupported";
  if (!provisioning) {
    const shellError = shellRequestIssue(s, q);
    if (shellError) return shellError;
  }
  if (q.background !== undefined && typeof q.background !== "boolean") return "invalid";
  if (q.background && (q.task === "write" || q.task === "shell")) return "commandUnsupported";
  if (q.background && r.collector === "ssh") return "commandUnsupported";
  if (q.background && !q.instance && !provisioning) return "serviceWorkspace";
  const serviceError = serviceIssue(q,r,provisioning);
  if (serviceError) return serviceError;
  const sourceIssue = workspaceSourceIssue(s, r, q, provisioning || waiting ? undefined : blocksWorkspace);
  if (sourceIssue) return sourceIssue;
  if (q.traceparent && !parseTraceparent(q.traceparent)) return "traceparent";
  if (
    (["createLost", "releaseLag", "recovery"].includes(q.scenario) &&
      (q.instance || isAttached(q.backend))) ||
    (q.scenario === "guestBoot" &&
      (q.instance || !["firecracker", "windows", "kata"].includes(q.backend))) ||
    (q.scenario === "longRunning" && (r.collector === "ssh" || q.task === "write"))
  )
    return "scenario";
  const policyIssue = providerLaunchIssue(s.managers.find((m) => m.id === r.managerId)!, {
    ...q,
    image: q.image ?? project.defaults.image,
  });
  if (policyIssue) return policyIssue;
  if (q.backend === "ssh") {
    const dest = q.instance ? box?.connection : q.connection;
    if (!q.instance && !validSshTarget(dest)) return "connection";
    // A resident runner attests only its own host. A connector can open a plain SSH channel to a different host.
    if (r.collector === "runner" && dest?.host !== r.address) return "target";
  }
  if (!q.instance && !isAttached(q.backend) && !(q.image ?? project.defaults.image).trim())
    return "invalid";
  if (
    !q.instance &&
    (!Number.isInteger(q.ttl ?? project.defaults.ttl) ||
      (q.ttl ?? project.defaults.ttl) < 1 ||
      (q.ttl ?? project.defaults.ttl) > 1440)
  )
    return "invalid";
  const state = status(r, s.clock);
  if (state !== "ready") return state;
  if (!validRequirements(q.requiredEvidence)) return "invalid";
  if (!validOutputs(q.outputs)) return "invalidOutputs";
  if (q.outputs?.some((o) => o.required) && !canCaptureOutputs(r)) return "outputUnsupported";
  const deliveryIssue = storageIssue(s, q, r, promotionId);
  if (deliveryIssue) return deliveryIssue;
  const evidenceIssue = missingRequirement(
    effectiveRequirements(project.requiredEvidence, q),
    captureForOperation(r, q),
  );
  if (evidenceIssue) return evidenceIssue;
  if (q.task === "write" && ((!q.instance && !provisioning) || r.backend === "ssh"))
    return "fileApiUnavailable";
  if (q.task === "write" && (typeof q.note !== "string" || q.note.length > 2000)) return "invalid";
  if (
    (q.sessionLabels !== undefined && !cleanLabels(q.sessionLabels)) ||
    (q.labels !== undefined && !cleanLabels(q.labels))
  )
    return "labels";
  if (
    !/^[A-Za-z0-9_.-]{1,64}$/.test(q.session.trim()) ||
    (!isAttached(q.backend) && !metrics.every((m) => Number.isFinite(q.size[m]) && q.size[m] > 0))
  )
    return "invalid";
  if (
    !provisioning &&
    !waiting &&
    s.runs.filter((run) => run.request.project === q.project && holdsLease(run)).length >=
      project.parallel
  )
    return "concurrency";
  if (q.instance) {
    if (
      !box ||
      box.phase !== "running" ||
      box.expires <= s.clock ||
      box.resourceId !== r.id ||
      (box.providerTracked && providerObject(s, box.project, box.id)?.state !== "ready") ||
      box.managerId !== r.managerId ||
      box.backend !== q.backend ||
      (!isAttached(q.backend) && metrics.some((m) => q.size[m] > box.size[m]))
    )
      return "instanceUnavailable";
    if (
      s.runs.some(
        (run) =>
          run.sandbox === box.id &&
          run.request.project === q.project &&
          run.supervision?.reason === "ssh_retries_exhausted",
      )
    )
      return "instanceUnavailable";
    return !waiting && s.runs.some((run) => run.sandbox === box.id && blocksWorkspace(run))
      ? "instanceBusy"
      : null;
  }
  if (isAttached(q.backend)) return null;
  const occupied = projectUsage(s, q.project);
  if (metrics.some((m) => occupied[m] + q.size[m] > project.limit[m])) return "quota";
  const used = allocated(s, r.id);
  return metrics.some((m) => used[m] + q.size[m] > r.capacity[m]) ? "capacity" : null;
}
export function candidates(
  s: Store,
  q: Request,
  provisioning = false,
  promotionId?: string,
): Resource[] {
  const available = s.resources.filter(
    (r) => eligibility(s, r, q, provisioning, false, promotionId) === null,
  );
  const freeCpu = (r: Resource) => r.capacity.cpu - allocated(s, r.id).cpu;
  return available.sort((a, b) => freeCpu(b) - freeCpu(a) || a.id.localeCompare(b.id));
}
export function placementIssue(
  s: Store,
  q: Request,
  provisioning = false,
  waiting = false,
  promotionId?: string,
): Exclusion | null {
  const p = s.projects.find((v) => v.id === q.project),
    managerId = managerForRequest(s, q);
  if (p && p.managerIds.length === 0) return "noManagerGrant";
  if (!p) return "scope";
  const binding = managerBindingIssue(s, q, managerId);
  if (binding) return binding;
  if (!p.managerIds.includes(managerId)) return "scope";
  if (!p.enabled) return "projectDisabled";
  if (
    !provisioning &&
    !p.keys.some((k) => k.active && (q.credential === undefined || k.id === q.credential))
  )
    return "credential";
  const gate = managerGate(s, managerId, q.backend);
  if (gate) return gate;
  if (q.backend === "ssh" && !q.instance && !validSshTarget(q.connection)) return "connection";
  const target = q.instance
    ? s.instances.find((i) => i.id === q.instance && i.project === q.project)?.resourceId
    : q.target;
  const nodes = s.resources.filter(
    (r) => r.managerId === managerId && nodeSupports(r, q.backend) && (!target || target === r.id),
  );
  const issues = nodes.map((r) => eligibility(s, r, q, provisioning, waiting, promotionId));
  return issues.includes(null)
    ? null
    : (issues.find((e) => e !== "resourceRecheck" && e !== "stale" && e !== "draining") ??
        issues[0] ??
        "target");
}
export function recordDigest(
  store: Store,
  operation: string,
  attempt: string,
  digest: string | null,
): Store {
  const run = store.runs.find((r) => r.id === operation && r.attempt === attempt);
  const fileEvent = run?.received.find((e) => e.kind === "file");
  if (!run?.material || run.material.status !== "staged" || !fileEvent) return store;
  if (sessionExpired(store, run.request.project, run.request.session)) return pruneSessionHistory(store);
  const valid = digest === run.material.digest && digest === fileEvent.digest;
  const material: DiffMaterial = {
    ...run.material,
    status: valid ? "verified" : digest === null ? "unavailable" : "invalid",
    verifiedAt: valid ? store.clock : null,
    ...(!valid && { firstUnavailableAt: run.material.firstUnavailableAt ?? store.clock }),
  };
  const evidenceActivityAt = valid
    ? store.clock
    : Math.max(run.evidenceActivityAt ?? 0, material.firstUnavailableAt ?? 0);
  return replaceRun(store, { ...run, material, evidenceActivityAt });
}
export function defaultRequest(project: Project, resource?: Resource): Request {
  return {
    project,
    backend: resource?.backend ?? "docker",
    target: resource?.id ?? "",
    managerId: resource?.managerId,
    ...(resource?.backend === "ssh"
      ? {
          connection: {
            host: resource.address,
            credentialRef: "vault/demo/ssh",
            trustRef: "trust/demo/ssh",
          },
        }
      : {}),
    session: "fixture-review",
    needsDiff: false,
    language: "Python",
    scenario: "normal",
    size: { cpu: 1, memory: 2, disk: 4 },
  };
}
export const defaultWaitTimeout = 30_000;
export const maximumWaitTimeout = 120_000;
export function matchesSubmission(a: Request, request: Request) {
  return (
    sameServiceSpec(a,request) &&
    isBackground(a) === isBackground(request) &&
    a.shellSessionId === request.shellSessionId &&
    a.shellCommand === request.shellCommand &&
    a.shellCwd === request.shellCwd &&
    metadataSignature(a.metadata) === metadataSignature(request.metadata) &&
    sameOutputs(a.outputs, request.outputs) &&
    sourceSignature(a.workspaceSource) === sourceSignature(request.workspaceSource) &&
    a.session === request.session.trim() &&
    a.runTimeoutMs === request.runTimeoutMs &&
    networkSignature(a.network) === networkSignature(request.network) &&
    (a.waitTimeoutMs ?? defaultWaitTimeout) === (request.waitTimeoutMs ?? defaultWaitTimeout) &&
    a.backend === request.backend &&
    a.target === request.target &&
    a.managerId === request.managerId &&
    a.image === request.image &&
    a.ttl === request.ttl &&
    a.connection?.host === request.connection?.host &&
    a.connection?.credentialRef === request.connection?.credentialRef &&
    a.connection?.trustRef === request.connection?.trustRef &&
    sameLabels(a.sessionLabels, request.sessionLabels) &&
    sameLabels(a.labels ?? [], request.labels ?? []) &&
    a.scenario === request.scenario &&
    JSON.stringify(callRequirements(a)) === JSON.stringify(callRequirements(request)) &&
    a.instance === request.instance &&
    (a.task ?? "fixture") === (request.task ?? "fixture") &&
    (a.task !== "write" || a.note === request.note) &&
    metrics.every((m) => a.size[m] === request.size[m])
  );
}
export function identityIssue(store: Store, request: Request, key: string): Exclusion | null {
  if (!validSubmissionKey(key)) return "invalidKey";
  if (request.metadata !== undefined && !validMetadata(request.metadata)) return "invalidMetadata";
  if (!validRunTimeout(request.runTimeoutMs)) return "invalidRunTimeout";
  if (!validOutputs(request.outputs)) return "invalidOutputs";
  if (!validNetworkPolicy(request.network)) return "invalidNetwork";
  const wait = request.waitTimeoutMs;
  if (wait !== undefined && (!Number.isInteger(wait) || wait < 0 || wait > maximumWaitTimeout))
    return "invalidWait";
  if (!validRequirements(request.requiredEvidence)) return "invalid";
  const p = store.projects.find((v) => v.id === request.project);
  if (
    !p?.keys.some((k) => k.active && (request.credential === undefined || request.credential === k.id))
  )
    return "credential";
  if (!validWorkspaceSource(request.workspaceSource, request.backend)) return "sourceInvalid";
  return request.traceparent && !parseTraceparent(request.traceparent) ? "traceparent" : null;
}
function reservedCallIssue(store: Store, request: Request, key: string): Exclusion | null {
  const old = store.queue?.find(
    (entry) => entry.key === key && entry.request.project === request.project,
  );
  if (old)
    return matchesSubmission(old.request, request)
      ? (old.error ?? "instanceBusy")
      : "idempotencyConflict";
  return request.instance &&
    store.queue?.some(
      (entry) =>
        entry.state === "waiting" &&
        entry.request.project === request.project &&
        sharesWorkspace(store, request.project, entry.sandbox, request.instance),
    )
    ? "instanceBusy"
    : null;
}
export function submissionIssue(store: Store, request: Request, key: string): Exclusion | null {
  const auth = identityIssue(store, request, key);
  if (auth) return auth;
  const previous = store.runs.find((r) => r.request.project === request.project && r.key === key);
  return previous
    ? matchesSubmission(previous.request, request)
      ? null
      : "idempotencyConflict"
    : (reservedCallIssue(store, request, key) ?? placementIssue(store, request));
}
export function submissionMetadata(store: Store, request: Request, at = store.clock) {
  const session = request.session.trim();
  const declared = request.sessionLabels === undefined ? undefined : cleanLabels(request.sessionLabels)!;
  const effective = declared ?? currentLabels(store, request.project, session);
  const labels = cleanLabels(request.labels ?? [])!;
  const snapshot = (data: Label[]) => data.map((l) => ({ ...l }));
  const prior = store.sessions.find((v) => v.project === request.project && v.id === session);
  const lastActivityAt = Math.max(prior?.lastActivityAt ?? 0, at);
  const entry = {
    ...prior,
    project: request.project,
    id: session,
    labels: snapshot(effective),
    lastActivityAt,
    retentionExpiresAt: lastActivityAt + sessionRetentionMs,
  };
  const sessions = !prior
    ? [...store.sessions, entry]
    : declared === undefined && prior.lastActivityAt === lastActivityAt
      ? store.sessions
      : store.sessions.map((v) => (v === prior ? entry : v));
  return {
    sessions,
    sessionLabels: snapshot(effective),
    labels: snapshot(labels),
    request: {
      ...request,
      ...(request.network && { network: resolveNetworkPolicy(request.network) }),
      ...(request.requiredEvidence && { requiredEvidence: [...request.requiredEvidence] }),
      ...(request.metadata && { metadata: { ...request.metadata } }),
      ...(request.service && {service:{...request.service}}),
      ...(request.outputs && { outputs: request.outputs.map((o) => ({ ...o })) }),
      ...(request.connection && { connection: { ...request.connection } }),
      ...(request.preparedWrite && { preparedWrite: { ...request.preparedWrite } }),
      ...(request.workspaceSource && { workspaceSource: sourceSpecCopy(request.workspaceSource) }),
      ...(declared !== undefined && { sessionLabels: snapshot(declared) }),
      session,
      labels: snapshot(labels),
      size: { ...request.size },
    },
  };
}
export function submit(
  store: Store,
  request: Request,
  key: string,
  wall: number,
  promotion?: QueuedCall,
) {
  const auth = identityIssue(store, request, key);
  if (auth) return { store, run: null, error: auth };
  const previous = store.runs.find((r) => r.request.project === request.project && r.key === key);
  if (previous)
    return matchesSubmission(previous.request, request)
      ? { store, run: previous, error: null }
      : { store, run: null, error: "idempotencyConflict" as const };
  if (promotion) {
    const reserved = store.queue?.find((entry) => entry.id === promotion.id);
    const head = store.queue?.find(
      (entry) =>
        entry.state === "waiting" &&
        entry.request.project === request.project &&
        sharesWorkspace(store, request.project, entry.sandbox, request.instance),
    );
    if (
      reserved !== promotion ||
      reserved.state !== "waiting" ||
      reserved.key !== key ||
      reserved.request !== request ||
      reserved.sandbox !== request.instance ||
      head !== reserved
    )
      return { store, run: null, error: "idempotencyConflict" as const };
    if (
      !promotion.requiredEvidenceAtAcceptance ||
      !validRequirements(promotion.requiredEvidenceAtAcceptance) ||
      !promotion.networkAtAcceptance ||
      !validNetworkPolicy(promotion.networkAtAcceptance)
    )
      return { store, run: null, error: "conflict" as const };
  } else {
    const reserved = reservedCallIssue(store, request, key);
    if (reserved) return { store, run: null, error: reserved };
  }
  const identity = store.projects.find((p) => p.id === request.project)!;
  const checked = withNetworkFloor(
    withEvidenceFloor(request, promotion?.requiredEvidenceAtAcceptance),
    promotion?.networkAtAcceptance,
  );
  const selected = candidates(store, checked, false, promotion?.id)[0];
  if (!selected)
    return {
      store,
      run: null,
      error: placementIssue(store, checked, false, false, promotion?.id) ?? "target",
    };
  const n = promotion ? store.serial : store.serial + 1;
  const suffix = n.toString(16).padStart(8, "0");
  const id = promotion?.id ?? "op-" + suffix;
  const instance = store.instances.find(
    (i) => i.id === request.instance && i.project === request.project,
  );
  if (
    request.task === "write" &&
    (!instance ||
      !request.preparedWrite ||
      request.preparedWrite.before !== workspaceNote(store, instance) ||
      (request.preparedWrite.digest !== null && !/^[0-9a-f]{64}$/.test(request.preparedWrite.digest)))
  )
    return { store, run: null, error: "conflict" as const };
  const dispatchAt = promotion ? store.clock : store.clock + 500;
  const created = promotion?.created ?? dispatchAt;
  const metadata = promotion
    ? {
        request: promotion.request,
        sessionLabels: promotion.sessionLabels,
        labels: promotion.labels,
        sessions: store.sessions,
      }
    : submissionMetadata(store, request, created);
  const lost = request.scenario === "createLost" || request.scenario === "recovery",
    booting = request.scenario === "guestBoot",
    waiting = lost || booting;
  const placement = actualPlacement(
    store,
    selected,
    request.backend,
    instance?.id ?? "sbx-" + suffix,
    request.connection,
    instance,
  );
  const capture = captureOperationWorkspace(store, request, selected, instance);
  const estimates = estimatesFromFiles(request, capture.workspaceBefore, promotion?.outputReservations);
  const run: Run = {
    sandboxMetadata: { ...(instance ? instance.metadata : request.metadata) },
    captureLimits: { ...captureBudget(identity) },
    ...(request.outputs?.length ? { deliveries: pendingOutputs(request.outputs, id, estimates) } : {}),
    ...capture,
    ...(request.task === "verify" && {
      workspaceCheck: checkNote(workspaceText(capture.workspaceBefore, notePath) ?? ""),
    }),
    audit: auditForOperation(
      effectiveRequirements(identity.requiredEvidence, checked),
      selected,
      request,
    ),
    id,
    key,
    image:
      instance?.image ?? (isAttached(request.backend) ? "" : (request.image ?? identity.defaults.image)),
    expires: instance?.expires ?? created + (request.ttl ?? identity.defaults.ttl) * 60_000,
    attempt: id + "-a1",
    sandbox: instance?.id ?? "sbx-" + suffix,
    baseRevision: revisionOf(capture.workspaceBefore) ?? 41,
    network: networkAtAdmission(store, checked),
    ...(promotion
      ? {
          queuedAt: promotion.created,
          trace: promotion.trace,
          span: promotion.span,
          parentSpan: promotion.parentSpan,
          traceFlags: promotion.traceFlags,
        }
      : operationContext(request.traceparent)),
    request: metadata.request,
    sessionLabels: metadata.sessionLabels,
    labels: metadata.labels,
    resource: {
      ...placement,
      externalId: lost ? "" : placement.externalId,
      id: selected.id,
      name: selected.name,
      backend: request.backend,
      collector: selected.collector,
      capture: captureForOperation(selected, request),
    },
    created,
    started: waiting || promotion ? dispatchAt : dispatchAt + 125,
    ended: null,
    confirmedAt: null,
    exitCode: null,
    phase: waiting ? "provisioning" : "running",
    receipt: {
      placement: lost ? "unconfirmed" : booting ? "guestPending" : "ready",
      objectCreatedAt: lost ? null : created,
      readyAt: waiting ? null : created + 125,
      commandId: null,
      recoveredAt: null,
      release: "held",
      releaseRequestedAt: null,
      releasedAt: null,
      releaseDueAt: null,
      exportState:
        request.scenario === "auditOffline" || request.scenario === "recovery" ? "offline" : "online",
      cancel: "none",
    },
    finalSeq: null,
    finishAt: wall + (request.scenario === "longRunning" ? 60_000 : 1500),
    publishAt: wall + (request.scenario === "longRunning" ? 61_500 : 3000),
    published: false,
    manual: false,
    outbox: [],
    received: [],
    material: null,
    conflict: false,
    lastArrival: null,
  };
  if (request.task === "serve") run.service=initialService(run);
  run.sourceTails = expectedSources(run);
  let object = providerObject(store, request.project, run.sandbox);
  // Existing sessions can predate provider receipts. Only bind the new operation to a known native ID.
  if (!object && instance && (!instance.externalId || instance.providerTracked))
    return { store, run: null, error: "instanceUnavailable" as const };
  object ??= newProviderObject(
    store,
    request.project,
    run.sandbox,
    placement,
    selected.id,
    instance ? "instance/" + instance.id : key,
    created + 125,
    request.backend === "ssh" ? (instance?.connection ?? request.connection) : undefined,
  );
  if (
    object.state !== "ready" ||
    (request.backend === "ssh" &&
      object.sshConnectionKey !== undefined &&
      sshConnectionIdentity(instance?.connection ?? request.connection) !== object.sshConnectionKey) ||
    object.managerId !== selected.managerId ||
    object.nodeId !== selected.id ||
    !providerReachable(store, object)
  )
    return { store, run: null, error: "instanceUnavailable" as const };
  if (request.backend === "ssh" && object.sshConnectionKey === undefined)
    object = {
      ...object,
      sshConnectionKey: sshConnectionIdentity(instance?.connection ?? request.connection),
    };
  if (!instance)
    object = {
      ...object,
      createdAt: created,
      ...(booting ? { state: "booting" as const, readyAt: null } : {}),
    };
  else
    run.receipt = {
      ...run.receipt!,
      objectCreatedAt: object.createdAt ?? null,
      readyAt: object.readyAt,
    };
  if (!waiting) object = startOnProvider(store,run, object, wall);
  const next = storeObject(store, object);
  return {
    store: {
      ...next,
      serial: n,
      clock: run.started,
      sessions: metadata.sessions,
      runs: [run, ...observeCommandStart(next,run)],
    },
    run,
    error: null,
  };
}
// Called only on a fresh, local run object. Idempotent retries never enter this dispatch path.
function startOnProvider(store:Store,run: Run, object: ProviderObject, wall: number): ProviderObject {
  const concurrent = concurrentCommands(store,run);
  if (concurrent.length) run.concurrentCommandIds = concurrent;
  run.nativeBinding={sourceKey:object.sourceKey,creationKey:object.creationKey};
  if (run.request.task === "shell") run.shellResult = beginShellRun(store, run);
  const destination = probeDestination(store, run.request);
  const commandLine = run.request.task === "shell" ? run.request.shellCommand! :
    run.service ? serviceCommandArgs(run.request).join(" ") :
    run.request.task === "probeService" ? serviceProbeArgs(run.request.backend, destination.port, destination.path).join(" ") :
    commandFor(run.request.backend, run.request.task);
  const next =
    run.resource.collector === "ssh"
      ? openSshChannel(object, run, run.started)
      : registerCommand(object, run, run.started, !!(run.service && nativePortBusy(store,object,run.service.port)), commandLine);
  const command = commandForAttempt(next, run);
  run.receipt = { ...run.receipt!, commandId: command?.id ?? null };
  run.supervision = supervisionAtDispatch(
    run,
    next,
    wall,
    run.request.task === "write" ? null : (command?.startedAt ?? null),
  );
  if (run.request.runTimeoutMs !== undefined) {
    run.finishAt = wall + naturalDuration(run);
    run.publishAt = run.finishAt + 1500;
  }

  run.outbox = [event(run, 1, "placement", run.started, object.externalId)];
  run.outbox.push(
    event(
      run,
      2,
      run.request.task === "write" ? "fileRequest" : "command",
      run.started,
      commandLine,
    ),
  );
  return next;
}
export function recoverPlacement(s: Store, id: string, wall: number): Store {
  return resolveProvision(s, id, wall, "lookup");
}
export function confirmGuestReady(s: Store, id: string, wall: number): Store {
  return resolveProvision(s, id, wall, "guest");
}
function resolveProvision(
  store: Store,
  id: string,
  wall: number,
  action: "lookup" | "guest" | "expiry",
): Store {
  const old = store.runs.find((r) => r.id === id);
  if (!old?.receipt || old.phase !== "provisioning") return store;
  const expectsGuest = old.receipt.placement === "guestPending";
  if (action !== "expiry" && (action === "guest") !== expectsGuest) return store;
  let object = inspectProviderObject(store, old);
  if (
    !object ||
    !providerReachable(store, object) ||
    object.creationKey !== old.key ||
    object.managerId !== old.resource.managerId ||
    object.origin !== old.resource.origin ||
    object.nodeId !== old.resource.id ||
    (old.resource.externalId && object.externalId !== old.resource.externalId)
  )
    return store;
  const clocked = alignWallClock(store, wall, true);
  const now = Math.max(clocked.clock + 1, object.readyAt ?? object.createdAt);
  const closed = object.state === "deleted" || object.state === "detached";
  const revoked =
    !!identityIssue(store, old.request, old.key) ||
    !store.projects.find((p) => p.id === old.request.project)?.enabled ||
    !projectCanUse(store, old.request.project, object.managerId) ||
    !!managerGate(store, object.managerId, old.request.backend);
  const node = store.resources.find(
    (r) => r.id === old.resource.id && r.managerId === old.resource.managerId,
  );
  const validNode =
    node &&
    node.sourceKey === object.sourceKey &&
    nodeSupports(node, old.request.backend) &&
    !resourceGate(store, node, old.request.backend);
  const liveCapture = node ? captureForOperation(node, old.request) : old.resource.capture;
  const capture = {
    workspaceDiff: old.resource.capture.workspaceDiff && liveCapture.workspaceDiff,
    egress: old.resource.capture.egress && liveCapture.egress,
  };
  const required = old.audit?.required ?? callRequirements(old.request);
  const dispatchIssue = !validNode
    ? "resourceRecheck"
    : node && old.request.outputs?.some((o) => o.required) && !canCaptureOutputs(node)
      ? "outputUnsupported"
      : missingRequirement(required, capture);
  const stop = closed || old.expires <= now || revoked || Boolean(dispatchIssue);
  let audit = old.audit;
  if (!stop && node && audit) {
    const prior = audit.gaps;
    audit = auditForOperation(required, node, old.request, capture);
    audit.gaps = audit.gaps.map(
      (gap) => prior.find((g) => g.source === gap.source) ?? { ...gap, reason: "unavailable" },
    );
  }
  if (action === "guest" && object.state === "booting" && !stop)
    object = { ...object, state: "ready", readyAt: now };
  if (!stop && object.state !== "ready") return store;
  let run: Run = {
    ...old,
    resource: { ...old.resource, externalId: object.externalId, capture },
    audit,
    started: now,
    phase: "running",
    receipt: {
      ...old.receipt,
      ...(dispatchIssue && { dispatchIssue }),
      placement: object.readyAt === null ? "guestPending" : "ready",
      objectCreatedAt: object.createdAt ?? null,
      readyAt: object.readyAt,
      recoveredAt: expectsGuest ? null : now,
    },
    published: false,
    finishAt: wall + 1500,
    publishAt: wall + 3000,
  };
  run.sourceTails = expectedSources(run);
  if (stop) {
    run.outbox = [event(run, 1, "placement", now, object.externalId)];
    run = seal(run, "cancelled", false, now);
    if (run.receipt) run.receipt.releaseDueAt = 0;
  } else object = startOnProvider(store,run, object, wall);
  const next = storeObject(clocked, object);
  return replaceRun(next, run, now);
}
export function seal(
  run: Run,
  outcome: "succeeded" | "failed" | "cancelled",
  manual = false,
  receiptAt?: number,
  markerBytes?: string,
  nativeEndedAt?: number,
): Run {
  if (!holdsLease(run)) return run;
  const ended =
    nativeEndedAt ??
    (outcome === "cancelled"
      ? Math.max(receiptAt ?? run.started, run.started)
      : run.started +
        (run.request.scenario === "longRunning" ? 60_000 : outcome === "failed" ? 2310 : 3260));
  const exitCode = outcome === "cancelled" ? null : outcome === "failed" ? (run.shellResult?.exitCode || 1) : 0;
  const outbox = [...run.outbox];
  let material: DiffMaterial | null = null;
  const append = (kind: EventKind, time: number, value: string) => {
    const e = event(run, outbox.length + 1, kind, time, value, outbox);
    outbox.push(e);
    return e;
  };
  const task = run.request.task ?? "fixture",
    changed = task === "fixture" && (run.baseRevision ?? 41) !== 42;
  const networkAllowed = networkAllows(runNetworkPolicy(run), "fixtures.example.invalid");
  const archive =
    task === "package" && outcome === "succeeded" && !manual && run.receipt?.commandId
      ? buildOutputArchive(run)
      : undefined;
  if (archive?.changed && run.resource.capture.workspaceDiff) {
    const f = append("file", ended - 30, "dist/app.zip");
    f.binaryChange = { beforeBytes: archive.beforeBytes, afterBytes: archive.size };
    material = {
      bytes: JSON.stringify([archive.beforeBase64, archive.base64]),
      digest: "",
      status: "freezing",
      verifiedAt: null,
    };
  }
  if (
    !manual &&
    outcome !== "cancelled" &&
    run.resource.capture.egress &&
    (task === "fixture" || task === "probe")
  ) {
    append("network", run.started + 515, "fixtures.example.invalid:443").decision = networkAllowed
      ? "allow"
      : "deny";
  }
  if (!manual && outcome === "succeeded" && changed && run.resource.capture.workspaceDiff) {
    const file = append("file", ended - 202, "fixtures/manifest.json");
    material = manifestDiff(run);
    if (material.digest) file.digest = material.digest;
  }
  if (
    task === "write" &&
    outcome === "succeeded" &&
    run.resource.capture.workspaceDiff &&
    run.request.preparedWrite?.digest &&
    run.request.preparedWrite.before !== run.request.note
  ) {
    const e = append("file", ended - 30, "notes.md");
    // A deferred write freezes its applied bytes before the independent hash worker verifies it.
    const digest = run.queuedAt === undefined ? run.request.preparedWrite.digest : "";
    if (digest) e.digest = digest;
    material = {
      bytes: JSON.stringify([run.request.preparedWrite.before, run.request.note]),
      digest,
      status: digest ? "staged" : "freezing",
      verifiedAt: null,
    };
  }
  if (
    task === "append" &&
    outcome === "succeeded" &&
    run.resource.capture.workspaceDiff &&
    markerBytes !== undefined
  ) {
    append("file", ended - 30, "audit/operations.log");
    material = { bytes: markerDiff(run, markerBytes), digest: "", status: "freezing", verifiedAt: null };
  }
  if (!manual && task !== "write" && exitCode !== null)
    append("output", ended - 18, fixtureCommandOutput(run, exitCode));
  const confirmedAt = Math.max(ended, receiptAt ?? ended);
  append(
    "exit",
    manual ? confirmedAt : ended,
    outcome === "cancelled"
      ? "cancelled"
      : task === "write"
        ? exitCode
          ? "ERROR"
          : "OK"
        : String(exitCode),
  );
  return limitCapturedEvidence({
    ...run,
    phase: outcome,
    ...(run.service && { service: { ...run.service, state: outcome === "failed" ? "failed" : "stopped", stoppedAt: ended } }),
    ...(run.supervision && {
      supervision: {
        ...run.supervision,
        terminalSource: run.receipt?.commandId ? "executor" : "policy",
        deadlineReachedAt:
          run.supervision.deadlineReachedAt ??
          (run.supervision.runDeadlineAt !== null &&
          nativeEndedAt !== undefined &&
          nativeEndedAt >= run.supervision.runDeadlineAt
            ? run.supervision.runDeadlineAt
            : null),
        remoteExitConfirmed: !!run.receipt?.commandId && run.request.task !== "write",
        remoteExitCode: run.request.task === "write" ? null : exitCode,
        cancelConfirmedAt:
          outcome === "cancelled" && run.receipt?.commandId
            ? confirmedAt
            : run.supervision.cancelConfirmedAt,
      },
    }),
    ...(archive && { generatedFiles: { "dist/app.zip": { base64: archive.base64 } } }),
    published: false,
    sourceTails: sealedSources(run, outbox),
    ...(run.receipt && {
      receipt: {
        ...run.receipt,
        release: run.request.instance ? "retained" : "pending",
        releaseRequestedAt: run.request.instance ? null : confirmedAt,
        releaseDueAt: run.request.instance ? null : run.finishAt + 650,
        cancel: outcome === "cancelled" ? "confirmed" : run.receipt.cancel,
      },
    }),
    ended: manual ? null : ended,
    confirmedAt,
    exitCode: task === "write" ? null : exitCode,
    outbox,
    finalSeq: outbox.length,
    manual,
    material,
  });
}

function checkNote(note: string) {
  return { bytes: new TextEncoder().encode(note).length, passed: Boolean(note.trim()) };
}
function completionOutcome(run: Run): "failed" | "succeeded" {
  const task = run.request.task ?? "fixture";
  const denied =
    (task === "fixture" || task === "probe") &&
    !networkAllows(runNetworkPolicy(run), "fixtures.example.invalid");
  return run.request.scenario === "failure" ||
    Boolean(run.shellResult?.exitCode) ||
    denied ||
    (task === "verify" && !run.workspaceCheck?.passed)
    ? "failed"
    : "succeeded";
}
function naturalDuration(run: Run) {
  return run.request.scenario === "longRunning"
    ? 60_000
    : completionOutcome(run) === "failed"
      ? 2310
      : 3260;
}
export function replaceRun(s: Store, run: Run, at = s.clock): Store {
  if (sessionExpired(s, run.request.project, run.request.session)) return pruneSessionHistory(s);
  const previousState = s.runs.find((v) => v.id === run.id && v.request.project === run.request.project);
  if (previousState && holdsLease(previousState) && !holdsLease(run)) {
    s = finalizeShellRun(s, run);
    run = { ...run, evidenceActivityAt: Math.max(s.clock, at, run.evidenceActivityAt ?? 0) };
  }
  if ((run.deliveries?.length || run.request.task === "package") && !holdsLease(run)) {
    const previous = s.runs.find((r) => r.id === run.id && r.request.project === run.request.project);
    if (previous && holdsLease(previous)) {
      const result = stageDeclaredOutputs(s, run, run.terminalOutputFiles ?? captureBackgroundOutputs(s,run));
      s = result.store;
      run = result.run;
    }
  }
  let queue = s.queue;
  if (
    run.phase === "unknown" && blocksWorkspace(run) &&
    (run.request.instance || run.workspaceSource?.targetKey) &&
    queue?.some(
      (w) =>
        w.state === "waiting" &&
        w.request.project === run.request.project &&
        sharesWorkspace(s, run.request.project, run.sandbox, w.sandbox, run.workspaceSource?.targetKey),
    )
  ) {
    // Persist the block on the transition, even if a receipt arrives before the next queue sweep.
    const cutoff = Math.max(s.clock, at);
    queue = queue.map((w) => {
      if (
        w.state !== "waiting" ||
        w.request.project !== run.request.project ||
        !sharesWorkspace(s, run.request.project, run.sandbox, w.sandbox, run.workspaceSource?.targetKey)
      )
        return w;
      if (w.deadline <= cutoff) return { ...w, state: "timedOut", finishedAt: cutoff };
      return {
        ...w,
        state: "blocked",
        blockedBy: run.id,
        finishedAt: cutoff,
        error: "workspaceUncertain",
      };
    });
  }
  return {
    ...s,
    ...(queue && { queue }),
    clock: Math.max(s.clock, at),
    runs: s.runs.map((r) => (r.id === run.id ? run : r)),
  };
}
export function freezeMaterial(s: Store, id: string, attempt: string, digest: string | null): Store {
  const run = s.runs.find((r) => r.id === id && r.attempt === attempt);
  if (run?.material?.status !== "freezing") return s;
  const stored = !!digest && /^[0-9a-f]{64}$/.test(digest);
  const material: DiffMaterial = {
    ...run.material,
    ...(!stored && { firstUnavailableAt: run.material.firstUnavailableAt ?? s.clock }),
    digest: stored ? digest : "",
    status: stored ? "staged" : "unavailable",
  };
  const outbox = run.outbox.map((e) => (e.kind === "file" && stored ? { ...e, digest } : e));
  const received = stored
    ? run.received.filter((e) => e.kind !== "file" || e.digest === digest)
    : run.received;
  return replaceRun(s, {
    ...run,
    evidenceActivityAt: stored
      ? s.clock
      : Math.max(run.evidenceActivityAt ?? 0, material.firstUnavailableAt ?? 0),
    outbox,
    material,
    received,
    published: run.published && received.length === run.received.length,
  });
}
export function boundProviderObject(s: Store, run: Run) {
  const o = inspectProviderObject(s, run);
  return o &&
    (!run.nativeBinding || (run.nativeBinding.sourceKey === o.sourceKey && run.nativeBinding.creationKey === o.creationKey)) &&
    (!run.supervision?.sshIdentity || !!originalSshChannel(o, run)) &&
    o.managerId === run.resource.managerId &&
    o.nodeId === run.resource.id &&
    o.origin === run.resource.origin &&
    o.externalId === run.resource.externalId
    ? o
    : undefined;
}
export function awaitsEvidenceStaging(run: Run) {
  const required = run.audit?.required.includes("workspace_diff") ?? run.request.needsDiff;
  return Boolean(
    required &&
      (run.material?.status === "freezing" ||
        (run.material?.status === "unavailable" && !run.material.digest)),
  );
}
function finishSsh(s: Store, r: Run, at: number, receipt?: SshExitReceipt): Store {
  if (!r.supervision || !r.receipt || !holdsLease(r)) return s;
  const journal = [...r.outbox];
  if (receipt?.output !== undefined)
    journal.push(event(r, journal.length + 1, "output", receipt.receivedAt, receipt.output, journal));
  if (receipt) journal.push(event(r, journal.length + 1, "exit", at, String(receipt.exitCode), journal));
  const result = sshTerminal(s, r, at, receipt, journal);
  return replaceRun(result.store, result.run, at);
}
function advanceSshInspection(s: Store, run: Run, wall: number): Store {
  if (run.resource.collector !== "ssh") return s;
  const tracked = trackMissingLegacy(s, run, wall);
  const step = inspectSshRecovery(s, tracked, supervisionNow(s, tracked, wall));
  if (step.receipt || step.exhausted) return finishSsh(s, step.run, step.observedAt!, step.receipt);
  return step.run === run ? s : replaceRun(s, step.run);
}
function finishAtProvider(s: Store, run: Run,wall:number): Store {
  const outcome = run.request.task === "probeService" && !probeService(s,run) ? "failed" : completionOutcome(run);
  const o = boundProviderObject(s, run);
  if (run.resource.collector === "ssh" && run.supervision?.sshIdentity) {
    const at = run.supervision.anchorAt + Math.max(0, run.finishAt - run.supervision.anchorWall);
    const code = outcome === "succeeded" ? 0 : 1;
    const output =
      o && providerReachable(s, o) && run.request.scenario !== "disconnect"
        ? fixtureCommandOutput(run, code)
        : undefined;
    const next = o ? storeObject(s, captureSshExit(o, run, code, at, output)) : s;
    if (run.phase === "unknown") return next;
    const channel = originalSshChannel(inspectProviderObject(next, run), run);
    if (
      run.request.scenario === "disconnect" ||
      !o ||
      !providerReachable(s, o) ||
      !channel?.receipt ||
      !sameSshIdentity(channel, channel.receipt)
    )
      return replaceRun(next, missingSshReceipt(run, at), at);
    return finishSsh(next, run, at, channel.receipt);
  }
  if (
    run.receipt &&
    (!o ||
      o.state !== "ready" ||
      (run.resource.collector !== "ssh" &&
        (!run.receipt.commandId || commandForAttempt(o, run)?.id !== run.receipt.commandId)))
  )
    return run.phase === "unknown" ? s : replaceRun(s, { ...run, phase: "unknown" });
  const ended =
    run.started + (run.request.scenario === "residualChild" ? 8000 : run.request.scenario === "longRunning" ? 60_000 : outcome === "failed" ? 2310 : 3260);
  if (o && run.request.scenario === "residualChild" && run.receipt?.cancel !== "requested") {
    const cmd=commandForAttempt(o,run);
    if (cmd?.tree && cmd.state === "running" && supervisionNow(s,run,wall) < run.started + 8000) {
      const updated = recordParentExit(o,run,run.started+1500);
      return replaceRun(storeObject(s,updated),{...run,finishAt:run.supervision!.anchorWall+8000});
    }
  }
  const after = o ? finishCommand(o, run, outcome, ended) : undefined,
    next = after ? storeObject(s, after) : s;
  const actual = commandForAttempt(after, run);
  const disconnected = run.phase === "unknown" || run.request.scenario === "disconnect" || (o && !providerReachable(s, o));
  if (disconnected) {
    // The native worker freezes declared bytes even when the caller misses its exit receipt.
    let frozen = run.terminalOutputFiles;
    let generated = run.generatedFiles;
    const needsOutput = !frozen && isBackground(run.request) && run.deliveries?.length;
    const needsArchive = !generated && run.request.task === "package" && actual?.state === "succeeded";
    if ((needsOutput || needsArchive) && actual && actual.state !== "running") {
      const terminal = seal(run, actual.state, false, ended, actual.frozenDiff, actual.endedAt ?? undefined);
      if (needsArchive) generated = terminal.generatedFiles;
      if (needsOutput) frozen = captureBackgroundOutputs(next, terminal);
    }
    if (run.phase === "unknown" && frozen === run.terminalOutputFiles && generated === run.generatedFiles) return next;
    return replaceRun(next, { ...run, phase: "unknown",
      ...(generated && { generatedFiles: generated }), ...(frozen && { terminalOutputFiles: frozen }) });
  }
  if (actual?.tree && actual.tree.exitedAt === null) return next;
  const observed = actual && actual.state !== "running" ? actual.state : outcome;
  const sealed = seal(
    run,
    observed,
    false,
    actual?.endedAt ?? ended,
    actual?.frozenDiff,
    actual?.endedAt ?? undefined,
  );
  if (sealed.receipt?.release === "pending") sealed.receipt.releaseDueAt = run.finishAt + 650;
  return replaceRun(next, sealed, sealed.confirmedAt ?? s.clock);
}
function progressRelease(s: Store, run: Run, wall: number, manual = false): Store {
  const receipt = run.receipt;
  if (!receipt || receipt.release !== "pending" || awaitsEvidenceStaging(run) || run.request.instance)
    return s;
  if (!manual && (receipt.releaseDueAt === null || wall < receipt.releaseDueAt)) return s;
  const o = boundProviderObject(s, run);
  if (
    !o ||
    !providerReachable(s, o) ||
    o.externalId !== run.resource.externalId ||
    o.managerId !== run.resource.managerId
  )
    return s;
  const at = Math.max(s.clock, receipt.releaseRequestedAt ?? s.clock);
  // A reconciliation observes the provider. Only the release worker changes the native object.
  const actual = manual ? o : closeProviderObject(o, at),
    next = storeObject(s, actual);
  if (actual.state !== (run.resource.origin === "attached" ? "detached" : "deleted")) return next;
  if (!manual && (run.request.scenario === "releaseLag" || run.request.scenario === "recovery"))
    return next;
  return replaceRun(
    next,
    {
      ...run,
      receipt: {
        ...receipt,
        release: actual.state === "deleted" ? "released" : "detached",
        releasedAt: Math.max(at, actual.releasedAt ?? at),
        releaseDueAt: null,
      },
    },
    at,
  );
}
export function reconcileRelease(s: Store, id: string): Store {
  const run = s.runs.find((r) => r.id === id);
  return run ? progressRelease(s, run, 0, true) : s;
}
export function replay(store: Store, id: string): Store {
  const run = store.runs.find((r) => r.id === id);
  if (run && sessionExpired(store, run.request.project, run.request.session))
    return pruneSessionHistory(store);
  if (!run || run.receipt?.exportState === "offline" || run.material?.status === "freezing")
    return store;
  const at = store.clock + 1_000;
  const retryable =
    run.material?.status === "unavailable" && run.material.bytes.length
      ? {
          ...run,
          material: {
            ...run.material,
            status: run.material.digest ? ("staged" as const) : ("freezing" as const),
          },
        }
      : run;
  if (retryable.material?.status === "freezing")
    return replaceRun(store, { ...retryable, published: false }, at);
  const next = ingest(retryable, run.outbox, at);
  return next === run ? store : replaceRun(store, next, at);
}
export function resumeExport(store: Store, id: string): Store {
  const run = store.runs.find((r) => r.id === id);
  if (run && sessionExpired(store, run.request.project, run.request.session))
    return pruneSessionHistory(store);
  if (!run?.receipt || run.receipt.exportState !== "offline") return store;
  const online = { ...run, receipt: { ...run.receipt, exportState: "online" as const } };
  const s = replaceRun(store, online);
  if (run.phase === "provisioning" || run.material?.status === "freezing") return s;
  const loaded = replay(s, id);
  const latest = loaded.runs.find((r) => r.id === id)!;
  return replaceRun(loaded, {
    ...latest,
    published:
      latest.material?.status !== "freezing" && (latest.finalSeq !== null || latest.phase === "unknown"),
  });
}
export function requestCancellation(s: Store, id: string, cause: CancelCause = "operator"): Store {
  const run = s.runs.find((r) => r.id === id);
  if (
    !run?.receipt ||
    (run.phase !== "running" && run.phase !== "unknown") ||
    run.request.task === "write" ||
    (run.service && !originalService(s,run)) ||
    !run.receipt.commandId ||
    run.receipt.cancel !== "none"
  )
    return s;
  const o = boundProviderObject(s, run);
  const cmd = commandForAttempt(o, run);
  if (
    !o ||
    !providerReachable(s, o) ||
    !cmd ||
    cmd.id !== run.receipt.commandId ||
    cmd.state !== "running"
  )
    return s;
  const at = Math.max(s.clock, run.started) + 1;
  const next = storeObject(s, finishCommand(o, run, "cancelled", at));
  const terminalOutputFiles = captureBackgroundOutputs(next,run);
  return replaceRun(
    next,
    {
      ...run,
      ...(terminalOutputFiles && {terminalOutputFiles}),
      ...(run.service && {service:{...run.service,state:"stopping",stopRequestedAt:run.service.stopRequestedAt ?? at}}),
      ...(run.supervision && {
        supervision: { ...run.supervision, cancelCause: cause, cancelRequestedAt: at },
      }),
      receipt: { ...run.receipt, cancel: "requested" },
    },
    at,
  );
}
export function reconcileCancellation(s: Store, id: string, observedAt = s.clock): Store {
  const run = s.runs.find((r) => r.id === id);
  if (!run?.receipt || run.receipt.cancel !== "requested" || (run.service && !originalService(s,run))) return s;
  const o = boundProviderObject(s, run),
    cmd = commandForAttempt(o, run);
  if (
    !o ||
    !providerReachable(s, o) ||
    !cmd ||
    cmd.id !== run.receipt.commandId ||
    (cmd.tree && cmd.tree.exitedAt === null) ||
    cmd.state !== "cancelled"
  )
    return s;
  const at = Math.max(s.clock, observedAt, cmd.endedAt ?? s.clock);
  const sealed = seal(run, "cancelled", false, at, undefined, cmd.endedAt ?? undefined);
  // The target confirmed cancellation early; cleanup and evidence delivery are already eligible.
  if (sealed.receipt?.release === "pending") sealed.receipt.releaseDueAt = 0;
  sealed.publishAt = 0;
  return replaceRun(s, sealed, at);
}
function superviseRunDeadline(s: Store, run: Run, wall: number): Store {
  const v = run.supervision;
  if (
    !v ||
    v.runDeadlineAt === null ||
    !run.receipt?.commandId ||
    (run.phase !== "running" && run.phase !== "unknown")
  )
    return s;
  const now = supervisionNow(s, run, wall);
  if (now < v.runDeadlineAt) return s;
  if (run.receipt.cancel === "requested")
    return v.cancelCause === "run_timeout" ? reconcileCancellation(s, run.id, now) : s;
  // A job-owned lease may end before its independent command runtime limit. Let its
  // reconciler handle that first. Expiring reusable leases merely drain active work.
  if (!run.request.instance && run.expires <= v.runDeadlineAt && run.expires <= s.clock) return s;
  const o = boundProviderObject(s, run),
    cmd = commandForAttempt(o, run);
  const matched = o && providerReachable(s, o) && cmd?.id === run.receipt.commandId ? cmd : undefined;
  if (matched && matched.state !== "running" && (!matched.tree || matched.tree.exitedAt !== null) && (!run.service || originalService(s,run))) {
    const terminal = seal(
      run,
      matched.state,
      false,
      now,
      matched.frozenDiff,
      matched.endedAt ?? undefined,
    );
    return replaceRun(s, terminal, now);
  }
  const observed: Run =
    v.deadlineReachedAt === null
      ? { ...run, supervision: { ...v, deadlineReachedAt: v.runDeadlineAt } }
      : run;
  if (!matched)
    return observed === run && run.phase === "unknown"
      ? s
      : replaceRun(s, { ...observed, phase: "unknown" }, now);
  const next = observed === run ? s : replaceRun(s, observed, now);
  return requestCancellation(next, run.id, "run_timeout");
}
export function advance(store: Store, wall: number): Store {
  let next = store;
  // A suspended tab can observe several exits in one tick. Apply native file effects in exit order.
  const expectedExit = (r: Run) => r.service || !holdsLease(r) || r.finishAt > wall
    ? Infinity : r.started + (r.request.scenario === "residualChild" ? 8000 : naturalDuration(r));
  const ordered = [...store.runs].sort((a, b) => expectedExit(a) - expectedExit(b));
  for (const old of ordered) {
    let run = old;
    if (run.service && run.phase !== "provisioning" && holdsLease(run)) {
      next=advanceService(next,run,wall);
      run=next.runs.find((r)=>r.id===old.id)!;
    }
    if (
      (run.phase === "running" || (run.phase === "unknown" && run.receipt?.commandId)) &&
      run.receipt?.cancel !== "requested" &&
      !run.service && wall >= run.finishAt
    ) {
      next = finishAtProvider(next, run,wall);
      run = next.runs.find((r) => r.id === old.id)!;
    }
    // The explicit disconnect drill pauses for inspection. Ordinary managed calls
    // reconcile an already-finished original command as soon as its channel recovers.
    if (run.phase === "unknown" && run.receipt?.commandId && run.request.scenario !== "disconnect") {
      next = confirmExit(next, run.id, "failed");
      run = next.runs.find((r) => r.id === old.id)!;
    }
    if (run.receipt?.cancel === "requested" && isBackground(run.request) && !run.service && run.supervision?.cancelCause === "operator") {
      next = reconcileCancellation(next, run.id);
      run = next.runs.find((r) => r.id === old.id)!;
    }
    next = superviseRunDeadline(next, run, wall);
    run = next.runs.find((r) => r.id === old.id)!;
    next = advanceSshInspection(next, run, wall);
    run = next.runs.find((r) => r.id === old.id)!;
    if (run.receipt?.release === "pending") {
      next = progressRelease(next, run, wall);
      run = next.runs.find((r) => r.id === old.id)!;
    }
    if (
      run.phase === "provisioning" ||
      run.phase === "running" ||
      wall < run.publishAt ||
      run.published ||
      run.receipt?.exportState === "offline" ||
      run.material?.status === "freezing"
    )
      continue;
    let batch = run.outbox;
    if (run.request.scenario === "gap" && batch.length)
      batch = [...batch.filter((e) => e.seq !== 2).reverse(), batch[0]];
    const at = Math.max(next.clock, (run.confirmedAt ?? run.started) + 1500);
    next = replaceRun(next, { ...ingest(run, batch, at), published: true }, at);
  }
  return expireShellSessions(next);
}
export function confirmExit(s: Store, id: string, outcome: "succeeded" | "failed"): Store {
  const run = s.runs.find((r) => r.id === id);
  if (!run || run.phase !== "unknown") return s;
  // A new SSH login cannot supply an execution outcome. Its original channel has a dedicated receipt lookup.
  if (run.resource.collector === "ssh" || run.service) return s;
  const o = boundProviderObject(s, run),
    cmd = commandForAttempt(o, run);
  let terminal: "succeeded" | "failed" | "cancelled" = outcome;
  if (
    run.receipt &&
    (!o ||
      !providerReachable(s, o) ||
      !cmd ||
      cmd.id !== run.receipt.commandId ||
      cmd.state === "running" || (cmd.tree && cmd.tree.exitedAt === null))
  )
    return s;
  terminal = cmd && cmd.state !== "running" ? cmd.state : completionOutcome(run);
  let result = seal(
    run,
    terminal,
    false,
    Math.max(s.clock, cmd?.endedAt ?? 0),
    cmd?.frozenDiff,
    cmd?.endedAt ?? undefined,
  );
  if (terminal === "cancelled" && result.receipt?.release === "pending") result.receipt.releaseDueAt = 0;
  const at = result.confirmedAt!;
  if (result.receipt?.exportState !== "offline" && result.material?.status !== "freezing")
    result = { ...ingest(result, result.outbox, at), published: true };
  return replaceRun(s, result, at);
}
export function expireJobLeases(store: Store, wall: number): Store {
  let next = store;
  for (const run of store.runs) {
    if (!run.receipt || !holdsLease(run)) continue;
    if (run.request.instance) {
      const box = store.instances.find((i) => i.id === run.sandbox && i.project === run.request.project);
      // A reusable workspace drains active work. A lost terminal receipt must
      // still be reconciled to let the original workspace finish draining.
      if (!box) continue;
      const expired = box.expires <= store.clock;
      if (!expired && box.phase !== "draining") continue;
      if (box.release?.cause === "terminate" || isBackground(run.request) || run.request.scenario === "residualChild") {
        const cause = expired ? "workspace_ttl" : "operator";
        if (run.receipt.cancel === "requested") next = reconcileCancellation(next, run.id);
        else if (run.service) next = stopServiceByRun(next, run, cause);
        else next = requestCancellation(next, run.id, cause);
        continue;
      }
      if (run.phase !== "unknown") continue;
    } else if (run.expires > store.clock) continue;
    if (run.phase === "provisioning") {
      next = resolveProvision(next, run.id, wall, "expiry");
      continue;
    }
    if (run.phase === "unknown") {
      if (!run.receipt.commandId) continue;
      const reconciled = confirmExit(next, run.id, "failed");
      if (reconciled !== next) {
        next = reconciled;
        continue;
      }
    }
    const requested = requestCancellation(next, run.id, "workspace_ttl");
    if (requested !== next || run.receipt.cancel === "requested")
      next = reconcileCancellation(requested, run.id);
    else if (run.phase !== "unknown") next = replaceRun(next, { ...run, phase: "unknown" });
  }
  return expireShellSessions(next);
}
export function sample(seed: number, at: number): Sample {
  const wave = (shift: number) => Math.sin(seed * 0.71 + shift) + Math.cos(seed * 0.27 - shift) * 0.54;
  return {
    at,
    cpu: Math.round(44 + wave(0.7) * 15),
    memory: Math.round(58 + wave(2) * 7),
    disk: Math.round(36 + wave(4) * 2),
  };
}
export function simulatedMeasuredCapacity(capacity: Quantity): Quantity {
  return {
    cpu: capacity.cpu,
    memory: Math.ceil(capacity.memory * 1.25),
    disk: Math.ceil(capacity.disk * 1.2),
  };
}
export function captureProfile(backend: Backend) {
  return { workspaceDiff: backend !== "ssh", egress: backend !== "ssh" && backend !== "local" };
}
export function heartbeat(store: Store, selected?: string, scope?: ReadonlySet<string>): Store {
  const clock = store.clock + 5000;
  const resources = store.resources.map((r, i) => {
    if (managerGate(store, r.managerId) || resourceGate(store, r)) return r;
    if (
      selected
        ? r.id !== selected
        : (scope && !scope.has(r.id)) || r.seen === null || status(r, store.clock) === "stale"
    )
      return r;
    const next = sample(Math.floor(clock / 5000) + i, clock);
    const manager = store.managers.find((m) => m.id === r.managerId)!;
    return {
      ...r,
      seen: clock,
      managerRevision: manager.revision,
      settings: selected ? defaultSettings(r.backend, manager, r.settings) : r.settings,
      measuredCapacity:
        r.collector === "ssh" ? null : (r.measuredCapacity ?? simulatedMeasuredCapacity(r.capacity)),
      samples:
        r.collector === "ssh"
          ? []
          : [...r.samples.filter((x) => x.at >= clock - 30 * 60000), next].slice(-90),
    };
  });
  return { ...store, clock, resources };
}
