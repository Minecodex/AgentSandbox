import { useState } from "react";
import { Box, Clock3, CodeXml, FileBox, Link2, Pause, Play, Plus, RefreshCw } from "lucide-react";
import { Action, Dialog, Panel, Pick, Title, useWords } from "../ui";
import { Definition, Empty, Flag, SearchField, ViewTabs } from "../controls";
import { go } from "../context";
import { Card, Scope, Table, type Props } from "./shared";
import { CellLink, CellName, StateFlag, matchesText, runtimeName, runtimes, textTime } from "./presentation";
import { envPath, pretty, stamp, type Env, type Template } from "./api";
import { LaunchForm, PublishTemplate } from "./launch-form";
import { WorkloadMetrics } from "./workload-metrics";
import {WorkspaceRuntime,InitializationReceipt} from "./workspace-runtime";
import {TerminalObserver} from "./terminal-observer";
import { BoxTools } from "./box-tools";
import {LifecycleHistory,ServiceAccess} from "./runtime-access";

export function Environments(props: Props) {
  const { data, scope, route, filter, refresh } = props,
    t = useWords();
  const {
    type = "all",
    q = "",
    state = "",
    manager = "",
    origin = "",
    metadataKey = "",
    metadataValue = "",
  } = route.params;
  const scoped = data.envs.filter((e) => !scope || e.project_id === scope);
  const back = () => go("instances", "", { ...route.params, action: "", mode: "", tab: "", template: "" });
  const env = data.envs.find((e) => e.sandbox_id === route.id);
  const asset = route.params.template
    ? data.templates.find((a) => a.id === route.params.template && (!scope || a.project === scope))
    : undefined;
  if (route.id === "new" && route.params.template && !asset)
    return (
      <Dialog title={t("创建或连接沙箱", "Create or connect a sandbox")} close={back}>
        <Empty action={<Action onPress={back}>{t("返回实例列表", "Back to instances")}</Action>}>
          {t(
            "找不到与此项目匹配的模板或快照版本。",
            "The requested template or snapshot version is unavailable in this project.",
          )}
        </Empty>
      </Dialog>
    );
  if (env) return <EnvironmentDetail {...props} env={env} back={back} />;
  if (route.id && route.id !== "new")
    return (
      <Empty action={<Action onPress={back}>{t("返回实例列表", "Back to instances")}</Action>}>
        {t("未找到实例", "Sandbox not found")}
      </Empty>
    );
  const list = scoped.filter(
    (e) =>
      (type === "all" || (type === "job") === e.one_shot) &&
      (!state || e.state === state) &&
      (!manager || e.manager_id === manager) &&
      (!origin || e.origin === origin) &&
      matchesText(q, e.name, e.sandbox_id, e.backend_instance_id, e.node_id) &&
      (!(metadataKey || metadataValue) ||
        Object.entries(e.metadata || {}).some(
          ([k, v]) => (!metadataKey || k === metadataKey) && (!metadataValue || v === metadataValue),
        )),
  );
  const open = (mode: string) => go("instances", "new", { ...route.params, mode });
  return (
    <>
      <Title
        heading={t("沙箱实例", "Sandbox instances")}
        detail={t(
          "查看各项目创建和接入的环境，核对实际位置、租约与执行记录。",
          "Inspect environments across projects, their placement, leases and executions.",
        )}
      >
        <Action small onPress={refresh}>
          <RefreshCw size={14} />
          {t("刷新实例", "Refresh instances")}
        </Action>
        <Action test="attach-box" onPress={() => open("attach")}>
          <Link2 size={16} />
          {t("连接已有环境", "Connect existing")}
        </Action>
        <Action primary test="new-box" onPress={() => open("image")}>
          <Plus size={16} />
          {t("创建实例", "Create instance")}
        </Action>
      </Title>
      <Panel className="sb-listpanel">
        <ViewTabs
          test="instance-type"
          label={t("实例类型", "Instance types")}
          value={type}
          change={(type) => filter({ type })}
          options={[
            { id: "all", label: t("全部实例", "All instances"), count: data.stats?.instances ?? scoped.length },
            {
              id: "managed",
              label: t("常驻实例", "Persistent"),
              count: data.stats?.instance_persistent ?? scoped.filter((e) => e.one_shot === false).length,
            },
            { id: "job", label: t("作业型", "Job-scoped"), count: data.stats?.instance_jobs ?? scoped.filter((e) => e.one_shot).length },
          ]}
        >
          <div className="cp-filterbar">
            <Scope projects={data.projects} value={scope} set={(project) => filter({ project })} />
            <SearchField
              label={t("搜索实例、后端标识或节点", "Search instance, backend ID or node")}
              value={q}
              onChange={(q) => filter({ q })}
            />
            <Pick
              label={t("实例来源", "Instance origin")}
              value={origin}
              change={(origin) => filter({ origin })}
              options={[
                ["", t("全部来源", "All origins")],
                ["created", t("按需创建", "On demand")],
                ["attached", t("接入已有环境", "Attached")],
              ]}
            />
            <Pick
              label={t("管理器", "Manager")}
              value={manager}
              change={(manager) => filter({ manager })}
              options={[
                ["", t("所有管理器", "All managers")],
                ...data.managers.map((m): [string, string] => [m.id, m.name]),
              ]}
            />
            <Pick
              label={t("实例状态", "Instance state")}
              value={state}
              change={(state) => filter({ state })}
              options={[
                ["", t("全部状态", "All states")],
                ["provisioning", t("准备中", "Provisioning")],
                ["running", t("运行中", "Running")],
                ["paused", t("已暂停", "Paused")],
                ["draining", t("结束中", "Draining")],
                ["terminated", t("已终止", "Terminated")],
                ["failed", t("失败", "Failed")],
              ]}
            />
            <SearchField
              label={t("Metadata 键", "Metadata key")}
              value={metadataKey}
              onChange={(metadataKey) => filter({ metadataKey })}
            />
            <SearchField
              label={t("Metadata 值", "Metadata value")}
              value={metadataValue}
              onChange={(metadataValue) => filter({ metadataValue })}
            />
            <small>
              {t("匹配", "Matches")} {list.length}
            </small>
          </div>
          <Table
            alwaysPage
            routePage={route.params}
            onPage={filter}
            headers={[
              t("实例 / 标识", "Instance / ID"),
              t("所属项目", "Project"),
              t("状态", "State"),
              t("来源 / 配置", "Origin / configuration"),
              t("管理器 / 实际节点", "Manager / reported node"),
              t("后端标识", "Backend ID"),
              t("租约截止", "Lease expires"),
            ]}
            rows={list.map((e) => ({
              key: e.sandbox_id,
              cells: [
                <CellName
                  icon={e.origin === "attached" ? Link2 : Box}
                  name={e.name}
                  detail={e.sandbox_id}
                  open={() => go("instances", e.sandbox_id, route.params)}
                />,
                <CellLink open={() => go("projects", e.project_id)}>
                  {data.projects.find((p) => p.id === e.project_id)?.name || e.project_id}
                </CellLink>,
                <StateFlag state={e.state} />,
                <>
                  {e.origin === "attached" ? t("接入已有环境", "Attached") : t("按需创建", "On demand")}
                  <small className="cp-sub">{runtimeName(e.runtime)}</small>
                </>,
                <CellLink open={() => go("managers", e.manager_id, { tab: "nodes" })}>
                  {data.managers.find((m) => m.id === e.manager_id)?.name || e.manager_id}
                  <small className="cp-sub">{e.node_id || "—"}</small>
                </CellLink>,
                <code className="asb-id" title={e.backend_instance_id || undefined}>
                  {e.backend_instance_id || "—"}
                </code>,
                textTime(e.expires_at),
              ],
            }))}
          />
        </ViewTabs>
      </Panel>
      {route.id === "new" && (
        <LaunchForm
          key={[scope, route.params.mode, asset?.id].join("/")}
          {...props}
          initial={route.params.mode === "attach" ? "attach" : "image"}
          asset={asset}
          close={back}
        />
      )}
    </>
  );
}

function EnvironmentDetail(props: Props & { env: Env; back: () => void }) {
  const { env, back, data, api, route, filter, notify, refresh } = props,
    t = useWords();
  const [confirm, ask] = useState(false);
  const [excludes,setExcludes]=useState("");
  const attached = env.origin === "attached",
    manager = data.managers.find((m) => m.id === env.manager_id);
  const tab = route.params.tab || "summary",
    ops = data.ops.filter((o) => o.sandbox_id === env.sandbox_id);
  async function action(name: string) {
    try {
      await api.json(
        envPath(env) + (name === "renew" ? "/renew" : "/lifecycle/" + name),
        "POST",
        name === "renew" ? { minutes: 15 } : { name: env.name + " snapshot",...(name==="snapshot"?{exclude:excludes.split(",").map(v=>v.trim()).filter(Boolean)}:{}) },
      );
      refresh();
    } catch (e) {
      notify(String(e));
    }
  }
  const facts: [string, React.ReactNode][] = [
    [t("所属项目", "Project"), data.projects.find((p) => p.id === env.project_id)?.name || env.project_id],
    [t("后端对象", "Backend object"), env.backend_instance_id || "—"],
    [t("运行时", "Runtime"), runtimeName(env.runtime)],
    [t("镜像或启动构件", "Image or guest artifact"), env.artifact?.ref || "—"],
    [
      t("规格", "Resources"),
      String(env.resources?.cpu ?? "—") +
        " vCPU · " +
        String(env.resources?.memory_gib ?? "—") +
        " GiB / " +
        String(env.resources?.disk_gib ?? "—") +
        " GiB",
    ],
    [t("就绪时间", "Ready at"), stamp(env.ready_at)],
    [t("租约截止", "Lease expires"), stamp(env.expires_at)],
  ];
  return (
    <>
      <button className="sb-back" onClick={back}>
        {t("返回实例列表", "Back to instances")}
      </button>
      <Title heading={env.name} detail={env.sandbox_id + " · " + runtimeName(env.runtime)}>
        {!attached && (
          <Action
            disabled={!manager?.report.capabilities?.pause || !["running", "paused"].includes(env.state)}
            onPress={() => action(env.state === "paused" ? "resume" : "pause")}
          >
            {env.state === "paused" ? <Play size={14} /> : <Pause size={14} />}
            {env.state === "paused" ? t("恢复运行", "Resume") : t("暂停实例", "Pause")}
          </Action>
        )}
        <Action disabled={!["running", "paused"].includes(env.state)} onPress={() => action("renew")}>
          <Clock3 size={14} />
          {t("续租15分钟", "Extend 15 min")}
        </Action>
        <Action
          primary
          disabled={env.state !== "running"}
          onPress={() => go("sdk", "", { project: env.project_id, instance: env.sandbox_id })}
        >
          <CodeXml size={15} />
          {t("打开 SDK", "Open SDK")}
        </Action>
      </Title>
      <div className="cp-instance-summary">
        <StateFlag state={env.state} />
        <span>{attached ? t("接入已有环境", "Attached") : t("按需创建", "On demand")}</span>
        <span>
          {t("管理器", "Manager")}{" "}
          <CellLink open={() => go("managers", env.manager_id)}>{manager?.name || env.manager_id}</CellLink>
        </span>
        <span>
          {t("实际节点", "Reported node")} {env.node_id || "—"}
        </span>
        <span>
          {t("租约截止", "Lease expires")} {textTime(env.expires_at)}
        </span>
      </div>
      {tab==="activity"||tab==="snapshots"?<LifecycleHistory api={api} env={env}/>:null}
      {tab==="network"?<ServiceAccess api={api} env={env}/>:null}
      <ViewTabs
        test="box-tab"
        label={t("实例详情", "Instance detail")}
        value={tab}
        change={(tab) => filter({ tab })}
        options={[
          { id: "summary", label: t("概况", "Overview") },
          { id: "workspace", label: t("工作区与输出", "Workspace & output") },
          { id: "network", label: t("网络", "Networking") },
          ...(!attached ? [{ id: "snapshots", label: t("快照", "Snapshots") }] : []),
          { id: "metadata", label: "Metadata" },
          {id:"terminal",label:t("终端观察","Terminal")},
          { id: "shell", label: t("Shell 会话", "Shell sessions") },
          { id: "activity", label: t("生命周期", "Lifecycle") },
        ]}
      >
        {tab === "summary" ? (
          <div className="cp-two">
            <InitializationReceipt env={env}/>
            <Card heading={t("实例信息", "Sandbox information")}>
              <Definition items={facts} />
            </Card>
            <Card heading={t("关联执行", "Linked executions")}>
              {ops.length ? (
                ops.slice(0, 6).map((o) => (
                  <button
                    className="cp-activity"
                    key={o.operation_id}
                    onClick={() => go("traces", o.operation_id, { project: env.project_id })}
                  >
                    <span>
                      <strong>{o.operation_name}</strong>
                      <small>{o.session_id}</small>
                    </span>
                    <StateFlag state={o.execution?.state || o.state || "unknown"} />
                  </button>
                ))
              ) : (
                <Empty>{t("尚未生成关联执行", "No linked executions")}</Empty>
              )}
            </Card>
            <Card heading={t("资源利用率", "Resource utilization")}>
              <WorkloadMetrics env={env} api={api} />
            </Card>
          </div>
        ) : tab==="terminal"?<TerminalObserver api={api} env={env}/> : tab === "shell" || tab === "metadata" ? (
          <Card heading={tab === "shell" ? t("持久 Shell 会话", "Persistent Shell sessions") : "Metadata"}>
            <BoxTools env={env} api={api} refresh={refresh} notify={notify} section={tab} />
          </Card>
        ) : tab === "workspace" ? (
          <Card heading={t("工作区与执行输出", "Workspace & output")}>
            {env.workspace_source && <pre className="live-code">{pretty(env.workspace_source)}</pre>}
            {ops.length ? (
              ops.map((o) => (
                <button
                  className="cp-activity"
                  key={o.operation_id}
                  onClick={() => go("traces", o.operation_id, { project: env.project_id })}
                >
                  <span>
                    <strong>{o.operation_name}</strong>
                    <small>{o.session_id}</small>
                  </span>
                </button>
              ))
            ) : (
              <Empty>{t("尚无执行记录", "No executions yet")}</Empty>
            )}
          </Card>
        ) : tab === "network" ? (
          <Card heading={t("出站网络策略", "Outbound network policy")}>
            <Definition
              items={[
                [t("策略", "Policy"), String(env.network?.mode || "inherit")],
                [t("允许的主机", "Allowed hosts"), (env.network?.hosts || []).join(", ") || "—"],
              ]}
            />
          </Card>
        ) : tab === "snapshots" ? (
          <Card
            heading={t("工作区快照", "Workspace snapshots")}
            actions={
              <Action
                disabled={env.state !== "running" || !manager?.report.capabilities?.snapshot}
                onPress={() => action("snapshot")}
              >
                {t("保存快照", "Capture snapshot")}
              </Action>
            }
          >
            <p className="sb-help">{t("快照仅保存工作区文件，最多 16 MiB、2048 个目录项；不包含 VM 内存或整个根文件系统。","Snapshots contain workspace files only, up to 16 MiB and 2048 entries; VM memory and the entire root filesystem are excluded.")}</p>
            <label className="live-field">{t("排除路径，逗号分隔（可选）","Excluded paths, comma separated (optional)")}<input value={excludes} onChange={e=>setExcludes(e.target.value)} placeholder="node_modules,target,.venv"/></label>
            <CellLink open={() => go("templates", "", { project: env.project_id, tab: "snapshots" })}>
              {t("查看项目快照", "View project snapshots")}
            </CellLink>
          </Card>
        ) : (
          <Card heading={t("生命周期与释放回执", "Lifecycle and release")}>
            <Definition
              items={[
                [t("后端首次确认", "First native confirmation"), stamp(env.object_created_at)],
                [t("就绪时间", "Ready at"), stamp(env.ready_at)],
                [t("释放请求", "Release request"), stamp(env.release?.requested_at)],
                [t("释放确认", "Release confirmation"), stamp(env.release?.confirmed_at)],
                [t("原因", "Reason"), env.release?.reason || "—"],
              ]}
            />
            {env.state !== "terminated" && (
              <Action onPress={() => ask(true)}>
                {attached ? t("断开连接", "Detach") : t("终止实例", "Terminate")}
              </Action>
            )}
          </Card>
        )}
      </ViewTabs>
      {confirm && (
        <Dialog title={t("确认终止", "Confirm release")} close={() => ask(false)}>
          <p>
            {t(
              "将取消此沙箱所有会话的排队调用，并请求停止原命令。",
              "Cancel queued calls and stop the original commands across sessions on this sandbox.",
            )}
          </p>
          <div className="sb-footer-actions">
            <Action onPress={() => ask(false)}>{t("取消", "Cancel")}</Action>
            <Action
              primary
              onPress={async () => {
                try {
                  await api.json(envPath(env), "DELETE");
                  ask(false);
                  refresh();
                } catch (e) {
                  notify(String(e));
                }
              }}
            >
              {t("确认终止", "Confirm release")}
            </Action>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function Templates(props: Props) {
  const { data, route, scope, filter } = props,
    t = useWords(),
    { q = "", runtime = "", tab = "templates" } = route.params;
  const [publish, setPublish] = useState(false),
    [detail, show] = useState<Template | null>(null);
  const scoped = data.templates.filter((v) => !scope || v.project === scope);
  const latest = new Map<string, Template>();
  for (const v of scoped.filter((v) => v.kind === "template")) {
    const key = JSON.stringify([v.project, v.name]);
    if (!latest.has(key) || latest.get(key)!.version < v.version) latest.set(key, v);
  }
  const snapshots = scoped.filter((v) => v.kind === "snapshot"),
    isSnapshot = tab === "snapshots";
  const rows = (isSnapshot ? snapshots : [...latest.values()]).filter(
    (v) =>
      (!runtime || v.spec.runtime === runtime) &&
      matchesText(q, v.name, v.id, (v.spec.artifact as { ref?: string })?.ref),
  );
  const restore = (v: Template) => go("instances", "new", { project: v.project, template: v.id });
  const projectName = (id: string) => data.projects.find((p) => p.id === id)?.name || id;
  return (
    <>
      <Title
        heading={t("模板与快照", "Templates & snapshots")}
        detail={t(
          "管理启动规格和可恢复的工作区版本。",
          "Manage launch specifications and restorable workspace versions.",
        )}
      >
        <Action primary test="new-template" onPress={() => setPublish(true)}>
          <Plus size={16} />
          {t("新建模板", "New template")}
        </Action>
      </Title>
      <Panel className="sb-listpanel">
        <ViewTabs
          test="catalog-tab"
          label={t("环境资产", "Environment assets")}
          value={tab}
          change={(tab) => filter({ tab })}
          options={[
            { id: "templates", label: t("环境模板", "Templates"), count: data.stats?.templates ?? latest.size },
            { id: "snapshots", label: t("工作区快照", "Workspace snapshots"), count: data.stats?.snapshots ?? snapshots.length },
            {id:"volumes",label:t("持久工作区","Persistent workspaces")},
            {id:"prewarm",label:t("模板预热","Template prewarm")},
          ]}
        >
          {tab==="volumes"||tab==="prewarm"?<WorkspaceRuntime {...props}/>:<>
          <div className="cp-filterbar">
            <Scope projects={data.projects} value={scope} set={(project) => filter({ project })} />
            <SearchField
              label={t("搜索名称或来源", "Search name or origin")}
              value={q}
              onChange={(q) => filter({ q })}
            />
            <Pick
              label={t("运行时", "Runtime")}
              value={runtime}
              change={(runtime) => filter({ runtime })}
              options={
                [["", t("全部运行时", "All runtimes")], ...Object.entries(runtimes)] as [string, string][]
              }
            />
          </div>
          <Table
            alwaysPage
            routePage={route.params}
            onPage={filter}
            headers={
              isSnapshot
                ? [
                    t("快照", "Snapshot"),
                    t("项目", "Project"),
                    t("来源实例", "Source instance"),
                    t("冻结内容", "Saved state"),
                    t("创建时间", "Created"),
                    t("操作", "Actions"),
                  ]
                : [
                    t("模板 / 镜像", "Template / image"),
                    t("项目", "Project"),
                    t("运行时", "Runtime"),
                    t("发布版本", "Revision"),
                    t("CPU · 内存 / 磁盘", "CPU · RAM / disk"),
                    t("默认租期", "Lease"),
                    t("操作", "Actions"),
                  ]
            }
            emptyText={
              isSnapshot
                ? t(
                    "没有匹配的快照，可在支持的实例详情中创建。",
                    "No matching snapshots. Capture one from a supported instance.",
                  )
                : t("没有匹配的模板，可新建模板。", "No matching templates. Create one to start.")
            }
            rows={rows.map((v) => {
              const image = String((v.spec.artifact as { ref?: string })?.ref || "—"),
                size = v.spec.resources as Record<string, number> | undefined;
              const common = [
                <CellName
                  name={v.name}
                  icon={FileBox}
                  detail={isSnapshot ? v.id : image}
                  open={() => show(v)}
                />,
                projectName(v.project),
              ];
              return {
                key: v.id,
                cells: [
                  ...common,
                  ...(isSnapshot
                    ? [v.source_environment || "—", "manifest · v" + v.version, textTime(v.created)]
                    : [
                        runtimeName(v.spec.runtime),
                        <Flag tone="accent">v{v.version}</Flag>,
                        size
                          ? (size.cpu ?? "—") +
                            " vCPU · " +
                            (size.memory_gib ?? "—") +
                            " GiB / " +
                            (size.disk_gib ?? "—") +
                            " GiB"
                          : t("继承项目配置", "Project defaults"),
                        v.spec.ttl_minutes
                          ? String(v.spec.ttl_minutes) + " min"
                          : t("继承项目配置", "Project defaults"),
                      ]),
                  <Action small onPress={() => restore(v)}>
                    {isSnapshot ? t("恢复为新实例", "Restore as new") : t("创建实例", "Create instance")}
                  </Action>,
                ],
              };
            })}
          />
        </>}
        </ViewTabs>
      </Panel>
      {publish && <PublishTemplate {...props} close={() => setPublish(false)} />}
      {detail && (
        <Dialog title={detail.name + " · v" + detail.version} close={() => show(null)}>
          <Definition
            items={[
              [t("项目", "Project"), projectName(detail.project)],
              [t("运行时", "Runtime"), runtimeName(detail.spec.runtime)],
              [t("创建时间", "Created"), stamp(detail.created)],
            ]}
          />
          <pre className="live-code">{pretty(detail.spec)}</pre>
          <div className="sb-footer-actions">
            <Action primary onPress={() => restore(detail)}>
              {t("从此版本创建", "Create from this version")}
            </Action>
          </div>
        </Dialog>
      )}
    </>
  );
}
