import { useState } from "react";
import {
  Cable,
  CheckCheck,
  ChevronLeft,
  CirclePause,
  CodeXml,
  Folder,
  Gauge,
  Network,
  Pencil,
  Plus,
  Settings2,
} from "lucide-react";
import { Action, Panel, Pick, Title, useWords } from "../ui";
import { Definition, Empty, Flag, SearchField, ViewTabs } from "../controls";
import { go } from "../context";
import { Form, Input, Scope, Table, type Props, useDetail } from "./shared";
import { ReportedNodes } from "./manager-nodes";
import { KeysPanel, ManagerForm, ProjectForm } from "./resources";
import { capacity } from "./capacity";
import {
  CellLink,
  CellName,
  Kpis,
  driverIcon,
  driverName,
  drivers,
  managerLabel,
  managerState,
  matchesText,
  runtimeName,
  textTime,
} from "./presentation";
import { projectPath, type Project, type Manager } from "./api";

function Back({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button className="sb-back" onClick={onClick}>
      <ChevronLeft size={16} />
      {children}
    </button>
  );
}
function ProjectStorage({ api, id }: Pick<Props, "api"> & { id: string }) {
  const t = useWords(),
    path = projectPath(id) + "/storage-policy";
  type Storage = {
    output_storage: { limit_bytes: number; max_file_bytes: number };
    usage: { used_bytes: number; available_bytes: number };
  };
  const [draft, edit] = useState<{ limit: string; file: string } | null>(null);
  const [revision, saved] = useState(0);
  const { value, error } = useDetail(() => api.json<Storage>(path), [api, id, revision]);
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>{t("产物存储", "Output storage")}</h2>
        <Action
          small
          disabled={!value}
          onPress={() =>
            value &&
            edit({
              limit: String(value.output_storage.limit_bytes / 1048576),
              file: String(value.output_storage.max_file_bytes / 1048576),
            })
          }
        >
          {t("编辑存储限额", "Edit storage limits")}
        </Action>
      </div>
      <div className="cp-padded">
        {error && <p role="alert">{error}</p>}
        {value && (
          <Definition
            items={[
              [t("已用容量", "Used"), size(value.usage.used_bytes)],
              [t("可用容量", "Available"), size(value.usage.available_bytes)],
              [t("存储配额", "Quota"), size(value.output_storage.limit_bytes)],
              [t("单文件上限", "Per-file limit"), size(value.output_storage.max_file_bytes)],
            ]}
          />
        )}
      </div>
      {draft && (
        <Form
          title={t("编辑存储限额", "Edit storage limits")}
          close={() => edit(null)}
          save={async () => {
            await api.json(path, "PUT", {
              output_storage: {
                limit_bytes: Math.round(Number(draft.limit) * 1048576),
                max_file_bytes: Math.round(Number(draft.file) * 1048576),
              },
            });
            saved((i) => i + 1);
          }}
        >
          <div className="sb-formgrid">
            <Input
              required
              type="number"
              label={t("存储配额 (MiB)", "Storage quota (MiB)")}
              value={draft.limit}
              set={(limit) => edit({ ...draft, limit })}
            />
            <Input
              required
              type="number"
              label={t("单文件上限 (MiB)", "Per-file limit (MiB)")}
              value={draft.file}
              set={(file) => edit({ ...draft, file })}
            />
          </div>
        </Form>
      )}
    </Panel>
  );
}
function size(bytes: number) {
  return (bytes / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " MiB";
}
export function Projects(props: Props) {
  const t = useWords(),
    { data, route, scope, filter, api, refresh, notify } = props;
  const { q = "", state = "", tab = "summary" } = route.params;
  const [edit, setEdit] = useState<Project | null | undefined>();
  const [configuration, configure] = useState(false);
  const editProject = (p: Project | null, settings = false) => {
    configure(settings);
    setEdit(p);
  };
  const rows = data.projects.filter((p) => !scope || p.id === scope);
  const list = rows.filter(
    (p) => (!data.list_ids || data.list_ids.includes(p.id)) && matchesText(q, p.id, p.name, p.config.owner) && (!state || (state === "active") === p.enabled),
  );
  const detail = data.projects.find((p) => p.id === route.id);
  const form =
    edit !== undefined ? (
      <ProjectForm
        key={edit?.id || "new"}
        {...props}
        item={edit}
        configuration={configuration}
        close={() => setEdit(undefined)}
      />
    ) : null;
  if (route.id && !detail)
    return (
      <Empty action={<Action onPress={() => go("projects")}>{t("返回项目列表", "Back to projects")}</Action>}>
        {t("未找到项目", "Project not found")}
      </Empty>
    );
  if (detail) {
    const p = detail,
      grants = data.managers.filter((m) => p.config.manager_ids?.includes(m.id));
    return (
      <>
        <Back onClick={() => go("projects", "", { ...route.params, tab: "" })}>
          {t("返回项目列表", "Back to projects")}
        </Back>
        <Title heading={p.name} detail={[p.id, p.config.owner].filter(Boolean).join(" · ")}>
          <Action onPress={() => editProject(p, true)}>
            <Settings2 size={15} />
            {t("执行配置", "Execution settings")}
          </Action>
          <Action onPress={() => editProject(p)}>
            <Pencil size={14} />
            {t("编辑项目", "Edit project")}
          </Action>
          <Action
            onPress={async () => {
              try {
                await api.json("/admin/projects", "POST", {
                  id: p.id,
                  name: p.name,
                  config: p.config,
                  enabled: !p.enabled,
                });
                refresh();
              } catch (err) {
                notify(String(err));
              }
            }}
          >
            <CirclePause size={14} />
            {p.enabled ? t("暂停调度", "Pause admission") : t("恢复调度", "Resume admission")}
          </Action>
          <Action primary onPress={() => go("sdk", "", { project: p.id })}>
            <CodeXml size={15} />
            {t("SDK 接入", "SDK integration")}
          </Action>
        </Title>
        <ViewTabs
          test="project-tab"
          label={t("项目详情", "Project detail")}
          value={tab}
          change={(v) => filter({ tab: v })}
          options={[
            { id: "summary", label: t("项目概况", "Summary") },
            { id: "storage", label: t("产物存储", "Output storage") },
            { id: "keys", label: t("访问凭据", "Access keys"), count: p.active_keys },
          ]}
        >
          {tab === "keys" ? (
            <Panel>
              <div className="sb-cardhead">
                <h2>{t("项目访问凭据", "Project access keys")}</h2>
              </div>
              <div className="cp-padded">
                <KeysPanel {...props} project={p.id} />
              </div>
            </Panel>
          ) : tab === "storage" ? (
            <ProjectStorage id={p.id} api={api} />
          ) : (
            <div className="cp-two">
              <Panel>
                <div className="sb-cardhead">
                  <h2>
                    <Settings2 size={17} />
                    {t("资源配额", "Resource quotas")}
                  </h2>
                  <Flag tone={p.enabled ? "good" : "warn"}>
                    {p.enabled ? t("接收新作业", "Accepting work") : t("暂停调度", "Paused")}
                  </Flag>
                </div>
                <div className="cp-padded">
                  {[
                    ["cpu", "CPU", "vCPU"],
                    ["memory_gib", t("内存", "Memory"), "GiB"],
                    ["disk_gib", t("磁盘", "Disk"), "GiB"],
                  ].map(([k, label, unit]) => {
                    const held=k==="cpu"?p.reserved_cpu:k==="memory_gib"?p.reserved_memory_gib:p.reserved_disk_gib;
                    const used = held ?? data.envs
                        .filter(
                          (e) =>
                            e.project_id === p.id &&
                            e.origin === "created" &&
                            !["terminated", "failed"].includes(e.state),
                        )
                        .reduce((n, e) => n + (e.resources[k] || 0), 0),
                      limit = (p.config.quota as Record<string, number>)?.[k];
                    return (
                      <div className="cp-budget" key={k}>
                        <span>{label}</span>
                        <i>
                          <b style={{ width: (limit ? Math.min(100, (100 * used) / limit) : 0) + "%" }} />
                        </i>
                        <code>
                          {used} / {limit ?? "∞"} {unit}
                        </code>
                      </div>
                    );
                  })}
                  <Definition
                    items={[
                      [
                        t("并发作业", "Active jobs"),
                        (p.active_operations ?? 0) + " / " + (p.config.parallel ?? 8),
                      ],
                      [t("已预留 CPU", "Reserved CPU"), (p.reserved_cpu ?? 0) + " vCPU"],
                      [t("负责人", "Owner"), p.config.owner || "—"],
                      [t("授权管理器", "Granted managers"), grants.map((m) => m.name).join(" · ") || "—"],
                      [t("项目说明", "Description"), p.config.description || "—"],
                    ]}
                  />
                </div>
              </Panel>
              <Panel>
                <div className="sb-cardhead">
                  <h2>{t("项目工作区", "Project workspace")}</h2>
                </div>
                {[
                  [
                    t("已验证管理器", "Verified managers"),
                    grants.filter((m) => managerState(m) === "verified").length,
                    () => go("managers", "", { project: p.id }),
                  ],
                  [
                    t("沙箱实例", "Sandbox instances"),
                    p.total_sandboxes ?? data.envs.filter((e) => e.project_id === p.id).length,
                    () => go("instances", "", { project: p.id }),
                  ],
                  [
                    t("执行记录", "Executions"),
                    p.total_operations ?? data.ops.filter((o) => o.project_id === p.id).length,
                    () => go("traces", "", { project: p.id }),
                  ],
                  [
                    t("模板版本", "Template revisions"),
                    data.templates.filter((v) => v.project === p.id).length,
                    () => go("templates", "", { project: p.id }),
                  ],
                ].map(([label, count, action]) => (
                  <button key={String(label)} className="cp-activity" onClick={action as () => void}>
                    <strong>{String(label)}</strong>
                    <code>{String(count)}</code>
                  </button>
                ))}
              </Panel>
            </div>
          )}
        </ViewTabs>
        {form}
      </>
    );
  }
  return (
    <>
      <Title
        heading={t("项目列表", "Projects")}
        detail={t(
          "配置项目使用的管理器、默认执行规格、配额与 SDK 凭据。",
          "Manage authorized providers, execution defaults, quotas and SDK credentials.",
        )}
      >
        <Action primary test="new-project" onPress={() => editProject(null)}>
          <Plus size={16} />
          {t("新建项目", "Create project")}
        </Action>
      </Title>
      <Kpis
        items={[
          { label: t("项目总数", "Projects"), value: rows.length },
          { label: t("接收新作业", "Accepting work"), value: rows.filter((p) => p.enabled).length },
          { label: t("已暂停调度", "Admission paused"), value: rows.filter((p) => !p.enabled).length },
          {
            label: t("有效 SDK 凭据", "Active SDK keys"),
            value: rows.reduce((n, p) => n + (p.active_keys ?? 0), 0),
          },
        ]}
      />
      <Panel className="sb-listpanel">
        <div className="cp-filterbar">
          <Scope projects={data.projects} value={scope} set={(project) => filter({ project })} />
          <SearchField
            label={t("搜索项目或负责人", "Search projects or owners")}
            value={q}
            onChange={(q) => filter({ q })}
          />
          <Pick
            label={t("项目状态", "Project status")}
            value={state}
            change={(state) => filter({ state })}
            options={[
              ["", t("全部状态", "All states")],
              ["active", t("接收作业", "Active")],
              ["paused", t("暂停调度", "Paused")],
            ]}
          />
          <small>
            {list.length} {t("个项目", "projects")}
          </small>
        </div>
        <Table
          alwaysPage
          routePage={route.params}
          onPage={filter}
          headers={[
            t("项目 / 标识", "Project / ID"),
            t("负责人", "Owner"),
            t("调度状态", "Admission"),
            t("执行配置", "Execution settings"),
            t("默认管理器 / 运行时", "Default manager / runtime"),
            t("活动沙箱", "Active sandboxes"),
            t("并发 / 上限", "Jobs / limit"),
            t("CPU 预留 / 配额", "CPU held / quota"),
          ]}
          rows={list.map((p) => {
            const def = data.managers.find((m) => m.id === p.config.default_manager_id),
              quota = p.config.quota as Record<string, number> | undefined;
            return {
              key: p.id,
              cells: [
                <CellName
                  icon={Folder}
                  name={p.name}
                  detail={p.id}
                  open={() => go("projects", p.id, route.params)}
                />,
                p.config.owner || "—",
                <Flag tone={p.enabled ? "good" : "warn"}>
                  {p.enabled ? t("接收作业", "Active") : t("暂停调度", "Paused")}
                </Flag>,
                <Action small onPress={() => editProject(p, true)}>
                  {t("执行配置", "Execution settings")} · {p.config.manager_ids?.length || 0}
                </Action>,
                def ? (
                  <>
                    <strong>{def.name}</strong>
                    <small className="cp-sub">
                      {runtimeName(p.config.default_runtime || "docker")} ·{" "}
                      {String(p.config.ttl_minutes || 30)} min
                    </small>
                  </>
                ) : (
                  t("待配置", "Not configured")
                ),
                <CellLink open={() => go("instances", "", { project: p.id })}>
                  {p.active_sandboxes ?? 0}
                </CellLink>,
                (p.active_operations ?? 0) + " / " + (p.config.parallel ?? 8),
                (p.reserved_cpu ?? 0) + " / " + (quota?.cpu ?? "∞") + " vCPU",
              ],
            };
          })}
        />
      </Panel>
      {form}
    </>
  );
}

export function Managers(props: Props) {
  const t = useWords(),
    { data, route, scope, filter, refresh, api } = props,
    { kind = "", state = "", group = "", q = "", tab = "connection" } = route.params;
  const [edit, setEdit] = useState<Manager | null | undefined>(),
    [addGroup, setGroup] = useState(false),
    [groupName, name] = useState("");
  const detail = data.managers.find((m) => m.id === route.id);
  const available = data.managers.filter(
    (m) => !scope || data.projects.find((p) => p.id === scope)?.config.manager_ids?.includes(m.id),
  );
  const list = available.filter(
    (m) =>
      (!data.list_ids || data.list_ids.includes(m.id)) &&
      (!group || m.group_id === group || (group === "ungrouped" && !m.group_id)) &&
      (!kind || m.kind === kind) &&
      (!state || managerState(m) === state) &&
      matchesText(q, m.name, m.id, m.config.endpoint),
  );
  const groups = data.groups || [];
  const form =
    edit !== undefined ? (
      <ManagerForm key={edit?.id || "new"} {...props} item={edit} close={() => setEdit(undefined)} />
    ) : null;
  const groupForm = addGroup ? (
    <Form
      title={t("新建管理器分组", "New manager group")}
      close={() => setGroup(false)}
      save={async () => {
        await api.json("/admin/manager-groups", "POST", { name: groupName.trim() });
        name("");
        refresh();
      }}
    >
      <Input required label={t("分组名称", "Group name")} value={groupName} set={name} />
    </Form>
  ) : null;
  if (route.id && !detail)
    return (
      <Empty action={<Action onPress={() => go("managers")}>{t("管理器清单", "Manager inventory")}</Action>}>
        {t("未找到管理器", "Manager not found")}
      </Empty>
    );
  if (detail) {
    const m = detail;
    return (
      <>
        <Back onClick={() => go("managers", "", { ...route.params, tab: "", node: "" })}>
          {t("管理器清单", "Manager inventory")}
        </Back>
        <Title heading={m.name} detail={m.id + " · " + driverName(m.kind)} />
        <ViewTabs
          test="manager-tab"
          label={t("管理器工作区", "Manager workspace")}
          value={tab}
          change={(tab) => filter({ tab })}
          options={[
            { id: "connection", label: t("连接与能力", "Connection and capabilities") },
            { id: "nodes", label: t("节点与容量", "Nodes and capacity"), count: m.report.nodes?.length || 0 },
          ]}
        >
          {tab === "nodes" ? (
            <ReportedNodes manager={m} {...props} />
          ) : (
            <div className="cp-two">
              <Panel>
                <div className="sb-cardhead">
                  <h2>
                    <Cable size={17} />
                    {t("连接配置", "Connection settings")}
                  </h2>
                  <Action small onPress={() => setEdit(m)}>
                    <Pencil size={14} />
                    {t("编辑配置", "Edit configuration")}
                  </Action>
                </div>
                <div className="cp-padded">
                  <Definition
                    items={[
                      [
                        t("所属分组", "Group"),
                        groups.find((g) => g.id === m.group_id)?.name || t("未分组", "Ungrouped"),
                      ],
                      [t("管理器类型", "Driver"), driverName(m.kind)],
                      [t("连接端点", "Endpoint"), String(m.config.endpoint || "—")],
                      [t("连接状态", "Connection health"), managerLabel(managerState(m), t)],
                      [t("配置代次", "Configuration revision"), "v" + m.revision],
                      [t("最近心跳", "Heartbeat"), textTime(m.heartbeat)],
                      [
                        t("已验证运行类型", "Verified runtimes"),
                        m.report.runtimes?.map(runtimeName).join(" · ") || "—",
                      ],
                      [
                        t("已授权项目", "Granted projects"),
                        data.projects
                          .filter((p) => p.config.manager_ids?.includes(m.id))
                          .map((p) => p.name)
                          .join(" · ") || "—",
                      ],
                    ]}
                  />
                </div>
              </Panel>
              <Panel>
                <div className="sb-cardhead">
                  <h2>{t("已验证能力", "Verified capabilities")}</h2>
                </div>
                <div className="cp-padded">
                  <Definition
                    items={Object.entries(m.report.capabilities || {}).map(([key, ok]) => [
                      key,
                      <Flag tone={ok ? "good" : "neutral"}>
                        {ok ? t("已接入", "Available") : t("未接入", "Unavailable")}
                      </Flag>,
                    ])}
                  />
                </div>
              </Panel>
            </div>
          )}
        </ViewTabs>
        {form}
      </>
    );
  }
  return (
    <>
      <Title
        heading={t("资源管理器", "Resource managers")}
        detail={t(
          "查看管理器的连接状态、已验证运行类型与自动上报的节点。",
          "Inspect provider connections, verified runtimes and reported nodes.",
        )}
      >
        <Action test="new-manager-group" onPress={() => setGroup(true)}>
          <Plus size={14} />
          {t("新建分组", "New group")}
        </Action>
        <Action primary test="new-manager" onPress={() => setEdit(null)}>
          <Cable size={16} />
          {t("接入管理器", "Add manager")}
        </Action>
      </Title>
      <Kpis
        icons
        items={[
          {
            icon: Cable,
            label: t("已接入管理器", "Configured managers"),
            value: available.length,
            tone: "blue",
          },
          {
            icon: CheckCheck,
            label: t("已验证连接", "Verified connections"),
            value: available.filter((m) => managerState(m) === "verified").length,
            tone: "green",
          },
          {
            icon: Network,
            label: t("自动上报节点", "Reported nodes"),
            value: available.reduce((n, m) => n + (m.report.nodes?.length || 0), 0),
            tone: "violet",
          },
          {
            icon: Gauge,
            label: t("托管节点可用 CPU", "Available managed CPU"),
            value: capacity(data.envs, available, data.reservations)[0].free + " vCPU",
            tone: "amber",
          },
        ]}
      />
      <Panel className="sb-listpanel">
        <div className="cp-filterbar">
          <Scope
            projects={data.projects}
            allLabel={t("全部授权项目", "All granted projects")}
            value={scope}
            set={(project) => filter({ project })}
          />
          <SearchField
            label={t("搜索管理器或端点", "Search managers or endpoints")}
            value={q}
            onChange={(q) => filter({ q })}
          />
          <Pick
            label={t("筛选管理器分组", "Filter manager group")}
            value={group}
            change={(group) => filter({ group })}
            options={[
              ["", t("全部分组", "All groups")],
              ["ungrouped", t("未分组", "Ungrouped")],
              ...groups.map((g): [string, string] => [g.id, g.name]),
            ]}
          />
          <Pick
            label={t("筛选管理器类型", "Filter driver")}
            value={kind}
            change={(kind) => filter({ kind })}
            options={[
              ["", t("全部类型", "All types")],
              ...Object.keys(drivers).map((k): [string, string] => [k, driverName(k)]),
            ]}
          />
          <Pick
            label={t("筛选连接状态", "Connection status filter")}
            value={state}
            change={(state) => filter({ state })}
            options={[
              ["", t("全部状态", "All states")],
              ...["draft", "verified", "offline", "failed", "disabled"].map((v): [string, string] => [
                v,
                managerLabel(v, t),
              ]),
            ]}
          />
          <small>
            {t("匹配", "Matching")} {list.length} / {available.length}
          </small>
        </div>
        <Table
          alwaysPage
          routePage={route.params}
          onPage={filter}
          headers={[
            t("管理器 / 端点", "Manager / endpoint"),
            t("授权项目", "Granted projects"),
            t("连接状态", "Connection health"),
            t("已验证运行类型", "Verified runtimes"),
            t("就绪 / 上报节点", "Ready / reported nodes"),
            t("调度预算", "Scheduling budget"),
            t("最近心跳", "Last heartbeat"),
          ]}
          rows={list.map((m) => {
            const health = managerState(m),
              nodes = m.report.nodes || [],
              size = m.report.capacity;
            return {
              key: m.id,
              cells: [
                <CellName
                  icon={driverIcon(m.kind)}
                  name={m.name}
                  detail={String(m.config.endpoint || m.id)}
                  open={() => go("managers", m.id, route.params)}
                />,
                data.projects
                  .filter((p) => p.config.manager_ids?.includes(m.id))
                  .map((p) => p.name)
                  .join(" · ") || t("暂无授权", "No grants"),
                <>
                  <Flag tone={health === "verified" ? "good" : health === "disabled" ? "neutral" : "warn"}>
                    {managerLabel(health, t)}
                  </Flag>
                  <small className="cp-sub">
                    {driverName(m.kind)} · v{m.revision} ·{" "}
                    {groups.find((g) => g.id === m.group_id)?.name || t("未分组", "Ungrouped")}
                  </small>
                </>,
                (m.report.runtimes || []).map(runtimeName).join(" · ") || "—",
                <CellLink open={() => go("managers", m.id, { ...route.params, tab: "nodes" })}>
                  {health === "verified" ? nodes.filter((n) => n.schedulable !== false).length : 0} /{" "}
                  {nodes.length}
                </CellLink>,
                size ? (
                  <>
                    <b>{size.cpu} vCPU</b>
                    <small className="cp-sub">
                      {t("内存", "RAM")} {size.memory_gib} GiB · {t("磁盘", "Disk")} {size.disk_gib} GiB
                    </small>
                  </>
                ) : (
                  "—"
                ),
                textTime(m.heartbeat),
              ],
            };
          })}
        />
      </Panel>
      {form}
      {groupForm}
    </>
  );
}
