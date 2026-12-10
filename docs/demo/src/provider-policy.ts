import type {
  ManagerInput,
  ManagerKind,
  ProbeIssue,
} from "./infrastructure.ts";
import type { Backend, Quantity } from "./model.ts";
import type { T } from "./ui";
export type ProviderAdapter = "native";
type Provider = Pick<ManagerInput, "kind" | "config">;
export const isContainerProvider = (kind: ManagerKind) =>
  kind === "docker" || kind === "kubernetes";
export function providerConfigurationIssue(m: Provider): ProbeIssue | null {
  return m.config.adapter === undefined || m.config.adapter === "native"
    ? null
    : "mode";
}
export function providerPolicy(m: Provider): {
  adapter: ProviderAdapter;
  runtimes: Backend[];
  preset?: { image: string; size: Quantity };
} {
  const runtimes: Backend[] = [m.kind];
  if (providerConfigurationIssue(m)) return { adapter: "native", runtimes: [] };
  if (isContainerProvider(m.kind)) {
    if (m.config.gvisorHandler) runtimes.push("gvisor");
    if (m.config.kataHandler) runtimes.push("kata");
  }
  return { adapter: "native", runtimes };
}
export function providerLaunchIssue(
  m: Provider,
  q: { backend: Backend; instance?: string; image?: string; size: Quantity },
) {
  return q.instance || providerPolicy(m).runtimes.includes(q.backend)
    ? null
    : ("managerRuntime" as const);
}
export function providerName(m: Provider, t: T) {
  return m.kind === "windows"
    ? m.config.mode === "hyperv"
      ? "Hyper-V"
      : "QEMU / KVM"
    : t("原生接入", "Native");
}
export function providerGuidance(m: Provider, t: T) {
  if (isContainerProvider(m.kind))
    return t(
      "管理器验证目标节点上实际可用的处理器。",
      "The manager verifies the configured handlers on eligible nodes.",
    );
  if (m.kind === "windows" || m.kind === "firecracker")
    return t(
      "平台从管理员导入的来宾镜像创建实例，核对实际启动与来宾就绪。",
      "Provision from an administrator-imported guest image and verify host allocation and guest readiness.",
    );
  return t(
    "项目通过已授权的工作站或 SSH 连接执行。",
    "Projects execute through the authorized workstation or SSH connection.",
  );
}
