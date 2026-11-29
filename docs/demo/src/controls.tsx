import { useId, type ReactNode } from "react";
import { CircleAlert, Search } from "lucide-react";
import type { Change } from "./control";
import type { InstancePhase, Quantity, Store } from "./model";
import { useDesk } from "./context";
import { useWords, type T } from "./ui";

export function reason(key: NonNullable<Change["error"]>, t: T) {
  const labels: Record<NonNullable<Change["error"]>, string> = {
    commandNotFound: t("此项目和沙箱下没有该命令 ID", "Command ID was not found in this project and sandbox"),
    commandUnavailable: t("无法连接并核对原执行器回执", "The original executor receipt is unavailable"),
    commandUnsupported: t("此调用缺少原生命令管理能力", "This call does not support native command management"),
    foregroundLogs: t("前台命令仅提供实时输出流", "Foreground commands provide a live output stream only"),
    invalidCursor: t("游标须指向日志中的 UTF-8 字节边界", "The cursor must point to a UTF-8 byte boundary in the log"),
    invalidMetadata: t("请检查 Metadata 键值和保留命名空间", "Check metadata keys, values and reserved namespaces"),
    invalidShell: t("请检查 Shell 会话、命令和工作目录", "Check the shell session, command and working directory"),
    shellUnavailable: t("无法连接原 Shell 会话", "The original shell session is unavailable"),
    shellUnsupported: t("持久 Shell 需要 Linux 驻留 Bash，Windows 与纯 SSH 不支持", "Persistent Shell requires a resident Linux Bash runner. Windows and plain SSH are unsupported."),
    serviceWorkspace:t("后台命令和内部探测需要可复用工作区","Background commands and internal probes require a reusable workspace"),
    serviceUnsupported:t("此目标缺少管理进程树的驻留执行器","This target has no resident process-tree supervisor"),
    invalidService:t("请检查服务名称、端口、路径、就绪时限或句柄","Check the service name, port, path, readiness timeout or handle"),
    invalidRunTimeout: t(
      "命令运行上限须为 1000 至 86400000 之间的整数毫秒",
      "Set a whole-number command runtime limit of 1,000 to 86,400,000 milliseconds",
    ),
    runTimeoutUnsupported: t(
      "此调用没有可核对停止回执的原命令执行器",
      "This call has no original command runner that can confirm a stop",
    ),
    ready: t("就绪", "Ready"),
    pending: t("等候首次握手", "Awaiting first handshake"),
    stale: t("节点心跳过期", "Node heartbeat stale"),
    draining: t("暂停接单", "Draining"),
    scope: t("项目尚未获准使用此管理器", "Manager not granted to this project"),
    connection: t(
      "请填写 SSH 主机、身份凭据引用和主机信任引用",
      "Supply the SSH host, identity reference and host trust reference",
    ),
    managerUnavailable: t(
      "所选或默认管理器不存在",
      "The selected or default manager could not be found",
    ),
    managerOffline: t("所选管理器的端点不可达", "The selected manager endpoint is unreachable"),
    managerRuntime: t("所选管理器不支持请求的运行类型", "The selected manager does not support the requested runtime"),
    managerUnverified: t("所选管理器的当前配置尚未验证", "The selected manager's current configuration has not been verified"),
    managerDisabled: t("所选管理器已停用", "The selected manager is disabled"),
    managerProbeFailed: t("所选管理器未通过端点验证", "The selected manager failed endpoint verification"),
    managerRequired: t("请选择管理器或配置项目默认值", "Select a manager or configure a project default"),
    placementConflict: t("管理器或节点与原绑定不符", "Manager or node conflicts with the original binding"),
    invalidNetwork: t("网络策略无效。允许清单须包含有效域名。", "Invalid network policy. Supply valid domains for an allowlist."),
    networkUnsupported: t(
      "此连接无法实施指定的出口限制或端口配置",
      "This attachment cannot enforce the requested egress restrictions or configure ports",
    ),
    resourceRecheck: t(
      "管理器配置已变更，请同步节点报告",
      "Manager revision changed. Sync the node report.",
    ),
    traceparent: t(
      "父 Trace 的格式无效，需要有效的 W3C 00 版 traceparent",
      "Enter a valid W3C version 00 traceparent",
    ),
    invalidKey: t(
      "幂等键需要 1–128 个可打印 ASCII 字符（不含空格）",
      "Use 1–128 printable ASCII characters without spaces for the idempotency key",
    ),
    idempotencyConflict: t(
      "该幂等键已用于其他请求内容",
      "This idempotency key was used with a different request",
    ),
    scenario: t(
      "此演练与当前接入方式或执行器不兼容",
      "This drill is unavailable for the selected connection or executor",
    ),
    providerMinimum: t(
      "请求低于管理器的最低启动规格",
      "The request is below this provider’s minimum launch size",
    ),
    providerShape: t(
      "模板标识或请求规格与管理器的固定启动配置不符",
      "Template or requested resources do not match the provider’s fixed launch profile",
    ),
    labels: t("标签需要唯一且非空的键及文本值", "Use unique non-empty label keys and string values"),
    target: t("尚无可用的执行节点", "No eligible reported node"),
    backend: t("执行方案不匹配", "Backend mismatch"),
    coverage: t("必需的工作区差异证据不可用", "Required workspace diff unavailable"),
    egressCoverage: t("必需的网络出口证据不可用", "Required egress evidence unavailable"),
    fileApiUnavailable: t(
      "该操作需要提供文件 API 的工作区",
      "This operation needs a workspace with a file API",
    ),
    noManagerGrant: t("该项目尚未获授权使用管理器", "This project has no granted manager"),
    capacity: t("资源剩余预算不足", "Insufficient resource budget"),
    invalid: t("请检查必填字段、名称和数值范围", "Check the required fields, names and limits"),
    invalidOutputs: t(
      "产物须使用唯一的工作区相对文件路径",
      "Use unique workspace-relative file paths for outputs",
    ),
    storageFull: t(
      "已知的必需文件超过项目产物存储可用额度或单文件上限",
      "Known required files exceed available project output storage or the single-file limit",
    ),
    invalidStoragePolicy: t(
      "存储和采集上限需要使用非负的整数字节数",
      "Storage and capture limits must be nonnegative whole bytes",
    ),
    outputUnsupported: t(
      "此目标缺少必需产物的文件读取通道",
      "The target has no file transport for required outputs",
    ),
    projectDisabled: t("项目已暂停调度", "Project admission paused"),
    quota: t("超出项目资源配额或当前占用", "Project quota or existing reservations exceed the limit"),
    concurrency: t("已达到项目并发上限", "Project concurrency limit reached"),
    credential: t("项目凭据不可用", "No active matching project credential"),
    instanceUnavailable: t(
      "实例未就绪、已到期或请求超过实例规格",
      "Instance unavailable, expired or too small",
    ),
    instanceBusy: t("实例已有执行占用工作区", "Instance workspace is busy"),
    sourceTransferUnavailable: t(
      "此目标尚未验证源码副本传输，可选择已有目标目录",
      "The target has no verified source transfer. Select an existing directory.",
    ),
    sourceInvalid: t(
      "源码来源无效，或此后端无法在目标目录就地执行",
      "Invalid workspace source or unsupported target directory",
    ),
    sourceLocked: t("此实例的源码来源已固定", "The source of this workspace is already fixed"),
    invalidWait: t(
      "等待上限需为 0 至 120000 之间的整数毫秒",
      "Set a whole-number wait limit of 0 to 120000 milliseconds",
    ),
    queueFull: t("此工作区的等待队列已满", "This workspace's wait queue is full"),
    workspaceUncertain: t("原操作的退出状态待核对", "The blocking operation's outcome is unconfirmed"),
    duplicate: t("项目内名称或标识已存在", "Name or ID already exists"),
    missing: t("记录不存在", "Record not found"),
    unsupported: t("该运行配置未提供此能力", "Unsupported by this runtime profile"),
    busy: t("有活动作业或待核对租约", "Active work or unconfirmed lease"),
    conflict: t("记录版本或状态已变化", "Record version or state changed"),
    expired: t("租约已到期或实例已终止", "Lease expired or instance terminated"),
  };
  return labels[key];
}
export function useChange() {
  const { commit, notify } = useDesk(),
    t = useWords();
  return (fn: (s: Store) => Change, after?: (id: string) => void) => {
    let result: Change | undefined;
    commit((s) => {
      result = fn(s);
      return result.store;
    });
    const change = result as Change | undefined;
    if (change?.error) {
      notify(reason(change.error, t));
      return false;
    }
    if (change) after?.(change.id ?? "");
    return Boolean(change);
  };
}
export function SearchField({
  label,
  value,
  onChange,
  test,
}: {
  label: string;
  value: string;
  onChange: (s: string) => void;
  test?: string;
}) {
  return (
    <label className="sb-search">
      <Search size={15} />
      <input
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={test}
      />
    </label>
  );
}
export const splitWords = (value: string) =>
  value
    .split(/[\s,，]+/)
    .map((x) => x.trim())
    .filter(Boolean);
export const sizeText = (s: Quantity) => s.cpu + " vCPU · " + s.memory + " GiB / " + s.disk + " GiB";
export type TabOption = { id: string; label: string; count?: number };
export function ViewTabs({
  options,
  value,
  change,
  label,
  test,
  className = "",
  children,
}: {
  options: TabOption[];
  value: string;
  change: (v: string) => void;
  label: string;
  test: string;
  className?: string;
  children: ReactNode;
}) {
  const group = useId();
  return (
    <>
      <div role="tablist" aria-label={label} className={`cp-tabs ${className}`}>
        {options.map((o, index) => (
          <button
            type="button"
            role="tab"
            key={o.id}
            id={group + o.id}
            aria-controls={group + "-panel"}
            aria-selected={value === o.id}
            tabIndex={value === o.id ? 0 : -1}
            data-testid={test + "-" + o.id}
            onClick={() => change(o.id)}
            onKeyDown={(e) => {
              let next = index;
              if (e.key === "ArrowRight") next = (index + 1) % options.length;
              else if (e.key === "ArrowLeft") next = (index + options.length - 1) % options.length;
              else if (e.key === "Home") next = 0;
              else if (e.key === "End") next = options.length - 1;
              else return;
              e.preventDefault();
              document.getElementById(group + options[next].id)?.focus();
              change(options[next].id);
            }}
          >
            {o.label}
            {o.count !== undefined && <small>{o.count}</small>}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-labelledby={group + value} id={group + "-panel"}>
        {children}
      </div>
    </>
  );
}
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="cp-empty">
      <CircleAlert size={19} />
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Flag({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "good" | "warn" | "bad" | "neutral" | "accent";
}) {
  return <span className={"cp-flag flag-" + tone}>{children}</span>;
}
export function InstanceBadge({ phase }: { phase: InstancePhase | "unknown" | "provisioning" }) {
  const t = useWords();
  const labels = {
    provisioning: t("准备中", "Provisioning"),
    running: t("运行中", "Running"),
    paused: t("已暂停", "Paused"),
    draining: t("回收中", "Reclaiming"),
    terminated: t("已终止", "Terminated"),
    unknown: t("待核对", "Unconfirmed"),
  };
  return (
    <Flag tone={phase === "running" ? "good" : phase === "terminated" ? "neutral" : "warn"}>
      {labels[phase]}
    </Flag>
  );
}
export function Definition({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="cp-defs">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export const taskName = (task: string | undefined, t: T) =>
  task === "shell" ? t("在持久 Shell 中运行", "Run in persistent shell")
    : task === "serve"
    ? t("启动后台 HTTP 命令", "Start background HTTP command")
    : task === "probeService"
      ? t("探测工作区 HTTP 应用", "Probe workspace HTTP application")
      : task === "package"
    ? t("构建工作区 ZIP", "Build workspace ZIP")
    : task === "verify"
      ? t("运行工作区测试", "Run workspace check")
      : task === "append"
        ? t("追加操作标记", "Append operation marker")
        : task === "write"
          ? t("编辑工作区文件", "Edit workspace file")
          : task === "inspect"
            ? t("读取工作区清单", "Inspect manifest")
            : task === "probe"
              ? t("检查依赖端点", "Check dependency endpoint")
              : t("同步测试夹具", "Sync test fixture");
