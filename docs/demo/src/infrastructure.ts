import type { Backend, Project, Quantity, Request, Resource, Store } from "./model.ts";
import { defaultSettings } from "./profiles.ts";
import type { Change } from "./control.ts";
import { resolveNetworkPolicy, validNetworkPolicy, type NetworkPolicy } from "./network-policy.ts";
import { evidenceKinds, validRequirements, type EvidenceRequirement } from "./audit-policy.ts";
import {
  providerConfigurationIssue,
  providerLaunchIssue,
  providerPolicy,
  type ProviderAdapter,
  type IsolationProfile,
} from "./provider-policy.ts";

/** Stored inventory group for managers. Each provider connection specifies its own runtime endpoint. */
export interface Cluster {
  id: string;
  name: string;
}
export interface ExecutionDefaults {
  network?: NetworkPolicy;
  managerId: string;
  backend: Backend;
  image: string;
  size: Quantity;
  ttl: number;
  sshHost: string;
  sshCredentialRef: string;
  sshTrustRef: string;
}
export interface SshTarget {
  host: string;
  credentialRef: string;
  trustRef: string;
}
export interface Placement {
  managerId: string;
  managerName: string;
  managerRevision: number;
  clusterId: string;
  origin: "created" | "attached";
  externalId: string;
  namespace: string;
  warmPoolRef: string;
}
export const isAttached = (b: Backend) => b === "local" || b === "ssh";
export const baseDefaults = (): ExecutionDefaults => ({
  managerId: "",
  backend: "docker",
  image: "python:3.12-slim",
  size: { cpu: 1, memory: 2, disk: 4 },
  ttl: 30,
  sshHost: "",
  sshCredentialRef: "",
  sshTrustRef: "",
});
const reference = (v: string) =>
  /^(?:vault|secret|trust|ref|identity|config|kubeconfig)[/:][\w./:@-]+$/i.test(v);
export function validSshTarget(v?: SshTarget): boolean {
  if (!v || typeof v.host !== "string" || !reference(v.credentialRef) || !reference(v.trustRef))
    return false;
  const address = /^(?:[a-z\d][a-z\d.-]*|\[[a-f\d:.]+\])(?::(\d{1,5}))?$/i.exec(v.host);
  if (!address || (address[1] && (Number(address[1]) < 1 || Number(address[1]) > 65535))) return false;
  try {
    return Boolean(new URL("http://" + v.host).hostname);
  } catch {
    return false;
  }
}
export const managerKinds = ["local", "docker", "kubernetes", "ssh", "firecracker", "windows"] as const;
export type ManagerKind = (typeof managerKinds)[number];
export type ManagerState = "draft" | "verified" | "failed" | "disabled";
export interface Connection {
  adapter?: ProviderAdapter;
  isolationProfile?: IsolationProfile;
  fixedShape?: Quantity;
  mode: string;
  endpoint: string;
  credentialRef: string;
  trustRef: string;
  scope: string;
  gvisorHandler: string;
  kataHandler: string;
  warmPoolRef?: string;
}
export interface ManagerInput {
  clusterId: string;
  name: string;
  kind: ManagerKind;
  config: Connection;
}
export interface Manager extends ManagerInput {
  id: string;
  state: ManagerState;
  revision: number;
  verifiedRevision: number | null;
  checkedAt: number | null;
  detail: ProbeIssue | null;
  profiles: Backend[];
}
export type ProbeIssue =
  | "endpoint"
  | "profile"
  | "shape"
  | "mode"
  | "identity"
  | "trust"
  | "scope"
  | "unreachable"
  | "forbidden"
  | "runtimeMissing"
  | "gvisorMissing"
  | "kataMissing"
  | "handlersMissing";
export type ProbeOutcome = "success" | "offline" | "forbidden" | "runtime" | "noGvisor" | "noKata";
export const managerNames: Record<ManagerKind, string> = {
  local: "Local Runner",
  docker: "Docker Engine",
  kubernetes: "Kubernetes",
  ssh: "SSH Connector",
  firecracker: "Firecracker",
  windows: "Windows VM",
};
export const modes: Record<ManagerKind, Array<[string, string]>> = {
  local: [["runner", "Runner"]],
  docker: [
    ["socket", "Unix socket / named pipe"],
    ["tls", "TLS"],
  ],
  kubernetes: [
    ["kubeconfig", "Kubeconfig"],
    ["serviceaccount", "ServiceAccount"],
  ],
  ssh: [["ssh", "SSH"]],
  firecracker: [["runner", "KVM node runner"]],
  windows: [
    ["qemu", "QEMU / KVM"],
    ["hyperv", "Hyper-V"],
  ],
};
export function connectionDefaults(kind: ManagerKind, adapter: ProviderAdapter = "native"): Connection {
  const c: Connection = {
    adapter,
    mode: modes[kind][0][0],
    endpoint: "",
    credentialRef: "",
    trustRef: "",
    scope: "",
    gvisorHandler: "",
    kataHandler: "",
  };
  if (kind === "docker") c.endpoint = "unix:///var/run/docker.sock";
  if (kind === "kubernetes") c.scope = "sandboxes";
  if (adapter === "opensandbox") {
    c.mode = "lifecycle";
    c.endpoint = "";
    if (kind === "docker" || kind === "kubernetes") c.isolationProfile = "standard";
    if (kind === "firecracker") c.fixedShape = { cpu: 1, memory: 0.5, disk: 2 };
  }
  return c;
}
export function connectionIssue(input: ManagerInput): ProbeIssue | null {
  const c = input.config,
    kind = input.kind;
  const policyIssue = providerConfigurationIssue(input);
  if (policyIssue) return policyIssue;
  if (c.adapter === "opensandbox") {
    try {
      const url = new URL(c.endpoint);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return "endpoint";
    } catch {
      return "endpoint";
    }
    if (!reference(c.credentialRef)) return "identity";
    if (kind === "kubernetes" && !c.scope.trim()) return "scope";
    return null;
  }
  if (!modes[kind].some(([m]) => m === c.mode)) return "mode";
  if (!c.endpoint.trim()) return "endpoint";
  const ref = (v: string) => /^[\w./:@-]+$/.test(v) && !v.includes("-----");
  if (kind === "docker" && c.mode === "socket")
    return /^(unix:\/\/\/|npipe:\/\/).+/.test(c.endpoint) ? null : "endpoint";
  if (kind === "kubernetes" || (kind === "docker" && c.mode === "tls")) {
    try {
      const u = new URL(c.endpoint);
      if (
        !u.hostname ||
        u.username ||
        u.password ||
        !(kind === "docker" ? ["https:", "tcp:"] : ["https:"]).includes(u.protocol)
      )
        return "endpoint";
    } catch {
      return "endpoint";
    }
  }
  if (!ref(c.credentialRef)) return "identity";
  if (((kind === "docker" && c.mode === "tls") || kind === "ssh") && !ref(c.trustRef)) return "trust";
  if (kind !== "docker" && !c.scope.trim()) return "scope";
  return null;
}
function discovered(m: ManagerInput): Backend[] {
  return providerPolicy(m).runtimes;
}
export function verified(m: Manager | undefined, b?: Backend) {
  return (
    !!m && m.state === "verified" && m.verifiedRevision === m.revision && (!b || m.profiles.includes(b))
  );
}
export function availableManagers(s: Store, clusterId: string, b?: Backend) {
  return s.managers.filter((m) => m.clusterId === clusterId && verified(m, b));
}
export const projectCanUse = (s: Store, project: Project, managerId: string) =>
  !!s.projects.find((p) => p.id === project)?.managerIds.includes(managerId);
export function projectManagers(s: Store, project: Project, backend?: Backend) {
  return s.managers.filter(
    (m) => projectCanUse(s, project, m.id) && (!backend || discovered(m).includes(backend)),
  );
}
export const nodeSupports = (r: Resource, backend: Backend) => r.profiles.includes(backend);
export function managerForRequest(s: Store, q: Request): string {
  if (q.instance)
    return s.instances.find((i) => i.id === q.instance && i.project === q.project)?.managerId ?? "";
  if (q.target) return s.resources.find((r) => r.id === q.target)?.managerId ?? "";
  return q.managerId || s.projects.find((p) => p.id === q.project)?.defaults.managerId || "";
}
export function managerBindingIssue(s: Store, q: Request, managerId: string) {
  const box = q.instance && s.instances.find((i) => i.id === q.instance && i.project === q.project);
  if (q.instance && !box) return "instanceUnavailable" as const;
  if (q.target && !managerId) return "target" as const;
  if ((q.managerId && q.managerId !== managerId) || (box && q.target && q.target !== box.resourceId))
    return "placementConflict" as const;
  return managerId ? null : ("managerRequired" as const);
}
export function projectResources(s: Store, project: Project) {
  return s.resources.filter((r) => projectCanUse(s, project, r.managerId));
}
export function managerGate(s: Store, id: string, b?: Backend) {
  const manager = s.managers.find((m) => m.id === id);
  if (!manager) return "managerUnavailable" as const;
  if (manager.state === "disabled") return "managerDisabled" as const;
  if (manager.state === "failed") {
    if (manager.detail === "unreachable") return "managerOffline" as const;
    if (manager.detail === "runtimeMissing") return "managerRuntime" as const;
    return "managerProbeFailed" as const;
  }
  if (!verified(manager)) return "managerUnverified" as const;
  return b && !manager.profiles.includes(b) ? ("managerRuntime" as const) : null;
}
export function resourceGate(s: Store, r: Resource, backend?: Backend) {
  const gate = managerGate(s, r.managerId, backend);
  if (gate) return gate;
  const m = s.managers.find((m) => m.id === r.managerId)!;
  return r.managerRevision === m.revision && r.sourceKey === sourceIdentity(m)
    ? null
    : ("resourceRecheck" as const);
}
export function saveExecutionConfig(
  s: Store,
  projectId: string,
  managerIds: string[],
  defaults: ExecutionDefaults,
  requiredEvidence?: EvidenceRequirement[],
): Change {
  const project = s.projects.find((p) => p.id === projectId);
  const ids = [...new Set(managerIds)];
  if (!project || ids.some((id) => !s.managers.some((m) => m.id === id)))
    return { store: s, error: "missing" };
  if (!validRequirements(requiredEvidence)) return { store: s, error: "invalid" };
  if (!validNetworkPolicy(defaults.network)) return { store: s, error: "invalidNetwork" };
  const manager = s.managers.find((m) => m.id === defaults.managerId);
  if (
    ids.length
      ? !manager || !ids.includes(manager.id) || !discovered(manager).includes(defaults.backend)
      : !!defaults.managerId
  )
    return { store: s, error: "scope" };
  if (
    !Number.isInteger(defaults.ttl) ||
    defaults.ttl < 1 ||
    defaults.ttl > 1440 ||
    !Object.values(defaults.size).every((n) => Number.isFinite(n) && n > 0) ||
    (!isAttached(defaults.backend) && !defaults.image.trim())
  )
    return { store: s, error: "invalid" };
  if (
    (defaults.sshHost || defaults.sshCredentialRef || defaults.sshTrustRef) &&
    !validSshTarget({
      host: defaults.sshHost,
      credentialRef: defaults.sshCredentialRef,
      trustRef: defaults.sshTrustRef,
    })
  )
    return { store: s, error: "connection" };
  if (ids.length && manager) {
    const launchIssue = providerLaunchIssue(manager, defaults);
    if (launchIssue) return { store: s, error: launchIssue };
  }
  const next = {
    ...project,
    managerIds: ids,
    ...(requiredEvidence !== undefined && {
      requiredEvidence: evidenceKinds.filter((k) => requiredEvidence.includes(k)),
    }),
    defaults: {
      ...defaults,
      ...(defaults.network && { network: resolveNetworkPolicy(defaults.network) }),
      size: { ...defaults.size },
      image: defaults.image.trim(),
    },
  };
  return { store: { ...s, projects: s.projects.map((p) => (p === project ? next : p)) }, id: projectId };
}
export const declaredProfiles = discovered;
export function sourceIdentity(m: ManagerInput) {
  return JSON.stringify([
    m.kind,
    m.config.endpoint,
    m.config.mode,
    m.kind === "kubernetes" ? m.config.scope : "",
  ]);
}
export function actualPlacement(
  s: Store,
  node: Resource,
  backend: Backend,
  id: string,
  ssh?: SshTarget,
  existing?: Placement,
): Placement {
  if (existing) {
    const { managerId, managerName, clusterId, origin, externalId, namespace, warmPoolRef } = existing;
    const manager = s.managers.find((m) => m.id === managerId);
    return {
      managerId,
      managerName: manager?.name ?? managerName,
      managerRevision: node.managerRevision,
      clusterId,
      origin,
      externalId,
      namespace,
      warmPoolRef,
    };
  }
  const m = s.managers.find((v) => v.id === node.managerId)!;
  const externalId =
    backend === "ssh"
      ? "ssh://" + ssh!.host
      : backend === "local"
        ? "runner://" + node.address
        : m.kind === "kubernetes"
          ? "pod/" + m.config.scope + "/uid-" + id
          : m.kind === "docker"
            ? "container/" + id
            : m.kind === "firecracker"
              ? "microvm/" + id
              : "vm/" + id;
  return {
    managerId: m.id,
    managerName: m.name,
    managerRevision: m.revision,
    clusterId: m.clusterId,
    origin: isAttached(backend) ? "attached" : "created",
    externalId,
    namespace: m.kind === "kubernetes" ? m.config.scope : "",
    warmPoolRef: m.kind === "kubernetes" ? (m.config.warmPoolRef ?? "") : "",
  };
}
export function addCluster(s: Store, name: string): Change {
  const text = name.trim();
  if (!text) return { store: s, error: "invalid" };
  if (s.clusters.some((c) => c.name.toLowerCase() === text.toLowerCase()))
    return { store: s, error: "duplicate" };
  const serial = s.serial + 1,
    id = "cl-" + serial.toString(16);
  return { id, store: { ...s, serial, clusters: [...s.clusters, { id, name: text }] } };
}
export function saveManager(s: Store, input: ManagerInput, id = ""): Change {
  const name = input.name.trim();
  if (!name || !managerKinds.includes(input.kind) || !s.clusters.some((c) => c.id === input.clusterId))
    return { store: s, error: "invalid" };
  if (
    [input.config.credentialRef, input.config.trustRef].some(
      (v) => v && (!/^[a-z][\w.:-]*\/[\w./:@-]+$/i.test(v) || v.includes("-----")),
    )
  )
    return { store: s, error: "invalid" };
  if (input.config.endpoint.includes("://")) {
    try {
      const u = new URL(input.config.endpoint);
      if (u.username || u.password || u.search) return { store: s, error: "invalid" };
    } catch {
      return { store: s, error: "invalid" };
    }
  }
  const old = s.managers.find(
    (m) => m.id === id && m.clusterId === input.clusterId && m.kind === input.kind,
  );
  if (id && !old) return { store: s, error: "missing" };
  if (
    s.managers.some(
      (m) =>
        m.clusterId === input.clusterId && m.id !== id && m.name.toLowerCase() === name.toLowerCase(),
    )
  )
    return { store: s, error: "duplicate" };
  const serial = s.serial + (old ? 0 : 1);
  const m: Manager = {
    ...input,
    name,
    config: {
      ...input.config,
      ...(input.config.fixedShape ? { fixedShape: { ...input.config.fixedShape } } : {}),
    },
    id: old?.id ?? "mgr-" + serial.toString(16),
    state: "draft",
    revision: (old?.revision ?? 0) + 1,
    verifiedRevision: null,
    profiles: [],
    checkedAt: null,
    detail: null,
  };
  return {
    id: m.id,
    store: {
      ...s,
      serial,
      managers: old ? s.managers.map((v) => (v === old ? m : v)) : [...s.managers, m],
    },
  };
}
export function probeManager(
  s: Store,
  id: string,
  outcome: ProbeOutcome = "success",
  expectedRevision?: number,
): Change {
  const current = s.managers.find((m) => m.id === id);
  if (!current) return { store: s, error: "missing" };
  if (expectedRevision !== undefined && expectedRevision !== current.revision)
    return { store: s, error: "conflict" };
  const declared = discovered(current);
  const omitted = outcome === "noGvisor" ? "gvisor" : outcome === "noKata" ? "kata" : null;
  if (omitted && !declared.includes(omitted)) return { store: s, error: "invalid" };
  const outcomes: Record<ProbeOutcome, ProbeIssue | null> = {
    success: null,
    offline: "unreachable",
    forbidden: "forbidden",
    runtime: declared.length > 1 ? "handlersMissing" : "runtimeMissing",
    noGvisor: "gvisorMissing",
    noKata: "kataMissing",
  };
  const detail = connectionIssue(current) ?? outcomes[outcome];
  let profiles: Backend[] = [];
  if (!detail) profiles = declared;
  else if (detail === "handlersMissing") profiles = [current.kind];
  else if (detail === "gvisorMissing" || detail === "kataMissing")
    profiles = declared.filter((b) => b !== omitted);
  const usable = profiles.length > 0;
  const updated: Manager = {
    ...current,
    state: usable ? "verified" : "failed",
    detail,
    checkedAt: s.clock,
    verifiedRevision: usable ? current.revision : null,
    profiles,
  };
  const next = { ...s, managers: s.managers.map((m) => (m === current ? updated : m)) };
  return usable ? discoverNodes(next, id) : { id, store: next };
}
export function disableManager(s: Store, id: string): Change {
  const current = s.managers.find((m) => m.id === id);
  if (!current) return { store: s, error: "missing" };
  if (current.state === "disabled") return { store: s, id };
  return {
    id,
    store: {
      ...s,
      managers: s.managers.map((m) =>
        m.id === id
          ? {
              ...m,
              revision: m.revision + 1,
              state: "disabled",
              profiles: [],
              verifiedRevision: null,
              detail: null,
            }
          : m,
      ),
    },
  };
}
/** Simulated inventory response from the configured provider. Stable node IDs keep one capacity ledger across runtime profiles. */
export function discoverNodes(s: Store, id: string): Change {
  const gate = managerGate(s, id);
  if (gate) return { store: s, error: gate };
  const m = s.managers.find((v) => v.id === id)!;
  const key = sourceIdentity(m);
  const nodes = s.resources.filter((r) => r.managerId === id && r.sourceKey === key);
  const reported = (r: Resource): Resource => ({
    ...r,
    managerRevision: m.revision,
    seen: s.clock,
    reportedProfiles: r.reportedProfiles ?? r.profiles,
    profiles: (r.reportedProfiles ?? r.profiles).filter((b) => m.profiles.includes(b)),
    settings: defaultSettings(r.backend, m, r.settings),
  });
  if (nodes.length)
    return {
      id,
      store: { ...s, resources: s.resources.map((r) => (nodes.includes(r) ? reported(r) : r)) },
    };
  const count = m.kind === "kubernetes" ? 2 : 1;
  const discoveredNodes: Resource[] = Array.from({ length: count }, (_, index) => {
    const seq = s.serial + index + 1,
      capacity = { cpu: 8, memory: 16, disk: 96 };
    const reportedProfiles: Backend[] =
      m.kind === "kubernetes"
        ? [m.kind, index === 0 ? "gvisor" : "kata"]
        : m.kind === "docker"
          ? [m.kind, "gvisor", "kata"]
          : [m.kind];
    return {
      id: "node-" + seq.toString(16),
      name: m.kind === "kubernetes" ? m.name + " / worker-" + (index + 1) : m.name,
      sourceKey: key,
      reportedProfiles,
      profiles: reportedProfiles.filter((b) => m.profiles.includes(b)),
      backend: m.kind,
      address: m.kind === "kubernetes" ? "worker-" + (index + 1) : m.config.endpoint,
      managerId: id,
      managerRevision: m.revision,
      capacity,
      collector: m.kind === "ssh" ? "ssh" : "runner",
      capture: { workspaceDiff: m.kind !== "ssh", egress: m.kind !== "ssh" && m.kind !== "local" },
      admitted: true,
      seen: s.clock,
      measuredCapacity: m.kind === "ssh" ? null : { ...capacity },
      samples:
        m.kind === "ssh"
          ? []
          : [{ at: s.clock, cpu: 24 + index * 9, memory: 31 + index * 5, disk: 18 + index * 3 }],
      settings: defaultSettings(m.kind, m),
    };
  });
  return {
    id,
    store: { ...s, serial: s.serial + count, resources: [...s.resources, ...discoveredNodes] },
  };
}
