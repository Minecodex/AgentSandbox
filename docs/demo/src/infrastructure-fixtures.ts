import {
  connectionDefaults,
  managerNames,
  type Cluster,
  type Manager,
  type ManagerKind,
} from "./infrastructure.ts";
import type { Backend } from "./model.ts";

export const managerForProfile = (cluster: string, b: Backend) =>
  "mgr-" + cluster + "-" + (b === "gvisor" || b === "kata" ? "kubernetes" : b);
function demoManager(clusterId: string, kind: ManagerKind, at: number): Manager {
  const c = connectionDefaults(kind);
  Object.assign(c, {
    credentialRef: "vault/" + clusterId + "/" + kind,
    trustRef: "trust/" + clusterId,
    scope: "sandboxes",
  });
  c.endpoint = {
    local: "workstation-01",
    docker: c.endpoint,
    kubernetes: "https://" + clusterId + ".example.invalid:6443",
    ssh: "ssh-connector-" + clusterId,
    firecracker: "kvm-runner-" + clusterId,
    windows: "qemu-provider-" + clusterId,
  }[kind];
  c.scope = {
    local: "/workspace",
    docker: "",
    kubernetes: "sandboxes",
    ssh: "runner",
    firecracker: "linux-tools-v1",
    windows: "windows-11-runner",
  }[kind];
  if (kind === "windows")
    Object.assign(c, {
      adapter: "opensandbox",
      mode: "lifecycle",
      endpoint: "https://windows.example.invalid",
      credentialRef: "vault/core/windows",
      scope: "",
    });
  if (kind === "kubernetes") {
    c.gvisorHandler = "gvisor";
    c.kataHandler = "kata-qemu";
  }
  return {
    id: managerForProfile(clusterId, kind),
    name: managerNames[kind] + " · " + clusterId,
    kind,
    clusterId,
    state: "verified",
    revision: 1,
    verifiedRevision: 1,
    checkedAt: at,
    detail: null,
    config: c,
    profiles: kind === "kubernetes" ? ["kubernetes", "gvisor", "kata"] : [kind],
  };
}
export function sampleInfrastructure(at: number) {
  const clusters: Cluster[] = [
    { id: "core", name: "Core cluster" },
    { id: "lab", name: "Lab cluster" },
  ];
  const managers: Manager[] = [];
  for (const kind of ["local", "docker", "kubernetes", "ssh", "firecracker", "windows"] as const)
    managers.push(demoManager("core", kind, at));
  for (const kind of ["docker", "ssh"] as const) managers.push(demoManager("lab", kind, at));
  for (const [slug, name] of [
    ["ci", "CI Engine"],
    ["release", "Release Engine"],
  ]) {
    const m = demoManager("core", "docker", at);
    managers.push({
      ...m,
      id: m.id + "-" + slug,
      name,
      config: { ...m.config, mode: "tls", endpoint: "tcp://" + slug + ".example.invalid:2376" },
    });
  }
  return { clusters, managers };
}
