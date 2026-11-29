import { filesForInstance, manifestPath, workspaceText } from "./workspace-source";
import { WorkspaceSourceSummary } from "./workspace-source-fields";
import { RunBadge, ServicesList } from "./service-console";
import { useState, type ReactNode } from "react";
import {
  Activity,
  Archive,
  Box,
  Clock3,
  CodeXml,
  FileJson,
  Globe2,
  Link2,
  Pause,
  Play,
  Plus,
  Square,
} from "lucide-react";
import { go, useDesk } from "./context";
import { CreateBox } from "./instance-form";
import { MetadataPanel } from "./metadata-panel";
import { ShellSessionsPanel } from "./shell-sessions-panel";
import { EnvironmentReleasePanel } from "./environment-release-panel";
import { metadataMatches } from "./sandbox-metadata";
import { Pager, pageBounds } from "./pager";
import { ProjectPicker } from "./project-scope";
import {
  activeWork,
  advanceDemoClock,
  supportsPause,
  supportsWorkspaceSnapshot,
  changeInstance,
  instancesFor,
  type InstanceRow,
  saveSnapshot,
  setNetworkPolicy,
} from "./control";
import {
  Definition,
  Empty,
  Flag,
  InstanceBadge,
  SearchField,
  taskName,
  ViewTabs,
  useChange,
} from "./controls";
import {
  backendNames,
  holdsLease,
  instanceFootprint,
  workspaceNote,
  workspaceRevision,
  type Instance,
  type Run,
} from "./model";
import {
  Action,
  deadline,
  Dialog,
  Field,
  Panel,
  Pick,
  time,
  Title,
  useWords,
  type T,
} from "./ui";
import { sizeText, splitWords } from "./controls";
import { NetworkFields } from "./network-fields";
import { networkPolicyLabel, recordNetworkPolicy, resolveNetworkPolicy } from "./network-policy";
import { providerObject } from "./provider-ledger";

type Placement = Pick<Instance, "managerId" | "managerName" | "externalId" | "origin">;

function placementOf(row: InstanceRow): Placement {
  return row.instance ?? row.run!.resource;
}
function managerLink(place: Placement) {
  return (
    <button className="sb-link" onClick={() => go("managers", place.managerId)}>
      {place.managerName || place.managerId}
    </button>
  );
}
function nodeLink(place: Placement, nodeId: string, nodeName: string) {
  return (
    <button
      className="sb-link"
      onClick={() =>
        go("managers", place.managerId, {
          tab: "nodes",
          node: nodeId,
        })
      }
    >
      {nodeName || nodeId}
    </button>
  );
}
function originName(origin: Placement["origin"], t: T) {
  return origin === "attached"
    ? t("接入已有环境", "Attached environment")
    : t("按需创建", "Provisioned");
}
function instanceName(row: InstanceRow, t: T) {
  if (row.instance) return row.instance.name;
  const run = row.run!;
  return run.resource.origin === "attached"
    ? run.request.connection?.host || t("工作站 Shell 连接", "Workstation shell")
    : run.image || backendNames[row.backend];
}
function BoxStatus({ phase, origin }: { phase: InstanceRow["phase"]; origin: Placement["origin"] }) {
  const t = useWords();
  if (origin !== "attached" || phase === "paused" || phase === "unknown")
    return <InstanceBadge phase={phase} />;
  return (
    <Flag tone={phase === "running" ? "good" : phase === "draining" ? "warn" : "neutral"}>
      {phase === "running"
        ? t("已连接", "Connected")
        : phase === "draining"
          ? t("正在断开", "Disconnecting")
          : t("已断开", "Disconnected")}
    </Flag>
  );
}
function historyName(v: Instance["history"][number]["action"], t: T) {
  return {
    create: t("创建沙箱实例", "Instance created"),
    attach: t("连接已有环境", "Environment connected"),
    detach: t("断开环境连接", "Environment disconnected"),
    restore: t("从快照恢复", "Restored from snapshot"),
    pause: t("暂停实例", "Paused"),
    resume: t("恢复运行", "Resumed"),
    renew: t("延长租期", "Lease extended"),
    terminate: t("手动终止", "Terminated by operator"),
    expire: t("到期回收", "Expired and reclaimed"),
    drain: t("等候活动作业退出", "Draining outstanding work"),
    network: t("更新网络设置", "Network settings updated"),
    metadata: t("修改沙箱 Metadata", "Sandbox metadata updated"),
    shellCreate: t("创建持久 Shell 会话", "Persistent shell created"),
    shellClose: t("关闭持久 Shell 会话", "Persistent shell closed"),
  }[v];
}
function Network({ i }: { i: Instance }) {
  const { store } = useDesk(),
    t = useWords(),
    apply = useChange();
  const [edit, setEdit] = useState(false),
    [policy, setPolicy] = useState(() => recordNetworkPolicy(i)),
    [ports, setPorts] = useState(i.ports.join(", "));
  const projectPolicy = store.projects.find((p) => p.id === i.project)?.defaults.network;
  const effective = resolveNetworkPolicy(projectPolicy, recordNetworkPolicy(i));
  const usable = i.phase === "running" && i.expires > store.clock && !activeWork(store, i.id).length;
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>
          <Globe2 size={17} />
          {t("网络与服务端点", "Network and service endpoints")}
        </h2>
        <Action
          small
          disabled={!usable}
          onPress={() => {
            setPolicy(recordNetworkPolicy(i));
            setPorts(i.ports.join(", "));
            setEdit(true);
          }}
        >
          {t("编辑网络设置", "Edit network")}
        </Action>
      </div>
      <div className="cp-padded">
        <Definition
          items={[
            [t("生效的出站策略", "Effective egress policy"), networkPolicyLabel(effective, t)],
          ]}
        />
        <h3 className="cp-section-title">{t("已声明服务端口", "Declared service ports")}</h3>
        {i.ports.map((p) => (
          <div className="cp-endpoint" key={p}>
            <Flag tone={i.phase === "running" ? "accent" : "neutral"}>{p}/TCP</Flag>
            <code>
              {i.phase === "running"
                ? "https://" + i.id + "-" + p + ".sandbox.example.invalid"
                : t("实例未运行，端点不可用", "Endpoint offline")}
            </code>
          </div>
        ))}
        {!i.ports.length && (
          <p className="sb-muted">
            {t("此实例没有声明服务端口。", "This instance has no declared ports.")}
          </p>
        )}
        <p className="cp-inset-note">
          {t(
            "地址和出口规则用于离线演示。修改适用于下一次 SDK 操作。",
            "Addresses and egress rules are simulated. Changes apply to the next SDK operation.",
          )}
        </p>
      </div>
      {edit && (
        <Dialog title={t("编辑网络设置", "Edit network")} close={() => setEdit(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              apply(
                (s) => setNetworkPolicy(s, i.project, i.id, policy, splitWords(ports).map(Number)),
                () => setEdit(false),
              );
            }}
          >
            <NetworkFields policy={policy} onChange={setPolicy} test="egress" />
            <Field title={t("服务端口（逗号分隔）", "Service ports (comma separated)")}>
              <input
                data-testid="service-ports"
                value={ports}
                onChange={(e) => setPorts(e.target.value)}
                placeholder="8000, 8080"
              />
            </Field>
            <div className="sb-footer-actions">
              <Action onPress={() => setEdit(false)}>{t("取消", "Cancel")}</Action>
              <button className="sb-submit" data-testid="save-network">
                {t("保存网络设置", "Save network")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </Panel>
  );
}
function ManagedDetail({ i, back }: { i: Instance; back: () => void }) {
  const { store, route } = useDesk(),
    t = useWords(),
    apply = useChange();
  const [dialog, setDialog] = useState<"" | "snapshot" | "renew" | "terminate">(""),
    [snapName, nameSnap] = useState(""),
    [extra, setExtra] = useState(15);
  const related = store.runs.filter((r) => r.sandbox === i.id && r.request.project === i.project),
    snaps = store.snapshots.filter((s) => s.source === i.id && s.project === i.project),
    busy = activeWork(store, i.id).length > 0,
    open = i.phase === "running" || i.phase === "paused";
  const attached = i.origin === "attached";
  const backendObject = providerObject(store, i.project, i.id);
  const pausable = !attached && supportsPause(i.backend),
    snapshotCapable = !attached && supportsWorkspaceSnapshot(i.backend);
  const serviceCount = related.filter((r) => r.request.background || r.request.task === "serve").length;
  const allowedTabs = [
    "activity", "workspace", "metadata", "shell",
    ...(!attached ? ["network", "snapshots"] : []),
    ...(serviceCount ? ["services"] : []),
  ];
  const tab = allowedTabs.includes(route.params.tab) ? route.params.tab : "summary";
  const artifactFields: Array<[string, ReactNode]> = [];
  if (attached) {
    artifactFields.push([t("连接方式", "Connection method"), backendNames[i.backend]]);
  } else {
    if (!i.templateId && !i.sourceSnapshot)
      artifactFields.push([
        t("配置来源", "Specification source"),
        t("项目内指定镜像和规格", "Inline project specification"),
      ]);
    if (i.templateId)
      artifactFields.push([
        t("模板版本", "Template revision"),
        <button
          className="sb-link"
          onClick={() => go("templates", i.templateId, { project: i.project })}
        >
          {i.templateName} · v{i.templateVersion}
        </button>,
      ]);
    artifactFields.push(
      [t("镜像或启动构件", "Image or boot artifact"), i.image],
      [t("规格 · CPU / RAM / 磁盘", "Size · CPU / RAM / disk"), sizeText(i.size)],
      [t("当前预留", "Current reservation"), sizeText(instanceFootprint(i))],
    );
    if (i.sourceSnapshot)
      artifactFields.push([
        t("来源快照", "Source snapshot"),
        <button
          className="sb-link"
          onClick={() => go("templates", i.sourceSnapshot, { project: i.project, tab: "snapshots" })}
        >
          {store.snapshots.find((s) => s.project === i.project && s.id === i.sourceSnapshot)?.name ??
            i.sourceSnapshot}
        </button>,
      ]);
  }
  if (i.namespace) artifactFields.push([t("命名空间", "Namespace"), i.namespace]);
  if (i.warmPoolRef) artifactFields.push([t("后端预热池", "Backend warm pool"), i.warmPoolRef]);
  const version = workspaceRevision(store, i);
  const sourcedFiles = i.workspaceSource ? filesForInstance(store, i) : undefined;
  return (
    <>
      <button className="sb-back" onClick={back}>
        {t("返回实例列表", "Back to instances")}
      </button>
      <Title heading={i.name} detail={i.id + " · " + backendNames[i.backend]}>
        {!attached &&
          (i.phase === "paused" ? (
            <Action
              test="resume-box"
              disabled={!pausable}
              onPress={() => apply((s) => changeInstance(s, i.project, i.id, "resume"))}
            >
              <Play size={14} />
              {t("恢复运行", "Resume")}
            </Action>
          ) : (
            <Action
              test="pause-box"
              disabled={i.phase !== "running" || busy || !pausable}
              onPress={() => apply((s) => changeInstance(s, i.project, i.id, "pause"))}
            >
              <Pause size={14} />
              {t("暂停实例", "Pause")}
            </Action>
          ))}
        <Action disabled={!open} onPress={() => setDialog("renew")}>
          <Clock3 size={14} />
          {attached ? t("延长连接", "Extend connection") : t("续租", "Extend lease")}
        </Action>
        <Action
          primary
          test="box-sdk"
          disabled={i.phase !== "running" || i.expires <= store.clock}
          onPress={() => go("sdk", "", { project: i.project, instance: i.id })}
        >
          <CodeXml size={15} />
          {t("打开 SDK 演示", "Open SDK simulation")}
        </Action>
      </Title>
      <div className="cp-instance-summary">
        <BoxStatus phase={i.phase} origin={i.origin} />
        <span>{originName(i.origin, t)}</span>
        <span>
          {t("管理器", "Manager")} {managerLink(i)}
        </span>
        <span>
          {t("实际节点", "Reported node")} {nodeLink(i, i.resourceId, i.resourceName)}
        </span>
        <span>
          {attached ? t("连接到期", "Connection expires") : t("租约截止", "Lease expires")}{" "}
          <code>{deadline(i.expires, store.clock)}</code>
        </span>
      </div>
      <ViewTabs
        test="box-tab"
        label={t("实例详情", "Instance detail")}
        value={tab}
        change={(v) => go("instances", i.id, { ...route.params, tab: v })}
        options={[
          { id: "summary", label: t("概况", "Overview") },
          {
            id: "workspace",
            label:
              attached && !i.workspaceSource
                ? t("作业输出", "Job output")
                : t("工作区与输出", "Workspace & output"),
          },
          ...(!attached
            ? [
                { id: "network", label: t("网络与端口", "Networking") },
                { id: "snapshots", label: t("快照", "Snapshots"), count: snaps.length },
              ]
            : []),
          { id: "metadata", label: "Metadata" },
          { id: "shell", label: t("Shell 会话", "Shell sessions") },
          ...(serviceCount ? [{ id: "services", label: t("后台命令", "Background commands"), count: serviceCount }] : []),
          { id: "activity", label: t("生命周期", "Lifecycle"), count: i.history.length },
        ]}
      >
        {tab === "summary" && (
          <div className="cp-two">
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Box size={17} />
                  {attached
                    ? t("连接详情", "Connection details")
                    : t("启动与预留", "Launch and reservation")}
                </h2>
              </div>
              <div className="cp-padded">
                <Definition
                  items={[
                    [
                      t("归属项目", "Project"),
                      <button
                        className="sb-link"
                        onClick={() => go("projects", i.project, { project: i.project })}
                      >
                        {store.projects.find((p) => p.id === i.project)?.name ?? i.project}
                      </button>,
                    ],
                    [
                      t("后端标识", "Backend ID"),
                      <code data-testid="box-external-id">{i.externalId}</code>,
                    ],
                    [
                      t("模拟后端报告", "Simulated provider report"),
                      backendObject
                        ? backendObject.state === "ready"
                          ? t("环境就绪", "Environment ready")
                          : backendObject.state === "detached"
                            ? t("连接已断开", "Connection detached")
                            : t("对象已删除", "Object deleted")
                        : t("历史记录未提供", "Unreported in historical data"),
                    ],
                    ...artifactFields,
                    [t("开始时间", "Started"), deadline(i.created, store.clock)],
                    [
                      attached ? t("连接有效期", "Connection lifetime") : t("当前租期", "Current lease"),
                      Math.round((i.expires - i.created) / 60_000) + " min",
                    ],
                  ]}
                />
                {i.workspaceSource && <WorkspaceSourceSummary source={i.workspaceSource} />}
                <p className="sb-help">
                  {attached
                    ? t(
                        "该连接的租约只管理此项目的访问。主机生命周期由所有者管理。",
                        "This lease controls project access. The host owner manages the machine lifecycle.",
                      )
                    : !pausable
                      ? t(
                          "此配置未启用暂停。工作区快照能力可在快照页核对。",
                          "Pause is disabled for this profile. Check the Snapshots tab for workspace capture support.",
                        )
                      : i.backend === "docker"
                        ? t(
                            "Docker 暂停会冻结工作负载并保留其预留容量。",
                            "Docker pause freezes the workload and retains its reservation.",
                          )
                        : t(
                            "MicroVM 暂停后保留磁盘，恢复时重新检查 CPU 和内存。",
                            "A paused microVM retains disk. Resume rechecks CPU and RAM.",
                          )}
                </p>
                <Action
                  small
                  test={attached ? "detach-box" : "terminate-box"}
                  disabled={!open && !(i.phase === "draining" && i.release?.cause !== "terminate")}
                  onPress={() => setDialog("terminate")}
                >
                  {attached ? <Link2 size={13} /> : <Square size={13} />}
                  {attached ? t("断开连接", "Disconnect") : t("终止实例", "Terminate instance")}
                </Action>
              </div>
            </Panel>
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Activity size={17} />
                  {t("关联执行", "Related executions")} <em>{related.length}</em>
                </h2>
              </div>
              {related.slice(0, 6).map((r) => (
                <button
                  key={r.id}
                  className="cp-activity"
                  onClick={() => go("traces", r.id, { project: i.project })}
                >
                  <span>
                    <strong>{taskName(r.request.task, t)}</strong>
                    <small>{r.request.session}</small>
                  </span>
                  <RunBadge run={r} />
                </button>
              ))}
              {!related.length && (
                <Empty>{t("尚未在此实例提交作业", "No operations on this instance yet")}</Empty>
              )}
            </Panel>
          </div>
        )}
        <EnvironmentReleasePanel box={i} />
        {tab === "network" && <Network key={i.id} i={i} />}
        {tab === "services" && <ServicesList runs={related} />}
        {tab === "metadata" && <MetadataPanel box={i} />}
        {tab === "shell" && <ShellSessionsPanel box={i} />}
        {tab === "workspace" && (
          <div className={attached ? "" : "cp-two"}>
            {(!attached || i.workspaceSource) && (
              <Panel test="workspace-preview">
                <div className="sb-cardhead">
                  <h2>
                    <FileJson size={17} />
                    {t("工作区清单", "Workspace manifest")}
                  </h2>
                </div>
                <div className="cp-padded">
                  {i.workspaceSource && (
                    <WorkspaceSourceSummary source={i.workspaceSource} files={sourcedFiles} />
                  )}
                  <code>fixtures/manifest.json</code>
                  <pre className="cp-codeblock">
                    {(sourcedFiles && workspaceText(sourcedFiles, manifestPath)) ??
                      JSON.stringify({ revision: version, format: "json" }, null, 2)}
                  </pre>
                  <p className="sb-help">
                    {t(
                      "只读预览此工作区最后确认的文件版本。",
                      "Read-only preview of the last confirmed workspace files.",
                    )}
                  </p>
                  <div className="cp-file-title">
                    <code>notes.md</code>
                  </div>
                  <pre data-testid="workspace-note" className="cp-text-preview">
                    {workspaceNote(store, i) || t("（空文件）", "(empty file)")}
                  </pre>
                </div>
              </Panel>
            )}
            <Panel>
              <div className="sb-cardhead">
                <h2>{t("已采集作业输出", "Collected job output")}</h2>
              </div>
              {related
                .filter((r) => r.received.some((e) => e.kind === "output"))
                .map((r) => (
                  <div className="cp-log" key={r.id}>
                    <button
                      className="sb-link"
                      onClick={() => go("traces", r.id, { project: i.project })}
                    >
                      {r.id}
                    </button>
                    <pre>{r.received.find((e) => e.kind === "output")?.value}</pre>
                  </div>
                ))}
              {!related.some((r) => r.received.some((e) => e.kind === "output")) && (
                <Empty>{t("暂无已交付的命令输出", "No delivered command output")}</Empty>
              )}
            </Panel>
          </div>
        )}
        {tab === "snapshots" && (
          <Panel>
            <div className="sb-cardhead">
              <h2>
                <Archive size={17} />
                {t("工作区快照", "Workspace snapshots")}
              </h2>
              <Action
                small
                test="capture"
                disabled={!snapshotCapable || !open || busy}
                onPress={() => {
                  nameSnap(i.name + "-r" + version);
                  setDialog("snapshot");
                }}
              >
                <Plus size={14} />
                {t("创建快照", "Create snapshot")}
              </Action>
            </div>
            {snaps.map((s) => (
              <div className="cp-activity" key={s.id}>
                <span>
                  <strong>{s.name}</strong>
                  <small>
                    {s.id} · manifest r{s.revision}
                  </small>
                </span>
                <Action
                  small
                  onPress={() =>
                    go("instances", "new", {
                      ...route.params,
                      tab: "",
                      template: "",
                      mode: "",
                      snapshot: s.id,
                    })
                  }
                >
                  {t("恢复为新实例", "Restore as new")}
                </Action>
              </div>
            ))}
            {!snaps.length && (
              <Empty>
                {!snapshotCapable
                  ? t("此运行配置未开放工作区快照", "Workspace snapshots unavailable on this profile")
                  : t("尚无此实例的快照", "No snapshots for this instance")}
              </Empty>
            )}
          </Panel>
        )}
        {tab === "activity" && (
          <Panel>
            <div className="sb-cardhead">
              <h2>
                <Clock3 size={17} />
                {t("生命周期事件", "Lifecycle events")}
              </h2>
            </div>
            {[...i.history].reverse().map((h, idx) => (
              <div className="cp-activity" key={idx}>
                <strong>{historyName(h.action, t)}</strong>
                <code>{time(h.at)}</code>
              </div>
            ))}
          </Panel>
        )}
      </ViewTabs>
      {dialog && (
        <Dialog
          title={
            dialog === "snapshot"
              ? t("创建工作区快照", "Capture workspace")
              : dialog === "renew"
                ? t("延长租约", "Extend lease")
                : attached
                  ? t("断开环境连接", "Disconnect environment")
                  : t("终止沙箱实例", "Terminate sandbox")
          }
          close={() => setDialog("")}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              apply(
                (s) =>
                  dialog === "snapshot"
                    ? saveSnapshot(s, i.project, i.id, snapName)
                    : changeInstance(
                        s,
                        i.project,
                        i.id,
                        dialog === "renew" ? "renew" : "terminate",
                        extra,
                      ),
                () => setDialog(""),
              );
            }}
          >
            {dialog === "snapshot" ? (
              <Field title={t("快照名称", "Snapshot name")}>
                <input
                  data-testid="snapshot-name"
                  required
                  value={snapName}
                  onChange={(e) => nameSnap(e.target.value)}
                />
              </Field>
            ) : dialog === "renew" ? (
              <Field title={t("追加分钟数", "Additional minutes")}>
                <input
                  type="number"
                  required
                  min="1"
                  max="1440"
                  value={extra || ""}
                  onChange={(e) => setExtra(Number(e.target.value))}
                />
              </Field>
            ) : (
              <p>
                {attached
                  ? t(
                      "停止接收新调用，取消排队并请求停止此沙箱所有会话的原受管命令，随后释放平台连接。远端主机保留；无原生进程句柄的 SSH 无法保证远端进程已退出。",
                      "Fence new calls, cancel queued calls and request stops for original managed commands across all sessions, then release the platform connection. The host is preserved; SSH without native process handles cannot guarantee remote process exit.",
                    )
                  : t(
                      "停止接收新调用，取消排队并中断此沙箱所有会话的原受管命令。确认退出、必要材料固定及后端删除后才归还容量。执行记录和快照仍可查询。",
                      "Fence new calls, cancel queued calls and interrupt original managed commands across every session on this sandbox. Capacity returns after confirmed exits, required staging and backend deletion. History and snapshots remain available.",
                    )}
              </p>
            )}
            <div className="sb-footer-actions">
              <Action onPress={() => setDialog("")}>{t("取消", "Cancel")}</Action>
              <button data-testid="confirm-box-action" className="sb-submit" type="submit">
                {t("确认", "Confirm")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

function JobDetail({ row, run, close }: { row: InstanceRow; run: Run; close: () => void }) {
  const { store } = useDesk();
  const t = useWords();
  const place = run.resource,
    attached = place.origin === "attached";
  return (
    <Dialog title={instanceName(row, t)} close={close}>
      <div className="cp-instance-summary">
        <BoxStatus phase={row.phase} origin={place.origin} />
        <Flag>{originName(place.origin, t)}</Flag>
        <span>{t("作业型实例", "Job-scoped instance")}</span>
      </div>
      <Definition
        items={[
          [t("沙箱 ID", "Sandbox ID"), <code>{row.id}</code>],
          [
            t("所属项目", "Project"),
            <button
              className="sb-link"
              onClick={() => go("projects", row.project, { project: row.project })}
            >
              {store.projects.find((p) => p.id === row.project)?.name ?? row.project}
            </button>,
          ],
          [t("管理器", "Manager"), managerLink(place)],
          [
            t("实际节点", "Reported node"),
            run.receipt?.placement === "unconfirmed"
              ? t("等待后端回执", "Awaiting provider receipt")
              : nodeLink(place, row.resourceId, row.resourceName),
          ],
          [
            t("后端标识", "Backend ID"),
            <code data-testid="job-external-id">{place.externalId || t("未确认", "Unconfirmed")}</code>,
          ],
          [t("运行类型", "Runtime"), backendNames[row.backend]],
          ...(attached
            ? []
            : ([
                [t("镜像或启动构件", "Image or boot artifact"), run.image],
                [t("请求规格", "Requested size"), sizeText(row.size)],
              ] as Array<[string, ReactNode]>)),
          [t("会话 ID", "Session ID"), <code>{run.request.session}</code>],
          [
            t("回收回执", "Cleanup receipt"),
            run.receipt?.release === "pending"
              ? t("待后端确认", "Awaiting provider")
              : run.receipt?.release === "released"
                ? t("后端确认已删除", "Deletion confirmed")
                : run.receipt?.release === "detached"
                  ? t("连接已断开", "Detached")
                  : run.receipt
                    ? t("等待作业结束", "Awaiting completion")
                    : t("历史记录未提供", "Not reported"),
          ],
          [t("开始时间", "Started"), deadline(run.created, store.clock)],
          [t("租约截止", "Lease deadline"), deadline(run.expires, store.clock)],
          [t("作业槽", "Job slot"), holdsLease(run) ? t("占用中", "Held") : t("已释放", "Released")],
        ]}
      />
      {run.workspaceSource && <WorkspaceSourceSummary source={run.workspaceSource} />}
      <div className="sb-footer-actions">
        <Action primary test="job-trace" onPress={() => go("traces", run.id, { project: row.project })}>
          {t("查看执行与证据", "Open execution and evidence")}
        </Action>
      </div>
    </Dialog>
  );
}
export function Instances() {
  const { store, route, commit } = useDesk(),
    t = useWords();
  const project = route.params.project ?? "";
  const all = instancesFor(store, project);
  const row = all.find((i) => i.id === route.id);
  const { type = "all", origin = "", manager = "", phase = "", q = "", resource = "" } = route.params;
  const filters = {
    ...route.params,
    project,
    returnProject: "",
    tab: "",
    mode: "",
    template: "",
    snapshot: "",
  };
  const listProject = route.params.returnProject ?? project;
  const back = () => go("instances", "", { ...filters, project: listProject });
  function created(id: string, owner: string) {
    const fromOtherProject = Boolean(listProject && listProject !== owner);
    go("instances", id, {
      ...filters,
      project: fromOtherProject ? owner : listProject,
      returnProject: fromOtherProject ? listProject : "",
    });
  }
  const update = (v: Record<string, string>) => go("instances", "", { ...filters, page: "", ...v });
  const projectNames = new Map(store.projects.map((p) => [p.id, p.name]));
  const query = q.trim().toLowerCase();
  const scoped = all.filter((i) => {
    const place = placementOf(i);
    return (
      (!resource || i.resourceId === resource) &&
      (!manager || place.managerId === manager) &&
      (!origin || origin === place.origin) &&
      (!phase || phase === i.phase) &&
      metadataMatches(i.instance?.metadata ?? i.run?.sandboxMetadata, route.params.metadataKey, route.params.metadataValue) &&
      [
        instanceName(i, t),
        i.id,
        i.resourceName,
        place.externalId,
        place.managerName,
        backendNames[i.backend],
        projectNames.get(i.project),
      ].some((v) => v?.toLowerCase().includes(query))
    );
  });
  const rows = scoped.filter((i) => type === "all" || (type === "managed" ? i.instance : i.run));
  const chooseProject = (id: string) => {
    const next = instancesFor(store, id);
    const keepManager = !manager || next.some((i) => placementOf(i).managerId === manager);
    update({
      project: id,
      manager: keepManager ? manager : "",
      resource: keepManager && next.some((i) => i.resourceId === resource) ? resource : "",
    });
  };
  const mgrNames = new Map(
    all.map((r) => {
      const place = placementOf(r);
      return [place.managerId, place.managerName] as const;
    }),
  );
  if (manager && !mgrNames.has(manager))
    mgrNames.set(manager, store.managers.find((m) => m.id === manager)?.name ?? manager);
  const bounds = pageBounds(rows.length, route.params);
  if (row?.instance) return <ManagedDetail key={row.id} i={row.instance} back={back} />;
  if (route.id && route.id !== "new" && !row)
    return (
      <Empty action={<Action onPress={back}>{t("返回实例列表", "Back to instances")}</Action>}>
        {t("当前项目找不到此实例。", "This instance is unavailable in the current project.")}
      </Empty>
    );
  return (
    <>
      <Title
        heading={t("沙箱实例", "Sandbox instances")}
        detail={t(
          "查看各项目创建和接入的环境，核对实际位置、租约与执行记录。",
          "Inspect environments across projects, their placement, leases and executions.",
        )}
      >
        <Action small test="tick-boxes" onPress={() => commit((s) => advanceDemoClock(s, 5))}>
          <Clock3 size={14} />
          {t("模拟经过 5 分钟", "Advance demo by 5 min")}
        </Action>
        <Action test="attach-box" onPress={() => go("instances", "new", { ...filters, mode: "attach" })}>
          <Link2 size={16} />
          {t("连接已有环境", "Connect existing")}
        </Action>
        <Action primary test="new-box" onPress={() => go("instances", "new", { ...filters })}>
          <Plus size={16} />
          {t("创建实例", "Create instance")}
        </Action>
      </Title>
      <Panel className="sb-listpanel">
        <ViewTabs
          test="instance-type"
          label={t("实例类型", "Instance types")}
          value={type}
          change={(v) => update({ type: v })}
          options={[
            { id: "all", label: t("全部实例", "All instances"), count: scoped.length },
            {
              id: "managed",
              label: t("常驻实例", "Persistent"),
              count: scoped.filter((i) => i.instance).length,
            },
            { id: "job", label: t("作业型", "Job-scoped"), count: scoped.filter((i) => i.run).length },
          ]}
        >
          <div className="cp-filterbar">
            <ProjectPicker value={project} change={chooseProject} test="instances-project" />
            <SearchField
              label={t("搜索实例、后端标识或节点", "Search instance, backend ID or node")}
              value={q}
              onChange={(v) => update({ q: v })}
            />
            <Pick
              label={t("实例来源", "Instance origin")}
              test="instance-origin"
              value={origin}
              change={(v) => update({ origin: v })}
              options={[
                ["", t("全部来源", "All origins")],
                ["created", originName("created", t)],
                ["attached", originName("attached", t)],
              ]}
            />
            <Pick
              label={t("管理器", "Manager")}
              test="instance-manager"
              value={manager}
              change={(v) => update({ manager: v, resource: "" })}
              options={[
                ["", t("所有管理器", "All managers")],
                ...Array.from(mgrNames, ([id, name]) => [id, name || id] as [string, string]),
              ]}
            />
            <Pick
              label={t("实例状态", "Instance state")}
              value={phase}
              change={(v) => update({ phase: v })}
              options={[
                ["", t("全部状态", "All states")],
                ["provisioning", t("创建待对账", "Awaiting creation receipt")],
                ["running", t("运行中 / 已连接", "Running / connected")],
                ["paused", t("已暂停", "Paused")],
                ["unknown", t("待核对", "Unconfirmed")],
                ["draining", t("结束中", "Closing")],
                ["terminated", t("已终止 / 已断开", "Terminated / disconnected")],
              ]}
            />
            <SearchField test="metadata-key-filter" label={t("Metadata 键", "Metadata key")}
              value={route.params.metadataKey ?? ""} onChange={v => update({ metadataKey: v })} />
            <SearchField test="metadata-value-filter" label={t("Metadata 值", "Metadata value")}
              value={route.params.metadataValue ?? ""} onChange={v => update({ metadataValue: v })} />
            {resource && (
              <Action small onPress={() => update({ resource: "" })}>
                {t("节点", "Node")} ·{" "}
                {all.find((r) => r.resourceId === resource)?.resourceName ?? resource} ×
              </Action>
            )}
            <small>
              {t("匹配", "Matches")} {rows.length}
            </small>
          </div>
          <div className="sb-table-scroll">
            <table className="sb-table">
              <thead>
                <tr>
                  {[
                    t("实例 / 标识", "Instance / ID"),
                    t("所属项目", "Project"),
                    t("状态", "State"),
                    t("来源 / 配置", "Origin / configuration"),
                    t("管理器 / 实际节点", "Manager / reported node"),
                    t("后端标识", "Backend ID"),
                    t("租约截止", "Lease deadline"),
                  ].map((l) => (
                    <th key={l}>{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(bounds.start, bounds.end).map((i) => {
                  const place = placementOf(i),
                    attached = place.origin === "attached";
                  return (
                    <tr key={i.id}>
                      <td>
                        <button
                          className="sb-node"
                          data-testid={"box-" + i.id}
                          onClick={() => go("instances", i.id, filters)}
                        >
                          <span className="sb-node-icon">
                            {attached ? <Link2 size={18} /> : <Box size={18} />}
                          </span>
                          <span>
                            <strong>{instanceName(i, t)}</strong>
                            <small>{i.id}</small>
                          </span>
                        </button>
                      </td>
                      <td>
                        <button
                          className="sb-link"
                          onClick={() => go("projects", i.project, { project: i.project })}
                        >
                          {projectNames.get(i.project) ?? i.project}
                        </button>
                      </td>
                      <td>
                        <BoxStatus phase={i.phase} origin={place.origin} />
                      </td>
                      <td>
                        {originName(place.origin, t)}
                        <small className="cp-sub">
                          {backendNames[i.backend]}
                          {i.instance?.templateId &&
                            " · " + i.instance.templateName + " v" + i.instance.templateVersion}
                        </small>
                      </td>
                      <td>
                        {managerLink(place)}
                        <small className="cp-sub">
                          {i.run?.receipt?.placement === "unconfirmed"
                            ? t("等待后端确认位置", "Placement unconfirmed")
                            : nodeLink(place, i.resourceId, i.resourceName)}
                        </small>
                      </td>
                      <td>
                        <code>{place.externalId || t("未上报", "Not reported")}</code>
                      </td>
                      <td>{deadline(i.instance?.expires ?? i.run!.expires, store.clock)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!rows.length && <Empty>{t("没有符合条件的沙箱实例", "No matching sandbox instances")}</Empty>}
          <Pager bounds={bounds} change={update} />
        </ViewTabs>
      </Panel>
      {route.id === "new" && (
        <CreateBox
          key={[project, route.params.mode, route.params.template, route.params.snapshot].join("/")}
          initialProject={project}
          created={created}
          close={back}
        />
      )}
      {row?.run && <JobDetail row={row} run={row.run} close={back} />}
    </>
  );
}
