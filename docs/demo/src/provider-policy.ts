import type { ManagerInput, ManagerKind, ProbeIssue } from "./infrastructure.ts";
import type { Backend, Quantity } from "./model.ts";
import type { T } from "./ui";

export type ProviderAdapter = "native" | "opensandbox";
export type IsolationProfile = "standard" | "gvisor" | "kata";
export interface ProviderPolicy {
  adapter: ProviderAdapter;
  runtimes: Backend[];
  minimum?: Quantity;
  fixedShape?: Quantity;
  templateId?: string;
  preset?: { image: string; size: Quantity };
}
type Provider = Pick<ManagerInput, "kind" | "config">;
type Launch = { backend: Backend; image?: string; size: Quantity; instance?: string };
const units = ["cpu", "memory", "disk"] as const;
const windowsMinimum: Quantity = { cpu: 2, memory: 4, disk: 64 };
export const supportsLifecycle = (kind: ManagerKind) => kind !== "local" && kind !== "ssh";
export const isContainerProvider = (kind: ManagerKind) => kind === "docker" || kind === "kubernetes";

function validShape(value: Quantity | undefined): value is Quantity {
  return !!value && units.every((k) => Number.isFinite(value[k]) && value[k] > 0);
}

export function providerConfigurationIssue(m: Provider): ProbeIssue | null {
  const c = m.config;
  if (c.adapter === undefined || c.adapter === "native") return null;
  if (c.adapter !== "opensandbox" || !supportsLifecycle(m.kind) || c.mode !== "lifecycle") return "mode";
  if (isContainerProvider(m.kind)) {
    if (
      !["standard", "gvisor", "kata"].includes(c.isolationProfile ?? "standard") ||
      c.warmPoolRef?.trim()
    )
      return "profile";
  }
  if (m.kind === "firecracker") {
    if (!c.scope.trim()) return "scope";
    if (!validShape(c.fixedShape)) return "shape";
  }
  return null;
}

export function providerPolicy(m: Provider): ProviderPolicy {
  const c = m.config,
    adapter = c.adapter ?? "native";
  if (adapter === "native") {
    const runtimes: Backend[] = [m.kind];
    if (isContainerProvider(m.kind)) {
      if (c.gvisorHandler.trim()) runtimes.push("gvisor");
      if (c.kataHandler.trim()) runtimes.push("kata");
    }
    return { adapter, runtimes };
  }
  if (adapter !== "opensandbox" || !supportsLifecycle(m.kind)) return { adapter, runtimes: [] };
  if (isContainerProvider(m.kind)) {
    const pinned = c.isolationProfile ?? "standard";
    const runtimes: Backend[] =
      pinned === "standard" ? [m.kind] : pinned === "gvisor" || pinned === "kata" ? [pinned] : [];
    return { adapter, runtimes };
  }
  if (m.kind === "windows")
    return {
      adapter,
      runtimes: ["windows"],
      minimum: { ...windowsMinimum },
      preset: { image: "dockurr/windows:latest", size: { ...windowsMinimum } },
    };
  const templateId = c.scope.trim(),
    fixedShape = validShape(c.fixedShape) ? { ...c.fixedShape } : undefined;
  return {
    adapter,
    runtimes: ["firecracker"],
    templateId,
    fixedShape,
    preset: templateId && fixedShape ? { image: templateId, size: { ...fixedShape } } : undefined,
  };
}

export function providerLaunchIssue(m: Provider, q: Launch): "providerMinimum" | "providerShape" | null {
  if (q.instance || q.backend !== m.kind || m.config.adapter !== "opensandbox") return null;
  const { minimum, templateId, fixedShape } = providerPolicy(m);
  if (minimum && units.some((k) => !Number.isFinite(q.size[k]) || q.size[k] < minimum[k]))
    return "providerMinimum";
  if (
    m.kind === "firecracker" &&
    (!templateId ||
      q.image?.trim() !== templateId ||
      !fixedShape ||
      units.some((k) => q.size[k] !== fixedShape[k]))
  )
    return "providerShape";
  return null;
}

export function providerName(m: Provider, t: T): string {
  if (m.config.adapter !== "opensandbox") {
    if (m.kind === "windows") return m.config.mode === "hyperv" ? "Hyper-V" : "QEMU / KVM";
    return t("原生接入", "Native");
  }
  if (m.kind === "firecracker") return "OpenSandbox · Fast Sandbox";
  if (m.kind === "windows") return "OpenSandbox · Windows / QEMU";
  const profile = m.config.isolationProfile;
  return (
    "OpenSandbox · " +
    (profile === "gvisor"
      ? "gVisor"
      : profile === "kata"
        ? "Kata"
        : t("标准容器", "Standard containers"))
  );
}

export function policySize(size: Quantity, t: T) {
  return (
    size.cpu +
    " vCPU · " +
    size.memory +
    t(" GiB 内存 · ", " GiB RAM · ") +
    size.disk +
    t(" GiB 磁盘", " GiB disk")
  );
}

export function providerGuidance(m: Provider, t: T): string {
  const policy = providerPolicy(m);
  if (policy.minimum)
    return (
      t(
        "OpenSandbox 以 platform.os=windows 在 Linux KVM/QEMU 上启动来宾，最低规格为 ",
        "OpenSandbox launches the Windows guest on Linux KVM/QEMU with platform.os=windows. Minimum allocation is ",
      ) +
      policySize(policy.minimum, t) +
      t("。", ".")
    );
  if (policy.adapter === "opensandbox" && m.kind === "firecracker") {
    const shape = policy.fixedShape ? policySize(policy.fixedShape, t) : t("待配置", "unconfigured");
    return (
      t("黄金模板 ", "Golden template ") +
      (policy.templateId || "—") +
      t(" 固定规格为 ", " has a fixed allocation of ") +
      shape +
      t(
        "。创建时提交 templateId 和 timeout，镜像和规格由上游模板提供。",
        ". Create sends templateId and timeout. The upstream template supplies the image and machine size.",
      )
    );
  }
  if (policy.adapter === "opensandbox")
    return t(
      "这个 Lifecycle Server 的普通创建请求固定使用当前隔离配置。另一种隔离配置需要独立服务端点。",
      "Regular creates on this Lifecycle Server use its configured isolation profile. Each additional profile needs its own server endpoint.",
    );
  if (isContainerProvider(m.kind))
    return t(
      "管理器分别探测容器运行时及节点处理器，请求可选择已验证的运行类型。",
      "Each runtime and node handler is probed independently. Requests can select a verified runtime.",
    );
  if (m.kind === "windows")
    return t(
      "来宾规格由所选虚拟化平台、Windows 镜像和节点容量决定。",
      "Guest sizing depends on the selected hypervisor, Windows image and node capacity.",
    );
  if (m.kind === "firecracker")
    return t(
      "节点执行器按请求的内核、根盘和机器规格启动 MicroVM。",
      "The node runner starts the microVM with its kernel, root disk and requested machine size.",
    );
  return t(
    "连接沿用现有主机的工作环境与访问权限。",
    "Connections use the existing host environment and access permissions.",
  );
}
