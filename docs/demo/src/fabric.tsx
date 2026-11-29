import { ProjectPicker } from "./project-scope";
import { useRef, useState } from "react";
import { Cable, CheckCheck, ChevronLeft, Gauge, Network, Pencil, Plus } from "lucide-react";
import { go, useDesk } from "./context";
import { Definition, Empty, Flag, SearchField, useChange, ViewTabs } from "./controls";
import { Action, age, Dialog, Field, icons, Panel, Pick, time, Title, useWords, type T } from "./ui";
import { backendNames, metrics } from "./model";
import {
  isContainerProvider,
  supportsLifecycle,
  providerGuidance,
  providerName,
  providerPolicy,
  policySize,
  type ProviderAdapter,
  type IsolationProfile,
} from "./provider-policy";
import { fleetCapacity, ManagerNodes, reportedNodes } from "./manager-nodes";
import {
  addCluster,
  connectionDefaults,
  disableManager,
  managerKinds,
  managerNames,
  modes,
  probeManager,
  saveManager,
  verified,
  type Connection as ManagerConnection,
  type Manager,
  type ManagerInput,
  type ManagerKind,
  type ManagerState,
  type ProbeIssue,
  type ProbeOutcome,
} from "./infrastructure";

type ConnectionStatus = ManagerState | "partial";
function connectionStatus(m: Manager): ConnectionStatus {
  return verified(m) && m.detail ? "partial" : m.state;
}
function statusLabel(state: ConnectionStatus, t: T) {
  return {
    draft: t("待验证", "Unverified"),
    verified: t("已验证", "Verified"),
    failed: t("验证失败", "Verification failed"),
    disabled: t("已停用", "Disabled"),
    partial: t("部分能力可用", "Partial capabilities"),
  }[state];
}
export function ManagerBadge({ state }: { state: ConnectionStatus }) {
  const t = useWords();
  return (
    <Flag
      tone={
        state === "verified"
          ? "good"
          : state === "failed"
            ? "bad"
            : state === "draft" || state === "partial"
              ? "warn"
              : "neutral"
      }
    >
      {statusLabel(state, t)}
    </Flag>
  );
}
const probeReason = (v: ProbeIssue, t: T) =>
  ({
    endpoint: t(
      "请检查 API 地址、socket 路径或执行器标识。",
      "Check the API endpoint, socket path or runner ID.",
    ),
    mode: t("连接方式与适配器不匹配。", "Connection mode does not match this adapter."),
    profile: t(
      "此端点需要一个普通创建的固定隔离配置。",
      "This endpoint requires one pinned isolation profile for regular creates.",
    ),
    shape: t(
      "请录入黄金模板实际发布的 CPU、内存和磁盘规格。",
      "Enter the CPU, memory and disk size published with the golden template.",
    ),
    identity: t("缺少有效的身份或凭据引用。", "A valid identity or credential reference is required."),
    trust: t("需要 CA 或 SSH 主机信任清单的引用。", "A CA or SSH host trust reference is required."),
    scope: t("缺少该管理器的执行范围或来宾配置。", "Supply the execution scope or guest profile."),
    unreachable: t("模拟探测无法到达管理器。", "The simulated probe could not reach the manager."),
    forbidden: t(
      "身份可识别，模拟控制权限检查未通过。",
      "Identity recognized, but the simulated control permissions check failed.",
    ),
    runtimeMissing: t(
      "所需的节点运行时或来宾执行器未就绪。",
      "Required node runtime or guest runner is unavailable.",
    ),
    handlersMissing: t(
      "基础容器可用，声明的 gVisor / Kata 处理器未通过探测。",
      "Standard containers are available; the declared isolation handlers did not pass the probe.",
    ),
    gvisorMissing: t(
      "gVisor 处理器未就绪，其余已验证运行类型可用。",
      "The gVisor handler is unavailable. Other verified profiles remain available.",
    ),
    kataMissing: t(
      "Kata 处理器未就绪，其余已验证运行类型可用。",
      "The Kata handler is unavailable. Other verified profiles remain available.",
    ),
  })[v];
function fields(m: ManagerInput, t: T) {
  const kind = m.kind;
  if (m.config.adapter === "opensandbox")
    return {
      endpoint: t("OpenSandbox 生命周期端点", "OpenSandbox Lifecycle endpoint"),
      credential: t("OpenSandbox API 密钥引用", "OpenSandbox API key reference"),
      scope:
        kind === "firecracker"
          ? t("已发布黄金模板 ID", "Published golden template ID")
          : kind === "kubernetes"
            ? t("服务端命名空间", "Server namespace")
            : "",
    };
  return {
    endpoint:
      kind === "docker"
        ? t("Docker daemon API 地址", "Docker daemon endpoint")
        : kind === "kubernetes"
          ? t("Kubernetes API Server", "Kubernetes API server")
          : kind === "ssh"
            ? t("SSH 连接器标识", "SSH connector ID")
            : kind === "windows"
              ? t("虚拟化管理端点", "Virtualization management endpoint")
              : t("节点执行器标识", "Node runner ID"),
    credential:
      kind === "docker"
        ? t("客户端证书与私钥引用", "Client certificate and key reference")
        : kind === "kubernetes"
          ? t("Kubeconfig 或 ServiceAccount 引用", "Kubeconfig or ServiceAccount reference")
          : kind === "ssh"
            ? t("SSH 身份凭据引用", "SSH identity reference")
            : t("执行器身份引用", "Runner identity reference"),
    scope: {
      local: t("本机工作区策略", "Local workspace policy"),
      docker: "",
      kubernetes: t("授权命名空间", "Authorized namespace"),
      ssh: t("默认远端账号", "Default remote account"),
      firecracker: t("内核与根盘模板", "Kernel and root disk profile"),
      windows: t("来宾镜像与执行器模板", "Guest image and runner profile"),
    }[kind],
  };
}
function prerequisites(m: ManagerInput, t: T) {
  if (m.config.adapter === "opensandbox")
    return t(
      "验证 Lifecycle API 身份、已部署的 Server 配置及执行回执。",
      "Verify Lifecycle API credentials, the deployed Server profile and a sandbox execution receipt.",
    );
  const kind = m.kind;
  const checks: Record<ManagerKind, string> = {
    local: t(
      "实际运行 Shell 的工作站须登记执行器，并允许其访问配置的工作目录。",
      "Enroll the runner on the workstation that will execute the shell and verify its workspace permissions.",
    ),
    docker: t(
      "本机连接检查 socket 权限，远程连接校验服务端 CA 和客户端证书。隔离运行时还需在该 Engine 上可用。",
      "Check local socket permissions or the remote engine’s CA and client certificate. Each selected isolation runtime must be available on that engine.",
    ),
    kubernetes: t(
      "凭据需要目标命名空间的工作负载权限。gVisor 和 Kata 还需可用的 RuntimeClass，并在候选节点验证处理器。",
      "Verify workload permissions in the target namespace. For gVisor or Kata, verify the RuntimeClass and its handler on eligible nodes.",
    ),
    ssh: t(
      "连接器使用远端账号、身份凭据和已信任的主机密钥。并发通道由连接器上报，目标主机指标需要独立采集。",
      "The connector uses the account, identity and trusted host keys. It reports its channels. Target host metrics require their own collector.",
    ),
    firecracker: t(
      "Linux 节点执行器需要访问 KVM、来宾内核和根盘。启用网络时需 TUN/TAP 权限，执行命令需要来宾执行器回执。",
      "Verify KVM access, the guest kernel and root disk on the Linux node. Networking needs TUN/TAP, and commands need a guest runner receipt.",
    ),
    windows: t(
      "验证 Hyper-V 或 QEMU/KVM 的虚拟机管理权限、Windows 镜像以及来宾执行器。接入已有主机也可选 SSH。",
      "Verify Hyper-V or QEMU/KVM management permissions, a Windows image and the guest runner. Existing hosts can also use the SSH connector.",
    ),
  };
  return checks[kind];
}
function managerFilters({
  group = "",
  kind = "",
  state = "",
  q = "",
  project = "",
}: Record<string, string>) {
  return { group, kind, state, q, project };
}
function ManagerForm({ old, kind, close }: { old?: Manager; kind: ManagerKind; close: () => void }) {
  const { route, store } = useDesk(),
    apply = useChange(),
    t = useWords();
  const [draft, set] = useState<ManagerInput>(() =>
    old
      ? { ...old, config: { ...old.config } }
      : {
          clusterId: store.clusters.find((g) => g.id === route.params.group)?.id ?? store.clusters[0].id,
          name: "",
          kind,
          config: connectionDefaults(kind),
        },
  );
  const c = draft.config,
    f = fields(draft, t);
  const lifecycle = c.adapter === "opensandbox";
  function field<K extends keyof ManagerConnection>(key: K, value: ManagerConnection[K]) {
    set({ ...draft, config: { ...c, [key]: value } });
  }
  const auth = draft.kind !== "docker" || c.mode !== "socket";
  return (
    <Dialog
      title={old ? t("编辑管理器", "Edit manager") : t("接入资源管理器", "Register a resource manager")}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(
            (s) => saveManager(s, draft, old?.id),
            (id) => {
              close();
              go("managers", id, managerFilters(route.params));
            },
          );
        }}
      >
        <div className="sb-formgrid">
          {!old && (
            <Field title={t("所属分组", "Manager group")}>
              <Pick
                test="manager-group"
                label={t("所属分组", "Manager group")}
                value={draft.clusterId}
                change={(clusterId) => set({ ...draft, clusterId })}
                options={store.clusters.map((item) => [item.id, item.name])}
              />
            </Field>
          )}
          <Field title={t("管理器名称", "Manager name")}>
            <input
              required
              data-testid="manager-name"
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
          </Field>
          <Field title={t("管理器类型", "Manager type")}>
            {old ? (
              <input readOnly value={managerNames[draft.kind]} />
            ) : (
              <Pick
                test="manager-kind"
                label={t("管理器类型", "Manager type")}
                value={draft.kind}
                change={(v) =>
                  set({
                    ...draft,
                    kind: v as ManagerKind,
                    config: connectionDefaults(v as ManagerKind),
                  })
                }
                options={managerKinds.map((k) => [k, managerNames[k]])}
              />
            )}
          </Field>
          <Field title={t("接入适配器", "Provider adapter")}>
            {supportsLifecycle(draft.kind) ? (
              <Pick
                test="manager-adapter"
                label={t("接入适配器", "Provider adapter")}
                value={c.adapter ?? "native"}
                change={(value) =>
                  set({ ...draft, config: connectionDefaults(draft.kind, value as ProviderAdapter) })
                }
                options={[
                  ["native", t("原生接入", "Native")],
                  ["opensandbox", "OpenSandbox Lifecycle API"],
                ]}
              />
            ) : (
              <input readOnly value={t("原生接入", "Native")} />
            )}
          </Field>
          <Field title={t("连接方式", "Connection mode")}>
            <Pick
              test="manager-mode"
              label={t("连接方式", "Connection mode")}
              value={c.mode}
              change={(v) =>
                set({
                  ...draft,
                  config: {
                    ...c,
                    mode: v,
                    endpoint:
                      draft.kind === "docker"
                        ? v === "socket"
                          ? "unix:///var/run/docker.sock"
                          : ""
                        : c.endpoint,
                  },
                })
              }
              options={lifecycle ? [["lifecycle", "OpenSandbox Lifecycle API"]] : modes[draft.kind]}
            />
          </Field>
          <Field title={f.endpoint}>
            <input
              data-testid="manager-endpoint"
              value={c.endpoint}
              onChange={(e) => field("endpoint", e.target.value)}
              placeholder={
                lifecycle
                  ? "https://sandbox.example.invalid"
                  : draft.kind === "kubernetes"
                    ? "https://cluster.example.invalid:6443"
                    : draft.kind === "docker"
                      ? "tcp://engine.example.invalid:2376"
                      : "runner-01"
              }
            />
          </Field>
          {auth && (
            <Field title={f.credential}>
              <input
                data-testid="manager-credential"
                value={c.credentialRef}
                onChange={(e) => field("credentialRef", e.target.value)}
                placeholder="vault/team/identity"
              />
            </Field>
          )}
          {(draft.kind === "ssh" || (draft.kind === "docker" && c.mode === "tls")) && (
            <Field
              title={
                draft.kind === "ssh"
                  ? t("known_hosts 引用", "Known hosts reference")
                  : t("服务端 CA 引用", "Server CA reference")
              }
            >
              <input
                data-testid="manager-trust"
                value={c.trustRef}
                onChange={(e) => field("trustRef", e.target.value)}
                placeholder="trust/team"
              />
            </Field>
          )}
          {f.scope && (
            <Field title={f.scope}>
              <input
                data-testid="manager-scope"
                value={c.scope}
                onChange={(e) => field("scope", e.target.value)}
              />
            </Field>
          )}
          {draft.kind === "kubernetes" && !lifecycle && (
            <Field title={t("已有预热池引用（选填）", "Existing warm pool reference (optional)")}>
              <input
                data-testid="manager-warm-pool"
                value={c.warmPoolRef ?? ""}
                onChange={(e) => field("warmPoolRef", e.target.value)}
                placeholder="sandboxes/warm-workers"
              />
            </Field>
          )}
          {isContainerProvider(draft.kind) && lifecycle && (
            <Field title={t("服务端固定隔离配置", "Pinned server isolation")}>
              <Pick
                label={t("服务端固定隔离配置", "Pinned server isolation")}
                test="manager-isolation"
                value={c.isolationProfile ?? "standard"}
                change={(value) => field("isolationProfile", value as IsolationProfile)}
                options={[
                  ["standard", t("标准容器", "Standard containers")],
                  ["gvisor", "gVisor"],
                  ["kata", "Kata"],
                ]}
              />
            </Field>
          )}
          {isContainerProvider(draft.kind) && !lifecycle && (
            <>
              <Field title={t("gVisor 处理器（选填）", "gVisor handler (optional)")}>
                <input
                  data-testid="gvisor-handler"
                  value={c.gvisorHandler}
                  placeholder="runsc"
                  onChange={(e) => field("gvisorHandler", e.target.value)}
                />
              </Field>
              <Field title={t("Kata 处理器（选填）", "Kata handler (optional)")}>
                <input
                  data-testid="kata-handler"
                  value={c.kataHandler}
                  placeholder="kata-qemu"
                  onChange={(e) => field("kataHandler", e.target.value)}
                />
              </Field>
            </>
          )}
        </div>
        {lifecycle && draft.kind === "firecracker" && (
          <>
            <h3 className="cp-section-title">
              {t("上游黄金模板的固定规格", "Fixed upstream template size")}
            </h3>
            <div className="sb-sizefields">
              {metrics.map((k) => (
                <Field
                  key={k}
                  title={
                    k === "cpu"
                      ? "vCPU"
                      : k === "memory"
                        ? t("内存 (GiB)", "RAM (GiB)")
                        : t("磁盘 (GiB)", "Disk (GiB)")
                  }
                >
                  <input
                    type="number"
                    step="any"
                    min="0"
                    data-testid={"manager-shape-" + k}
                    value={c.fixedShape?.[k] || ""}
                    onChange={(e) =>
                      field("fixedShape", {
                        cpu: 0,
                        memory: 0,
                        disk: 0,
                        ...c.fixedShape,
                        [k]: Number(e.target.value),
                      })
                    }
                  />
                </Field>
              ))}
            </div>
          </>
        )}
        <p className="sb-help" data-testid="manager-policy-preview">
          {providerGuidance(draft, t)}
        </p>
        <p className="sb-help">{prerequisites(draft, t)}</p>
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button className="sb-submit" data-testid="manager-save">
            {t("保存配置", "Save configuration")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function GroupForm({ close }: { close: () => void }) {
  const t = useWords(),
    apply = useChange();
  const [name, setName] = useState("");
  return (
    <Dialog title={t("新建管理器分组", "New manager group")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(
            (s) => addCluster(s, name),
            (id) => {
              close();
              go("managers", "", { group: id });
            },
          );
        }}
      >
        <Field title={t("分组名称", "Group name")}>
          <input
            required
            data-testid="group-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button className="sb-submit" type="submit" data-testid="group-save">
            {t("创建分组", "Create group")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Connection({ m, edit }: { m: Manager; edit: () => void }) {
  const { store } = useDesk(),
    t = useWords(),
    apply = useChange();
  const [probe, setProbe] = useState<{ revision: number; outcome: ProbeOutcome } | null>(null);
  const verifyButton = useRef<HTMLButtonElement>(null);
  const outcome = probe?.revision === m.revision ? probe.outcome : "success";
  const c = m.config,
    f = fields(m, t);
  const policy = providerPolicy(m);
  const mode =
    c.adapter === "opensandbox"
      ? "OpenSandbox Lifecycle API"
      : (modes[m.kind].find(([id]) => id === c.mode)?.[1] ?? c.mode);
  const profileChecks = policy.runtimes.map((backend) => ({
    backend,
    handler:
      policy.adapter === "opensandbox"
        ? t("服务端配置", "Server profile")
        : backend === "gvisor"
          ? c.gvisorHandler
          : backend === "kata"
            ? c.kataHandler
            : mode,
  }));
  const projects = store.projects.filter((p) => p.managerIds.includes(m.id));
  const optionalOutcome: Array<[string, string]> = [];
  if (policy.runtimes.includes("gvisor") && policy.runtimes.includes("kata"))
    optionalOutcome.push(
      ["noGvisor", t("仅 gVisor 处理器不可用", "Only gVisor handler unavailable")],
      ["noKata", t("仅 Kata 处理器不可用", "Only Kata handler unavailable")],
    );
  return (
    <div className="cp-two manager-connection">
      <Panel>
        <div className="sb-cardhead">
          <h2>
            <Cable size={17} />
            {t("连接配置", "Connection settings")}
          </h2>
          <Action small test="manager-edit" onPress={edit}>
            <Pencil size={14} />
            {t("编辑配置", "Edit configuration")}
          </Action>
        </div>
        <div className="cp-padded">
          <Definition
            items={[
              [
                t("所属分组", "Manager group"),
                store.clusters.find((v) => v.id === m.clusterId)?.name ?? m.clusterId,
              ],
              [t("管理器类型", "Manager type"), managerNames[m.kind]],
              [t("接入适配器", "Provider adapter"), providerName(m, t)],
              [t("连接方式", "Connection mode"), mode],
              [f.endpoint, c.endpoint || "—"],
              [
                t("身份凭据引用", "Identity reference"),
                c.credentialRef ||
                  (m.kind === "docker" && c.mode === "socket"
                    ? t("本地 socket 权限", "Local socket permissions")
                    : "—"),
              ],
              ...(c.trustRef
                ? [[t("信任引用", "Trust reference"), c.trustRef] as [string, string]]
                : []),
              ...(f.scope ? [[f.scope, c.scope || "—"] as [string, string]] : []),
              ...(m.kind === "kubernetes" && policy.adapter === "native"
                ? [
                    [t("预热池引用（可选）", "Optional warm pool reference"), c.warmPoolRef || "—"] as [
                      string,
                      string,
                    ],
                  ]
                : []),
              [t("配置代次", "Configuration revision"), "v" + m.revision],
              [
                t("已授权项目", "Granted projects"),
                projects.length ? (
                  <span className="fabric-tags">
                    {projects.map((p) => (
                      <button
                        key={p.id}
                        className="fabric-chip"
                        onClick={() => go("projects", p.id, { project: p.id })}
                      >
                        {p.name}
                      </button>
                    ))}
                  </span>
                ) : (
                  t("暂无授权", "No grants")
                ),
              ],
            ]}
          />
          <h3 className="cp-section-title">{t("启动要求", "Launch requirements")}</h3>
          <p className="sb-help" data-testid="manager-policy">
            {providerGuidance(m, t)}
          </p>
          {policy.preset && (
            <Definition
              items={[
                [
                  policy.templateId
                    ? t("模板引用（templateId）", "Template reference (templateId)")
                    : t("推荐启动镜像", "Suggested boot image"),
                  <code data-testid="manager-preset-artifact">{policy.preset.image}</code>,
                ],
                [
                  policy.fixedShape
                    ? t("固定规格", "Fixed allocation")
                    : t("可用的最小规格", "Minimum allocation"),
                  policySize(policy.preset.size, t),
                ],
              ]}
            />
          )}
        </div>
      </Panel>
      <Panel>
        <div className="sb-cardhead">
          <h2>
            <CheckCheck size={17} />
            {t("连接验证与能力", "Connection health and capabilities")}
          </h2>
          <span data-testid="manager-health">
            <ManagerBadge state={connectionStatus(m)} />
          </span>
        </div>
        <div className="cp-padded">
          <Definition
            items={[
              [
                t("上次验证", "Last probe"),
                m.checkedAt === null
                  ? "—"
                  : time(m.checkedAt) + " · " + age(store.clock, m.checkedAt, t),
              ],
              [
                t("已验证配置代次", "Verified revision"),
                m.verifiedRevision === null ? "—" : "v" + m.verifiedRevision,
              ],
            ]}
          />
          <ul className="manager-profiles" aria-label={t("运行类型验证", "Runtime verification")}>
            {profileChecks.map((p) => {
              const active = verified(m, p.backend);
              return (
                <li key={p.backend}>
                  <span>
                    {backendNames[p.backend]} <code>{p.handler}</code>
                  </span>
                  <Flag tone={active ? "good" : "neutral"}>
                    {active
                      ? t("已通过", "Passed")
                      : verified(m)
                        ? t("不可用", "Unavailable")
                        : t("未验证", "Unverified")}
                  </Flag>
                </li>
              );
            })}
          </ul>
          {m.detail && (
            <p className="sb-error" role="status">
              {probeReason(m.detail, t)}
            </p>
          )}
          <p className="sb-help">{prerequisites(m, t)}</p>
          <Field title={t("模拟验证结果", "Simulated probe outcome")}>
            <Pick
              label={t("模拟验证结果", "Simulated probe outcome")}
              test="manager-outcome"
              value={outcome}
              change={(v) => setProbe({ revision: m.revision, outcome: v as ProbeOutcome })}
              options={[
                ["success", t("连接、权限、运行时就绪", "Connected, authorized, runtime ready")],
                ["offline", t("端点不可达", "Endpoint unreachable")],
                ["forbidden", t("控制权限不足", "Insufficient permissions")],
                ["runtime", t("运行时或处理器不可用", "Runtime or handler unavailable")],
                ...optionalOutcome,
              ]}
            />
          </Field>
          <div className="manager-controls">
            <Action
              primary
              ref={verifyButton}
              test="manager-verify"
              onPress={() => apply((s) => probeManager(s, m.id, outcome, m.revision))}
            >
              <CheckCheck size={15} />
              {m.state === "disabled"
                ? t("重新启用并验证", "Enable and verify")
                : t("模拟验证接入", "Simulate verification")}
            </Action>
            <Action
              test="manager-disable"
              disabled={m.state === "disabled"}
              onPress={() => {
                if (apply((s) => disableManager(s, m.id))) verifyButton.current?.focus();
              }}
            >
              {t("停用管理器", "Disable manager")}
            </Action>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function ManagerDetail({ m, edit }: { m: Manager; edit: () => void }) {
  const { route, store } = useDesk(),
    t = useWords();
  const nodes = store.resources.filter((r) => r.managerId === m.id);
  const tab = route.params.tab === "nodes" || route.params.node ? "nodes" : "connection";
  const filters = managerFilters(route.params);
  return (
    <>
      <button className="sb-back" data-testid="manager-back" onClick={() => go("managers", "", filters)}>
        <ChevronLeft size={16} />
        {t("管理器清单", "Manager inventory")}
      </button>
      <Title
        heading={m.name}
        detail={m.id + " · " + managerNames[m.kind] + " · " + providerName(m, t)}
      />
      <ViewTabs
        label={t("管理器工作区", "Manager workspace")}
        test="manager-tab"
        value={tab}
        change={(value) => go("managers", m.id, { ...filters, tab: value })}
        options={[
          { id: "connection", label: t("连接与能力", "Connection and capabilities") },
          {
            id: "nodes",
            label: t("节点与容量", "Nodes and capacity"),
            count: reportedNodes(store, m).length,
          },
        ]}
      >
        {tab === "nodes" ? <ManagerNodes manager={m} nodes={nodes} /> : <Connection m={m} edit={edit} />}
      </ViewTabs>
    </>
  );
}

export function Managers() {
  const { store, route } = useDesk(),
    t = useWords();
  const [form, setForm] = useState<"" | "new" | "edit" | "group">("");
  const filters = managerFilters(route.params);
  const { group, kind, state, q, project: projectFilter } = filters;
  const granted = store.projects.find((p) => p.id === projectFilter)?.managerIds ?? [];
  const managers = store.managers.filter(
    (m) => (!group || m.clusterId === group) && (!projectFilter || granted.includes(m.id)),
  );
  const selected = store.managers.find((m) => m.id === route.id);
  const filter = (change: Record<string, string>) => go("managers", "", { ...filters, ...change });
  const term = q.trim().toLowerCase();
  const list = managers.filter(
    (m) =>
      (!kind || m.kind === kind) &&
      (!state || connectionStatus(m) === state) &&
      [m.name, m.id, m.config.endpoint, providerName(m, t)].some((value) =>
        value.toLowerCase().includes(term),
      ),
  );
  const nodesByManager = new Map(managers.map((m) => [m.id, reportedNodes(store, m)]));
  const nodes = [...nodesByManager.values()].flat();
  const fleet = fleetCapacity(store, nodes);
  const initialKind = managerKinds.includes(kind as ManagerKind) ? (kind as ManagerKind) : "docker";
  const groupOptions: [string, string][] = store.clusters.map((g) => [g.id, g.name]);
  if (group && !store.clusters.some((g) => g.id === group))
    groupOptions.push([group, t("未知分组", "Unknown group") + " · " + group]);
  return (
    <>
      {selected ? (
        <ManagerDetail key={selected.id} m={selected} edit={() => setForm("edit")} />
      ) : route.id ? (
        <Panel>
          <Empty
            action={
              <Action onPress={() => go("managers", "", filters)}>
                {t("查看管理器清单", "View managers")}
              </Action>
            }
          >
            {t("找不到此管理器。", "Manager not found.")}
          </Empty>
        </Panel>
      ) : (
        <>
          <Title
            heading={t("资源管理器", "Resource managers")}
            detail={t(
              "查看管理器的连接状态、已验证运行类型与自动上报的节点。",
              "Inspect provider connections, verified runtimes and reported nodes.",
            )}
          >
            <Action test="new-manager-group" onPress={() => setForm("group")}>
              <Plus size={14} />
              {t("新建分组", "New group")}
            </Action>
            <Action primary test="new-manager" onPress={() => setForm("new")}>
              <Cable size={16} />
              {t("接入管理器", "Add manager")}
            </Action>
          </Title>
          <div className="sb-stats">
            {[
              {
                icon: Cable,
                label: t("已接入管理器", "Configured managers"),
                value: managers.length,
                tone: "blue",
              },
              {
                icon: CheckCheck,
                label: t("已验证连接", "Verified connections"),
                value: managers.filter((m) => verified(m)).length,
                tone: "green",
              },
              {
                icon: Network,
                label: t("自动上报节点", "Reported nodes"),
                value: nodes.length,
                tone: "violet",
              },
              {
                icon: Gauge,
                label: t("托管节点可用 CPU", "Available managed CPU"),
                value: fleet.free.cpu + " vCPU",
                tone: "amber",
              },
            ].map(({ icon: Icon, label, value, tone }) => (
              <Panel key={tone} className="sb-stat">
                <span className={"sb-stat-icon " + tone}>
                  <Icon size={20} />
                </span>
                <div>
                  <span>{label}</span>
                  <strong>{value}</strong>
                </div>
              </Panel>
            ))}
          </div>
          <Panel className="sb-listpanel">
            <div className="cp-filterbar">
              <ProjectPicker
                label={t("按授权项目筛选管理器", "Filter managers by granted project")}
                allLabel={t("全部授权项目", "All granted projects")}
                test="managers-project"
                value={projectFilter}
                change={(project) => filter({ project })}
              />
              <SearchField
                label={t("搜索管理器或端点", "Search managers or endpoints")}
                value={q}
                onChange={(v) => filter({ q: v })}
                test="manager-search"
              />
              <Pick
                label={t("筛选管理器分组", "Filter by manager group")}
                test="manager-group-filter"
                value={group}
                change={(group) => filter({ group })}
                options={[["", t("全部分组", "All groups")], ...groupOptions]}
              />
              <Pick
                label={t("筛选管理器类型", "Manager type filter")}
                value={kind}
                test="manager-kind-filter"
                change={(v) => filter({ kind: v })}
                options={[
                  ["", t("全部类型", "All types")],
                  ...managerKinds.map((k): [string, string] => [k, managerNames[k]]),
                ]}
              />
              <Pick
                label={t("筛选连接状态", "Connection status filter")}
                value={state}
                test="manager-state-filter"
                change={(v) => filter({ state: v })}
                options={[
                  ["", t("全部状态", "All states")],
                  ...(["draft", "verified", "partial", "failed", "disabled"] as const).map(
                    (s): [string, string] => [s, statusLabel(s, t)],
                  ),
                ]}
              />
              <small>
                {t("匹配", "Matching")} {list.length} / {managers.length}
              </small>
            </div>
            <div className="sb-table-scroll">
              <table className="sb-table manager-table">
                <thead>
                  <tr>
                    {[
                      t("管理器 / 端点", "Manager / endpoint"),
                      t("授权项目", "Granted projects"),
                      t("连接状态", "Connection health"),
                      t("已验证运行类型", "Verified runtimes"),
                      t("就绪 / 上报节点", "Ready / reported nodes"),
                      t("调度预算", "Scheduling budget"),
                      t("最近验证", "Last verification"),
                    ].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((m) => {
                    const nodes = nodesByManager.get(m.id) ?? [],
                      totals = fleetCapacity(store, nodes),
                      Icon = icons[m.kind];
                    return (
                      <tr key={m.id}>
                        <td>
                          <button
                            className="sb-node"
                            data-testid={"manager-" + m.id}
                            onClick={() => go("managers", m.id, filters)}
                          >
                            <span className="sb-node-icon">
                              <Icon size={18} />
                            </span>
                            <span>
                              <strong>{m.name}</strong>
                              <small>{m.config.endpoint || "—"}</small>
                            </span>
                          </button>
                        </td>
                        <td>
                          {store.projects
                            .filter((p) => p.managerIds.includes(m.id))
                            .map((p) => p.name)
                            .join(" · ") || t("暂无授权", "No grants")}
                        </td>
                        <td>
                          <ManagerBadge state={connectionStatus(m)} />
                          <small className="cp-sub">
                            {managerNames[m.kind]} · v{m.revision}
                            {!group
                              ? " · " +
                                (store.clusters.find((v) => v.id === m.clusterId)?.name ?? m.clusterId)
                              : ""}
                          </small>
                        </td>
                        <td>
                          {m.profiles.map((b) => backendNames[b]).join(" · ") || "—"}
                          <small className="cp-sub">{providerName(m, t)}</small>
                        </td>
                        <td>
                          <button
                            className="sb-link"
                            data-testid={"manager-nodes-" + m.id}
                            onClick={() => go("managers", m.id, { ...filters, tab: "nodes" })}
                          >
                            {totals.ready} / {nodes.length}
                          </button>
                        </td>
                        <td>
                          {totals.metered ? (
                            <>
                              <b>{totals.capacity.cpu} vCPU</b>
                              <small className="cp-sub">
                                {t("内存", "Memory")} {totals.capacity.memory} GiB · {t("磁盘", "Disk")}{" "}
                                {totals.capacity.disk} GiB
                              </small>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{m.checkedAt === null ? "—" : time(m.checkedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!list.length && (
              <Empty>
                {managers.length || projectFilter
                  ? t("当前筛选没有匹配的管理器。", "No managers match the current filters.")
                  : group
                    ? t("此分组尚未接入管理器。", "This group has no managers yet.")
                    : t("尚未接入管理器。", "No managers have been configured yet.")}
              </Empty>
            )}
          </Panel>
        </>
      )}
      {(form === "new" || (form === "edit" && selected)) && (
        <ManagerForm
          kind={initialKind}
          old={form === "edit" ? selected : undefined}
          close={() => setForm("")}
        />
      )}
      {form === "group" && <GroupForm close={() => setForm("")} />}
    </>
  );
}
