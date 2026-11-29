import {
  providerObject,
  newProviderObject,
  storeObject,
  closeProviderObject,
  providerReachable,
} from "./provider-ledger.ts";
import {
  allocated,
  candidates,
  defaultRequest,
  placementIssue,
  holdsLease,
  environmentReserved,
  expireJobLeases,
  alignWallClock,
  moveDemoTime,
  advance,
  identityIssue,
  submissionIssue,
  submit,
  instanceFootprint,
  metrics,
  projectUsage,
  status,
  workspaceNote,
  workspaceRevision,
} from "./model.ts";
import type {
  Backend,
  Blueprint,
  Exclusion,
  Instance,
  InstancePhase,
  ProjectRecord,
  Request,
  Quantity,
  Run,
  Snapshot,
  Store,
} from "./model.ts";
import {
  baseDefaults,
  resourceGate,
  projectCanUse,
  isAttached,
  actualPlacement,
} from "./infrastructure.ts";
import type { SshTarget } from "./infrastructure.ts";

import { validSubmissionKey } from "./operation-protocol.ts";
import {
  filesForInstance,
  freezeWorkspaceSource,
  notePath,
  revisionOf,
  sourceSignature,
  workspaceText,
  type WorkspaceSource,
} from "./workspace-source.ts";
import { metadataSignature, validMetadata } from "./sandbox-metadata.ts";
import { requestEnvironmentRelease, releaseEnvironment } from "./environment-release.ts";
import type { ReleaseReceipt } from "./environment-release.ts";
import { advanceWorkspaceQueue } from "./workspace-waiters.ts";
import { pruneSessionHistory, sessionRetentionMs, snapshotSessions } from "./session-retention.ts";
import {
  legacyNetworkPolicy,
  networkSignature,
  recordNetworkPolicy,
  resolveNetworkPolicy,
  validNetworkHosts,
  validNetworkPolicy,
  type NetworkPolicy,
} from "./network-policy.ts";

export type Change = {
  release?: ReleaseReceipt;
  store: Store;
  id?: string;
  error?: Exclusion | "duplicate" | "missing" | "unsupported" | "busy" | "conflict" | "expired";
};
export const templateBackends: Backend[] = [
  "docker",
  "kubernetes",
  "gvisor",
  "kata",
  "firecracker",
  "windows",
];
export const supportsPause = (b: Backend) => b === "docker" || b === "firecracker";
export const supportsWorkspaceSnapshot = (b: Backend) =>
  b === "docker" || b === "firecracker" || b === "kubernetes";
export const validSize = (q: Quantity) => metrics.every((m) => Number.isFinite(q[m]) && q[m] > 0);
export function projectDefaults(id: string, clock: number): ProjectRecord {
  return {
    id,
    name: id,
    owner: "Platform",
    description: "",
    enabled: true,
    limit: { cpu: 32, memory: 96, disk: 640 },
    parallel: 8,
    keys: [{ id: "key-" + id + "-01", label: "default", active: true, issued: clock }],
    requiredEvidence: [],
    managerIds: [],
    defaults: baseDefaults(),
    created: clock,
  };
}
export function saveProject(
  s: Store,
  values: Pick<ProjectRecord, "id" | "name" | "description" | "owner" | "parallel" | "limit">,
  editing: boolean,
): Change {
  const id = values.id.trim(),
    name = values.name.trim(),
    owner = values.owner.trim();
  if (
    !/^[a-z][a-z0-9-]{1,39}$/.test(id) ||
    !name ||
    !owner ||
    !validSize(values.limit) ||
    !Number.isInteger(values.parallel) ||
    values.parallel < 1
  )
    return { store: s, error: "invalid" };
  const current = s.projects.find((p) => p.id === id);
  if (editing && !current) return { store: s, error: "missing" };
  if (!editing && current) return { store: s, error: "duplicate" };
  const used = projectUsage(s, id);
  if (
    metrics.some((m) => used[m] > values.limit[m]) ||
    s.runs.filter((r) => r.request.project === id && holdsLease(r)).length > values.parallel
  )
    return { store: s, error: "quota" };
  const entry = {
    ...(current ?? projectDefaults(id, s.clock)),
    id,
    name,
    owner,
    description: values.description.trim(),
    parallel: values.parallel,
    limit: { ...values.limit },
  };
  return {
    store: {
      ...s,
      projects: current ? s.projects.map((p) => (p === current ? entry : p)) : [...s.projects, entry],
    },
    id,
  };
}
export function changeKey(s: Store, project: string, label: string, revokeId?: string): Change {
  const p = s.projects.find((p) => p.id === project);
  if (!p) return { store: s, error: "scope" };
  if (revokeId && !p.keys.some((k) => k.id === revokeId && k.active))
    return { store: s, error: "missing" };
  if (!revokeId && !label.trim()) return { store: s, error: "invalid" };
  const serial = s.serial + 1,
    id = "key-" + serial.toString(16);
  const keys = revokeId
    ? p.keys.map((k) => (k.id === revokeId ? { ...k, active: false } : k))
    : [...p.keys, { id, label: label.trim(), active: true, issued: s.clock }];
  return {
    store: { ...s, serial, projects: s.projects.map((x) => (x === p ? { ...p, keys } : x)) },
    id: revokeId ?? id,
  };
}
export type TemplateInput = Pick<
  Blueprint,
  "project" | "name" | "backend" | "image" | "size" | "ttl" | "ports" | "network"
> & Partial<Pick<Blueprint, "hosts">>;
export function validNetwork(hosts: string[], ports: number[]) {
  return validNetworkHosts(hosts) && ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535);
}
const validTtl = (value: number) => Number.isInteger(value) && value >= 1 && value <= 1440;
export function publishTemplate(s: Store, input: TemplateInput, previousId = ""): Change {
  if (!s.projects.some((p) => p.id === input.project)) return { store: s, error: "scope" };
  const name = input.name.trim(),
    image = input.image.trim();
  if (
    !name ||
    !image ||
    !validSize(input.size) ||
    !validTtl(input.ttl) ||
    !templateBackends.includes(input.backend) ||
    !validNetwork(input.hosts ?? [], input.ports)
  )
    return { store: s, error: "invalid" };
  if (!validNetworkPolicy(input.network)) return { store: s, error: "invalidNetwork" };
  const family = s.templates.filter(
    (t) => t.project === input.project && t.name.toLowerCase() === name.toLowerCase(),
  );
  const latest = family.reduce<Blueprint | undefined>(
    (a, t) => (!a || t.revision > a.revision ? t : a),
    undefined,
  );
  if (latest?.id !== (previousId || undefined))
    return { store: s, error: previousId ? "conflict" : "duplicate" };
  const serial = s.serial + 1,
    id = "tpl-" + serial.toString(16);
  const network = resolveNetworkPolicy(input.network ?? (input.hosts && legacyNetworkPolicy(input.hosts)));
  const tpl: Blueprint = {
    ...input,
    name,
    image,
    id,
    revision: (latest?.revision ?? 0) + 1,
    size: { ...input.size },
    network,
    hosts: network.mode === "allowlist" ? [...network.hosts] : [],
    ports: [...new Set(input.ports)],
    created: s.clock,
  };
  return { store: { ...s, serial, templates: [tpl, ...s.templates] }, id };
}
export interface InstanceInput {
  metadata?: import("./workspace-features-types.ts").SandboxMetadata;
  network?: NetworkPolicy;
  historySession?: string;
  workspaceSource?: WorkspaceSource;
  idempotencyKey?: string;
  project: string;
  name: string;
  managerId?: string;
  backend?: Backend;
  templateId?: string;
  snapshotId?: string;
  target?: string;
  image?: string;
  size?: Quantity;
  ttl: number;
  connection?: SshTarget;
}
export function createInstance(s: Store, input: InstanceInput): Change {
  const project = s.projects.find((p) => p.id === input.project);
  if (!project) return { store: s, error: "scope" };
  if (input.metadata !== undefined && !validMetadata(input.metadata)) return { store: s, error: "invalidMetadata" };
  if (!validNetworkPolicy(input.network)) return { store: s, error: "invalidNetwork" };
  const signature = JSON.stringify([
    input.name.trim(),
    input.managerId ?? "",
    input.backend ?? "",
    input.image ?? "",
    input.size?.cpu,
    input.size?.memory,
    input.size?.disk,
    input.ttl,
    input.templateId ?? "",
    input.snapshotId ?? "",
    input.target ?? "",
    input.connection?.host,
    input.connection?.credentialRef,
    input.connection?.trustRef,
    ...(input.workspaceSource ? [sourceSignature(input.workspaceSource)] : []),
    ...(input.network && input.network.mode !== "inherit" ? [networkSignature(input.network)] : []),
    ...(input.metadata && Object.keys(input.metadata).length ? [metadataSignature(input.metadata)] : []),
  ]);
  if (input.idempotencyKey !== undefined) {
    if (!validSubmissionKey(input.idempotencyKey)) return { store: s, error: "invalidKey" };
    const previous = s.instances.find(
      (i) => i.project === input.project && i.createKey === input.idempotencyKey,
    );
    if (previous)
      return previous.createSignature === signature
        ? { store: s, id: previous.id }
        : { store: s, error: "idempotencyConflict" };
  }
  const snap = input.snapshotId
    ? s.snapshots.find((v) => v.id === input.snapshotId && v.project === project.id)
    : undefined;
  if (input.snapshotId && !snap) return { store: s, error: "missing" };
  if (
    snap &&
    input.workspaceSource &&
    sourceSignature(snap.workspaceSource?.spec) !== sourceSignature(input.workspaceSource)
  )
    return { store: s, error: "sourceLocked" };
  if (snap && input.templateId && snap.templateId !== input.templateId)
    return { store: s, error: "conflict" };
  const templateId = snap?.templateId ?? input.templateId;
  const tpl = templateId
    ? s.templates.find((t) => t.id === templateId && t.project === project.id)
    : undefined;
  if (templateId && !tpl) return { store: s, error: "missing" };
  const name = input.name.trim();
  if (!name || !validTtl(input.ttl)) return { store: s, error: "invalid" };
  if (
    s.instances.some(
      (i) =>
        i.project === project.id &&
        i.phase !== "terminated" &&
        i.name.toLowerCase() === name.toLowerCase(),
    )
  )
    return { store: s, error: "duplicate" };
  const backend = snap?.backend ?? tpl?.backend ?? input.backend ?? project.defaults.backend;
  const size = snap?.size ?? tpl?.size ?? input.size ?? project.defaults.size;
  const image = isAttached(backend)
    ? ""
    : (snap?.image ?? tpl?.image ?? input.image ?? project.defaults.image).trim();
  const managerId =
    input.managerId ??
    (input.target ? s.resources.find((r) => r.id === input.target)?.managerId : undefined);
  const network = resolveNetworkPolicy(recordNetworkPolicy(snap ?? tpl), input.network);
  const connection =
    backend === "ssh"
      ? (input.connection ?? {
          host: project.defaults.sshHost,
          credentialRef: project.defaults.sshCredentialRef,
          trustRef: project.defaults.sshTrustRef,
        })
      : undefined;
  const q = {
    ...defaultRequest(project.id),
    backend,
    network,
    managerId,
    target: input.target ?? "",
    needsDiff: false,
    workspaceSource: input.workspaceSource,
    size,
    ttl: input.ttl,
    image,
    connection,
  };
  const target = candidates(s, q, true)[0];
  if (!target) return { store: s, error: placementIssue(s, q, true) ?? "target" };
  const serial = s.serial + 1,
    id = "box-" + serial.toString(16),
    placement = actualPlacement(s, target, backend, id, connection);
  const workspaceSource = snap?.workspaceSource
    ? structuredClone(snap.workspaceSource)
    : input.workspaceSource
      ? freezeWorkspaceSource(s, input.workspaceSource, q, target)
      : undefined;
  const instance: Instance = {
    ...placement,
    metadata: { ...input.metadata },
    ...(input.historySession && { historySession: input.historySession }),
    providerTracked: true,
    ...(workspaceSource && { workspaceSource }),
    ...(snap?.workspaceFiles && { initialFiles: structuredClone(snap.workspaceFiles) }),
    ...(input.idempotencyKey ? { createKey: input.idempotencyKey, createSignature: signature } : {}),
    id,
    name,
    project: project.id,
    resourceId: target.id,
    resourceName: target.name,
    backend,
    phase: "running",
    size: isAttached(backend) ? { cpu: 0, memory: 0, disk: 0 } : { ...size },
    image,
    connection: connection ? { ...connection } : undefined,
    templateId: tpl?.id ?? "",
    templateName: tpl?.name ?? "",
    templateVersion: tpl?.revision ?? 0,
    network,
    hosts: network.mode === "allowlist" ? [...network.hosts] : [],
    ports: [...(snap?.ports ?? tpl?.ports ?? [])],
    sourceSnapshot: snap?.id ?? "",
    baseRevision: snap?.revision ?? (workspaceSource ? (revisionOf(workspaceSource.files) ?? 41) : 41),
    baseNote:
      snap?.note ?? (workspaceSource ? (workspaceText(workspaceSource.files, notePath) ?? "") : ""),
    created: s.clock,
    expires: s.clock + input.ttl * 60000,
    history: [
      { at: s.clock, action: placement.origin === "attached" ? "attach" : snap ? "restore" : "create" },
    ],
  };
  const next = storeObject(
    s,
    newProviderObject(
      s,
      project.id,
      id,
      placement,
      target.id,
      input.idempotencyKey ?? "instance/" + id,
      s.clock,
      connection,
    ),
  );
  return { id, store: { ...next, serial, instances: [instance, ...next.instances] } };
}
type WorkspaceCall =
  | { store: Store; request: Request; error: null }
  | { store: Store; request: null; error: Exclusion };

// Project an SDK open + call in one immutable transition. Rejection leaves no empty
// workspace or reservation. The open key identifies a handle, not a business session.
export function prepareWorkspaceCall(
  s: Store,
  q: Request,
  callKey: string,
  workspaceKey: string,
): WorkspaceCall {
  const reject = (error: Exclusion): WorkspaceCall => ({ store: s, request: null, error });
  const auth = identityIssue(s, q, callKey);
  if (auth) return reject(auth);
  if (q.instance) return { store: s, request: q, error: null };
  if (!validSubmissionKey(workspaceKey)) return reject("invalidKey");
  if (["createLost", "guestBoot", "recovery", "releaseLag"].includes(q.scenario))
    return reject("scenario");
  const p = s.projects.find((p) => p.id === q.project)!;
  const existing = s.instances.find((i) => i.project === p.id && i.createKey === workspaceKey);
  const previous = s.runs.find((r) => r.request.project === p.id && r.key === callKey);
  if (previous && (!existing || previous.request.instance !== existing.id))
    return reject("idempotencyConflict");
  if (!p.managerIds.length && !previous) return reject("noManagerGrant");
  const nodeId = existing?.resourceId ?? candidates(s, q, true)[0]?.id;
  if (!nodeId) return reject(placementIssue(s, q, true) ?? "target");
  const opened = createInstance(s, {
    project: p.id,
    metadata: q.metadata,
    historySession: q.session.trim(),
    name: existing?.name ?? q.session.trim() + " · " + (s.serial + 1).toString(16),
    idempotencyKey: workspaceKey,
    managerId: q.managerId,
    backend: q.backend,
    image: q.image,
    size: q.size,
    ttl: q.ttl ?? p.defaults.ttl,
    connection: q.connection,
    workspaceSource: q.workspaceSource ?? existing?.workspaceSource?.spec,
    target: q.target || nodeId,
  });
  if (!opened.id) {
    switch (opened.error) {
      case undefined:
      case "duplicate":
      case "busy":
      case "expired":
      case "missing":
      case "unsupported":
      case "conflict":
        return reject("instanceUnavailable");
      default:
        return reject(opened.error);
    }
  }
  const box = opened.store.instances.find((i) => i.id === opened.id && i.project === p.id)!;
  const bound: Request = {
    ...q,
    instance: box.id,
    target: box.resourceId,
    managerId: box.managerId,
    backend: box.backend,
    size: { ...box.size },
    image: undefined,
    ttl: undefined,
    connection: undefined,
  };
  return { store: opened.store, request: bound, error: null };
}
export function workspaceSubmissionIssue(
  s: Store,
  q: Request,
  callKey: string,
  workspaceKey: string,
): Exclusion | null {
  const prepared = prepareWorkspaceCall(s, q, callKey, workspaceKey);
  return prepared.request ? submissionIssue(prepared.store, prepared.request, callKey) : prepared.error;
}
export function submitWorkspace(
  s: Store,
  q: Request,
  callKey: string,
  workspaceKey: string,
  wall: number,
): ReturnType<typeof submit> {
  const prepared = prepareWorkspaceCall(s, q, callKey, workspaceKey);
  if (!prepared.request) return { store: s, run: null, error: prepared.error };
  const result = submit(prepared.store, prepared.request, callKey, wall);
  return result.run ? result : { ...result, store: s };
}
export function activeWork(s: Store, id: string) {
  return s.runs.filter((r) => r.sandbox === id && holdsLease(r));
}
function updateInstance(
  s: Store,
  i: Instance,
  patch: Partial<Instance>,
  action: Instance["history"][number]["action"],
): Change {
  const entry = { ...i, ...patch, history: [...i.history, { at: s.clock, action }] };
  return { store: { ...s, instances: s.instances.map((x) => (x === i ? entry : x)) }, id: i.id };
}
function bindingGate(s: Store, i: Instance) {
  const node = s.resources.find((r) => r.id === i.resourceId && r.managerId === i.managerId);
  if (i.providerTracked && providerObject(s, i.project, i.id)?.state !== "ready")
    return "instanceUnavailable" as const;
  return node ? resourceGate(s, node, i.backend) : ("target" as const);
}
export function changeInstance(
  s: Store,
  p: string,
  id: string,
  action: "pause" | "resume" | "renew" | "terminate",
  minutes = 15,
): Change {
  const i = s.instances.find((x) => x.id === id && x.project === p);
  if (!i) return { store: s, error: "scope" };
  if (action === "terminate") {
    const result = requestEnvironmentRelease(s, i, "terminate");
    return {store:result.store,id,release:result.receipt ?? undefined};
  }
  if (i.phase === "terminated" || i.phase === "draining" || i.expires <= s.clock)
    return { store: s, error: "expired" };
  if ((action === "renew" || action === "resume") && !projectCanUse(s, p, i.managerId))
    return { store: s, error: "scope" };
  const gate = bindingGate(s, i);
  if (gate) return { store: s, error: gate };
  if (action === "renew")
    return validTtl(minutes)
      ? updateInstance(s, i, { expires: i.expires + minutes * 60_000 }, action)
      : { store: s, error: "invalid" };
  if (activeWork(s, id).length) return { store: s, error: "busy" };
  if (!supportsPause(i.backend)) return { store: s, error: "unsupported" };
  if (action === "pause" && i.phase === "running")
    return updateInstance(s, i, { phase: "paused" }, action);
  if (action === "resume" && i.phase === "paused") {
    const r = s.resources.find((x) => x.id === i.resourceId && x.managerId === i.managerId),
      project = s.projects.find((x) => x.id === p);
    if (!project?.enabled) return { store: s, error: "projectDisabled" };
    if (!r) return { store: s, error: "missing" };
    const state = status(r, s.clock);
    if (state !== "ready") return { store: s, error: state };
    const used = allocated(s, r.id),
      total = projectUsage(s, p),
      reserved = instanceFootprint(i);
    if (metrics.some((m) => used[m] + i.size[m] - reserved[m] > r.capacity[m]))
      return { store: s, error: "capacity" };
    if (metrics.some((m) => total[m] + i.size[m] - reserved[m] > project.limit[m]))
      return { store: s, error: "quota" };
    return updateInstance(s, i, { phase: "running" }, action);
  }
  return { store: s, error: "conflict" };
}
export function expireInstances(s: Store): Store {
  let next = s;
  for (const i of s.instances) {
    if (i.phase === "terminated" || (i.expires > s.clock && i.phase !== "draining")) continue;
    next = releaseEnvironment(next, i, i.expires <= s.clock ? "expire" : "terminate");
  }
  return next;
}
export function advanceDemoClock(s: Store, minutes: number, wall = Date.now()): Store {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return s;
  const clocked = pruneSessionHistory(moveDemoTime(alignWallClock(s, wall, true), minutes * 60_000));
  return cleanHistory(advanceWorkspaceQueue(expireInstances(expireJobLeases(clocked, wall)), wall));
}
function cleanHistory(s: Store): Store {
  let next = pruneSessionHistory(s);
  const holds = next.pendingNativeReleases;
  if (!holds?.length) return next;
  const remaining = holds.filter((h) => {
    const o = providerObject(next, h.project, h.sandboxId);
    if (
      !o ||
      o.origin !== "created" ||
      o.managerId !== h.managerId ||
      o.nodeId !== h.nodeId ||
      o.sourceKey !== h.sourceKey ||
      !h.externalId ||
      o.externalId !== h.externalId ||
      !providerReachable(next, o)
    )
      return true;
    if (
      o.state !== "deleted" &&
      (h.unconfirmedCommand || closeProviderObject(o, next.clock).state !== "deleted")
    )
      return true;
    next = { ...next, providerObjects: next.providerObjects!.filter((v) => v !== o) };
    return false;
  });
  return remaining.length === holds.length ? next : { ...next, pendingNativeReleases: remaining };
}
export function tick(s: Store, wall: number, precise = false): Store {
  const clocked = pruneSessionHistory(alignWallClock(s, wall, precise));
  const progressed = advance(clocked, wall);
  return cleanHistory(advanceWorkspaceQueue(expireInstances(expireJobLeases(progressed, wall)), wall));
}
export function advanceSessionRetentionClock(s: Store, wall = Date.now()): Store {
  return tick(moveDemoTime(alignWallClock(s, wall, true), sessionRetentionMs + 1000), wall, true);
}
export function advanceToSshCheck(s: Store, operationId: string, wall = Date.now()): Store {
  const current = alignWallClock(s, wall, true);
  const due = current.runs.find((r) => r.id === operationId)?.supervision?.ssh?.nextAt;
  if (due === null || due === undefined) return current;
  return tick(moveDemoTime(current, Math.max(0, due - current.clock)), wall, true);
}
export function saveSnapshot(s: Store, p: string, id: string, name: string): Change {
  const i = s.instances.find((x) => x.id === id && x.project === p);
  if (!i) return { store: s, error: "scope" };
  if (!supportsWorkspaceSnapshot(i.backend)) return { store: s, error: "unsupported" };
  if (i.phase !== "running" && i.phase !== "paused") return { store: s, error: "expired" };
  if (activeWork(s, id).length) return { store: s, error: "busy" };
  const access = bindingGate(s, i);
  if (access) return { store: s, error: access };
  if (!projectCanUse(s, p, i.managerId)) return { store: s, error: "scope" };
  if (!name.trim()) return { store: s, error: "invalid" };
  if (s.snapshots.some((x) => x.project === p && x.name.toLowerCase() === name.trim().toLowerCase()))
    return { store: s, error: "duplicate" };
  const serial = s.serial + 1,
    sid = "snap-" + serial.toString(16);
  const snap: Snapshot = {
    historySessions: snapshotSessions(s, i),
    id: sid,
    name: name.trim(),
    project: p,
    source: id,
    image: i.image,
    backend: i.backend,
    created: s.clock,
    revision: workspaceRevision(s, i),
    templateId: i.templateId,
    size: { ...i.size },
    network: resolveNetworkPolicy(recordNetworkPolicy(i)),
    hosts: [...i.hosts],
    ports: [...i.ports],
    note: workspaceNote(s, i),
    ...(i.workspaceSource && { workspaceSource: structuredClone(i.workspaceSource) }),
    workspaceFiles: filesForInstance(s, i),
  };
  return { store: { ...s, serial, snapshots: [snap, ...s.snapshots] }, id: sid };
}
export function setNetwork(s: Store, p: string, id: string, hosts: string[], ports: number[]): Change {
  const result = setNetworkPolicy(s, p, id, legacyNetworkPolicy(hosts), ports);
  if (result.error === "invalidNetwork") return { store: s, error: "invalid" };
  if (result.error === "networkUnsupported") return { store: s, error: "unsupported" };
  return result;
}
export function setNetworkPolicy(
  s: Store,
  p: string,
  id: string,
  policy: NetworkPolicy,
  ports: number[],
): Change {
  const i = s.instances.find((x) => x.id === id && x.project === p);
  if (!i) return { store: s, error: "scope" };
  if (i.phase !== "running" || i.expires <= s.clock) return { store: s, error: "instanceUnavailable" };
  if (!validNetworkPolicy(policy) || !policy) return { store: s, error: "invalidNetwork" };
  if (i.origin === "attached" && (policy.mode !== "inherit" || ports.length))
    return { store: s, error: "networkUnsupported" };
  if (!validNetwork([], ports)) return { store: s, error: "invalid" };
  const access = bindingGate(s, i);
  if (access) return { store: s, error: access };
  if (!projectCanUse(s, p, i.managerId)) return { store: s, error: "scope" };
  if (activeWork(s, id).length) return { store: s, error: "busy" };
  const network = resolveNetworkPolicy(policy);
  return updateInstance(s, i, {
    network,
    hosts: network.mode === "allowlist" ? [...network.hosts] : [],
    ports: [...new Set(ports)],
  }, "network");
}
export interface InstanceRow {
  id: string;
  name: string;
  project: string;
  backend: Backend;
  resourceId: string;
  resourceName: string;
  created: number;
  size: Quantity;
  phase: InstancePhase | "unknown" | "provisioning";
  instance?: Instance;
  run?: Run;
}
export function instancesFor(s: Store, project?: string): InstanceRow[] {
  const long: InstanceRow[] = s.instances
    .filter((i) => !project || i.project === project)
    .map((i) => ({ ...i, instance: i }));
  const short: InstanceRow[] = s.runs
    .filter((r) => !r.request.instance && (!project || project === r.request.project))
    .map((run) => ({
      id: run.sandbox,
      name: run.request.session,
      project: run.request.project,
      backend: run.resource.backend,
      resourceId: run.resource.id,
      resourceName: run.resource.name,
      created: run.created,
      size: run.request.size,
      phase:
        run.phase === "provisioning"
          ? "provisioning"
          : holdsLease(run)
            ? run.phase === "unknown"
              ? "unknown"
              : "running"
            : environmentReserved(run) || run.receipt?.release === "pending"
              ? "draining"
              : "terminated",
      run,
    }));
  return [...long, ...short].sort((a, b) => b.created - a.created);
}
export const latestTemplates = (s: Store, p?: string) =>
  s.templates.filter(
    (t) =>
      (p === undefined || t.project === p) &&
      !s.templates.some(
        (v) =>
          v.project === t.project &&
          v.name.toLowerCase() === t.name.toLowerCase() &&
          v.revision > t.revision,
      ),
  );
