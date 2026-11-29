import type { Backend, Resource } from "./model";
import type { Manager } from "./infrastructure";
import type { T } from "./ui";
type Family = { id: string; label: (t: T) => string; backends: Backend[] };
export const families: Family[] = [
  { id: "local", label: (t) => t("本机 Shell", "Local Shell"), backends: ["local"] },
  { id: "containers", label: (t) => t("容器", "Containers"), backends: ["docker", "kubernetes"] },
  { id: "isolated", label: (t) => t("隔离容器", "Isolated containers"), backends: ["gvisor", "kata"] },
  { id: "ssh", label: (t) => t("SSH 主机", "SSH hosts"), backends: ["ssh"] },
  { id: "microvm", label: () => "MicroVM", backends: ["firecracker"] },
  { id: "windows", label: () => "Windows VM", backends: ["windows"] },
];
export const familyOf = (b: Backend) => families.find((f) => f.backends.includes(b))!;
export function defaultSettings(
  b: Backend,
  manager?: Manager,
  target?: Resource["settings"],
): NonNullable<Resource["settings"]> {
  return {
    location: target?.location ?? "default",
    workspace: target?.workspace ?? (b === "windows" ? "C:\\workspace" : "/workspace"),
    namespace: manager?.kind === "kubernetes" ? manager.config.scope : "",
    user: target?.user ?? (manager?.kind === "ssh" ? manager.config.scope : "runner"),
    port: target?.port ?? 22,
    runtime: {
      local: "native",
      docker: "runc",
      kubernetes: "",
      gvisor: manager?.config.gvisorHandler || "runsc",
      kata: manager?.config.kataHandler || "kata-qemu",
      ssh: "OpenSSH",
      firecracker: "Firecracker / KVM",
      windows: manager?.config.mode === "hyperv" ? "Hyper-V" : "QEMU / KVM",
    }[b],
  };
}
