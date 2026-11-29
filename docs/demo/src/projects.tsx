import { useState } from "react";
import { CirclePause, CodeXml, Folder, KeyRound, Layers3, Pencil, Plus, Settings2 } from "lucide-react";
import { go, useDesk } from "./context";
import { ProjectPicker } from "./project-scope";
import { ProjectExecution } from "./project-execution";
import { ProjectOutputStorage, readableBytes } from "./project-output-storage";
import { outputUsage } from "./output-storage";
import { projectManagers, verified } from "./infrastructure";
import { changeKey, instancesFor, projectDefaults, saveProject } from "./control";
import { Definition, Empty, Flag, SearchField, ViewTabs, useChange } from "./controls";
import { holdsLease, metrics, projectUsage, type ProjectRecord } from "./model";
import { Action, Dialog, Field, Panel, Pick, time, Title, useWords, metricName } from "./ui";

function ProjectForm({ p, close }: { p?: ProjectRecord; close: () => void }) {
  const { store, route } = useDesk(),
    t = useWords(),
    apply = useChange(),
    [form, set] = useState(() => p ?? projectDefaults("", store.clock));
  return (
    <Dialog
      title={p ? t("编辑项目与配额", "Edit project and quotas") : t("新建项目", "Create project")}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(
            (s) => saveProject(s, form, Boolean(p)),
            (id) => {
              close();
              const prior = route.params.returnProject ?? route.params.project ?? "",
                different = !!prior && prior !== id;
              go("projects", id, {
                ...route.params,
                project: different ? id : prior,
                returnProject: different ? prior : "",
                tab: "",
                action: "",
              });
            },
          );
        }}
      >
        <div className="sb-formgrid">
          <Field title={t("项目名称", "Project name")}>
            <input
              required
              maxLength={60}
              data-testid="project-name"
              value={form.name}
              onChange={(e) => set({ ...form, name: e.target.value })}
            />
          </Field>
          <Field title={t("项目 ID", "Project ID")}>
            <input
              required
              disabled={!!p}
              data-testid="project-slug"
              pattern="[a-z][a-z0-9\-]{1,39}"
              placeholder="team-search"
              value={form.id}
              onChange={(e) => set({ ...form, id: e.target.value })}
            />
          </Field>
          <Field title={t("负责人", "Owner")}>
            <input
              required
              maxLength={60}
              value={form.owner}
              onChange={(e) => set({ ...form, owner: e.target.value })}
            />
          </Field>
          <Field title={t("并发作业上限", "Concurrent job limit")}>
            <input
              required
              type="number"
              min="1"
              value={form.parallel || ""}
              onChange={(e) => set({ ...form, parallel: Number(e.target.value) })}
            />
          </Field>
        </div>
        <Field title={t("项目说明", "Description")}>
          <input
            maxLength={160}
            value={form.description}
            onChange={(e) => set({ ...form, description: e.target.value })}
          />
        </Field>
        <p className="sb-field-title">{t("项目可预留的资源总量", "Project reservation limits")}</p>
        <div className="sb-sizefields">
          {metrics.map((m) => (
            <Field key={m} title={metricName(m, t) + (m === "cpu" ? " (vCPU)" : " (GiB)")}>
              <input
                required
                min="1"
                type="number"
                value={form.limit[m] || ""}
                onChange={(e) =>
                  set({ ...form, limit: { ...form.limit, [m]: Number(e.target.value) } })
                }
              />
            </Field>
          ))}
        </div>
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button type="submit" className="sb-submit" data-testid="project-save">
            {t("保存项目", "Save project")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function ProjectDetail({ p }: { p: ProjectRecord }) {
  const { store, commit, route } = useDesk(),
    t = useWords(),
    apply = useChange(),
    [allocate, setAllocate] = useState(false),
    [edit, setEdit] = useState(false),
    [keyLabel, setLabel] = useState(""),
    [revoke, setRevoke] = useState("");
  const used = projectUsage(store, p.id),
    managers = projectManagers(store, p.id),
    boxes = instancesFor(store, p.id),
    runs = store.runs.filter((r) => r.request.project === p.id);
  const tab = ["keys", "storage"].includes(route.params.tab) ? route.params.tab : "summary";
  const storage = outputUsage(store, p.id);
  return (
    <>
      <button
        className="sb-back"
        onClick={() =>
          go("projects", "", {
            ...route.params,
            project: route.params.returnProject ?? route.params.project ?? "",
            returnProject: "",
            tab: "",
            action: "",
          })
        }
      >
        {t("返回项目列表", "Back to projects")}
      </button>
      <div className="project-detail-heading">
        <Title heading={p.name} detail={p.id + " · " + p.owner}>
          <Action test="execution-settings" onPress={() => setAllocate(true)}>
            <Layers3 size={15} />
            {t("执行配置", "Execution settings")}
          </Action>
          <Action onPress={() => setEdit(true)}>
            <Pencil size={14} />
            {t("编辑项目", "Edit project")}
          </Action>
          <Action
            onPress={() =>
              commit((s) => ({
                ...s,
                projects: s.projects.map((x) => (x.id === p.id ? { ...x, enabled: !x.enabled } : x)),
              }))
            }
          >
            <CirclePause size={14} />
            {p.enabled ? t("暂停调度", "Pause admission") : t("恢复调度", "Resume admission")}
          </Action>
          <Action primary onPress={() => go("sdk", "", { project: p.id })}>
            <CodeXml size={15} />
            {t("SDK 接入", "SDK integration")}
          </Action>
        </Title>
      </div>
      <ViewTabs
        label={t("项目详情", "Project detail")}
        test="project-tab"
        value={tab}
        change={(v) => go("projects", p.id, { ...route.params, tab: v })}
        options={[
          { id: "summary", label: t("项目概况", "Summary") },
          { id: "storage", label: t("产物存储", "Output storage") },
          { id: "keys", label: t("访问凭据", "Access keys"), count: p.keys.length },
        ]}
      >
        {tab === "summary" ? (
          <div className="cp-two">
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Settings2 size={17} />
                  {t("资源配额", "Resource quotas")}
                </h2>
                <Flag tone={p.enabled ? "good" : "warn"}>
                  {p.enabled ? t("接收新作业", "Accepting work") : t("暂停调度", "Admission paused")}
                </Flag>
              </div>
              <div className="cp-padded">
                {metrics.map((m) => (
                  <div className="cp-budget" key={m}>
                    <span>{metricName(m, t)}</span>
                    <i>
                      <b style={{ width: Math.min(100, (used[m] / p.limit[m]) * 100) + "%" }} />
                    </i>
                    <code>
                      {used[m]} / {p.limit[m]} {m === "cpu" ? "vCPU" : "GiB"}
                    </code>
                  </div>
                ))}
                <Definition
                  items={[
                    [t("并发作业", "Active jobs"), runs.filter(holdsLease).length + " / " + p.parallel],
                    [
                      t("产物存储", "Output storage"),
                      <button
                        className="sb-link"
                        data-testid="project-storage-overview"
                        onClick={() => go("projects", p.id, { ...route.params, tab: "storage" })}
                      >
                        {readableBytes(storage.usedBytes)} / {readableBytes(storage.limitBytes)}
                      </button>,
                    ],
                    [t("负责人", "Owner"), p.owner],
                    [
                      t("授权管理器", "Authorized managers"),
                      managers.map((manager) => manager.name).join(" · ") || t("尚未授权", "No grants"),
                    ],
                    [
                      t("默认执行", "Default execution"),
                      (managers.find((m) => m.id === p.defaults.managerId)?.name ?? "—") +
                        (p.defaults.managerId
                          ? " · " + p.defaults.backend + " · " + p.defaults.ttl + " min"
                          : ""),
                    ],
                    [
                      t("证据要求", "Evidence requirements"),
                      p.requiredEvidence?.length
                        ? p.requiredEvidence
                            .map((k) =>
                              k === "workspace_diff"
                                ? t("工作区文件差异", "Workspace file changes")
                                : t("网络出口目的地", "Network destinations"),
                            )
                            .join(" · ")
                        : t("尽力采集，标出缺口", "Best effort with visible gaps"),
                    ],
                    [t("用途", "Description"), p.description || "—"],
                  ]}
                />
              </div>
            </Panel>
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Layers3 size={17} />
                  {t("项目工作区", "Project workspace")}
                </h2>
              </div>
              {(
                [
                  [
                    "sdk",
                    t("已验证管理器", "Verified managers"),
                    managers.filter((m) => verified(m)).length,
                  ],
                  ["instances", t("沙箱实例", "Sandbox instances"), boxes.length],
                  ["traces", t("执行记录", "Executions"), runs.length],
                  [
                    "templates",
                    t("模板版本", "Template versions"),
                    store.templates.filter((v) => v.project === p.id).length,
                  ],
                ] as const
              ).map(([page, label, n]) => (
                <button
                  key={page}
                  className="cp-activity"
                  onClick={() => go(page, "", { project: p.id })}
                >
                  <strong>{label}</strong>
                  <code>{n}</code>
                </button>
              ))}
            </Panel>
          </div>
        ) : tab === "storage" ? (
          <ProjectOutputStorage key={p.id} p={p} />
        ) : (
          <Panel>
            <div className="sb-cardhead">
              <h2>
                <KeyRound size={17} />
                {t("SDK 访问凭据", "SDK credentials")}
              </h2>
            </div>
            <p className="cp-inset-note">
              {t(
                "凭据引用用于模拟 SDK 鉴权。吊销后，使用该引用的新请求会被拒绝。",
                "Credential references model SDK access. Revoked references reject new requests.",
              )}
            </p>
            <form
              className="cp-filterbar"
              onSubmit={(e) => {
                e.preventDefault();
                apply(
                  (s) => changeKey(s, p.id, keyLabel),
                  () => setLabel(""),
                );
              }}
            >
              <input
                className="cp-input"
                required
                maxLength={50}
                aria-label={t("新凭据名称", "New credential label")}
                placeholder={t("新凭据名称", "New credential label")}
                value={keyLabel}
                onChange={(e) => setLabel(e.target.value)}
              />
              <button className="sb-submit" type="submit">
                {t("签发模拟凭据", "Issue demo key")}
              </button>
            </form>
            <div className="sb-table-scroll">
              <table className="sb-table">
                <thead>
                  <tr>
                    {[
                      t("名称", "Name"),
                      t("凭据引用", "Key reference"),
                      t("状态", "Status"),
                      t("签发时间", "Issued"),
                      t("操作", "Actions"),
                    ].map((l) => (
                      <th key={l}>{l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {p.keys.map((k) => (
                    <tr key={k.id}>
                      <td>{k.label}</td>
                      <td>
                        <code>{k.id}</code>
                      </td>
                      <td>
                        <Flag tone={k.active ? "good" : "neutral"}>
                          {k.active ? t("有效", "Active") : t("已吊销", "Revoked")}
                        </Flag>
                      </td>
                      <td>{time(k.issued)}</td>
                      <td>
                        <Action small disabled={!k.active} onPress={() => setRevoke(k.id)}>
                          {t("吊销", "Revoke")}
                        </Action>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}
      </ViewTabs>
      {(allocate || route.params.action === "execution") && (
        <ProjectExecution
          p={p}
          close={() => {
            setAllocate(false);
            if (route.params.from === "sdk") {
              go("sdk", "", { project: p.id, resumeDraft: "1" });
              return;
            }
            if (route.params.action === "execution")
              go("projects", p.id, { ...route.params, action: "" });
          }}
        />
      )}
      {edit && <ProjectForm p={p} close={() => setEdit(false)} />}
      {revoke && (
        <Dialog title={t("吊销模拟凭据", "Revoke demo credential")} close={() => setRevoke("")}>
          <p>
            {revoke} ·{" "}
            {t(
              "此凭据将停止接受新的 SDK 作业。",
              "New SDK operations using this reference will be rejected.",
            )}
          </p>
          <div className="sb-footer-actions">
            <Action onPress={() => setRevoke("")}>{t("取消", "Cancel")}</Action>
            <Action
              primary
              onPress={() =>
                apply(
                  (s) => changeKey(s, p.id, "", revoke),
                  () => setRevoke(""),
                )
              }
            >
              {t("确认吊销", "Confirm revocation")}
            </Action>
          </div>
        </Dialog>
      )}
    </>
  );
}
export function Projects() {
  const { store, route } = useDesk(),
    t = useWords(),
    [create, setCreate] = useState(false),
    [grantId, setGrantId] = useState("");
  const { project: scope = "", q: query = "", state: filter = "all" } = route.params;
  const update = (patch: Record<string, string>) => go("projects", "", { ...route.params, ...patch });
  const scoped = store.projects.filter((p) => !scope || p.id === scope);
  const grant = store.projects.find((p) => p.id === grantId);
  const p = scoped.find((p) => p.id === route.id);
  if (p) return <ProjectDetail key={p.id} p={p} />;
  if (route.id)
    return (
      <Panel>
        <Empty
          action={
            <Action onPress={() => update({ tab: "", action: "" })}>
              {t("返回项目列表", "Back to projects")}
            </Action>
          }
        >
          {t("当前范围中找不到此项目。", "Project unavailable in this scope.")}
        </Empty>
      </Panel>
    );
  const list = scoped.filter(
    (p) =>
      (filter === "all" || (filter === "active") === p.enabled) &&
      (p.name + " " + p.id + " " + p.owner).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <Title
        heading={t("项目列表", "Projects")}
        detail={t(
          "配置项目使用的管理器、默认执行规格、配额与 SDK 凭据。",
          "Manage authorized providers, execution defaults, quotas and SDK credentials.",
        )}
      >
        <Action primary test="new-project" onPress={() => setCreate(true)}>
          <Plus size={16} />
          {t("新建项目", "Create project")}
        </Action>
      </Title>
      <div className="cp-project-stats">
        {[
          [t("项目总数", "Projects"), scoped.length],
          [t("接收新作业", "Accepting work"), scoped.filter((p) => p.enabled).length],
          [t("已暂停调度", "Admission paused"), scoped.filter((p) => !p.enabled).length],
          [
            t("有效 SDK 凭据", "Active SDK keys"),
            scoped.reduce((n, p) => n + p.keys.filter((k) => k.active).length, 0),
          ],
        ].map(([name, n]) => (
          <Panel key={name} className="sb-trace-kpi">
            <small>{name}</small>
            <strong>{n}</strong>
          </Panel>
        ))}
      </div>
      <Panel className="sb-listpanel">
        <div className="cp-filterbar">
          <ProjectPicker
            test="projects-project"
            value={scope}
            change={(project) => update({ project })}
          />
          <SearchField
            label={t("搜索项目或负责人", "Search projects or owners")}
            value={query}
            onChange={(q) => update({ q })}
          />
          <Pick
            label={t("项目状态", "Project status")}
            value={filter}
            change={(state) => update({ state: state === "all" ? "" : state })}
            options={[
              ["all", t("全部状态", "All states")],
              ["active", t("接收作业", "Active")],
              ["paused", t("暂停调度", "Paused")],
            ]}
          />
          <small>
            {list.length} {t("个项目", "projects")}
          </small>
        </div>
        <div className="sb-table-scroll">
          <table className="sb-table">
            <thead>
              <tr>
                {[
                  t("项目 / 标识", "Project / ID"),
                  t("负责人", "Owner"),
                  t("调度状态", "Admission"),
                  t("执行配置", "Execution settings"),
                  t("默认管理器 / 运行时", "Default manager / runtime"),
                  t("活动沙箱", "Active sandboxes"),
                  t("并发 / 上限", "Jobs / limit"),
                  t("CPU 预留 / 配额", "CPU held / quota"),
                ].map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((p) => {
                const def = store.managers.find((m) => m.id === p.defaults.managerId);
                return (
                  <tr key={p.id}>
                    <td>
                      <button
                        className="sb-node"
                        data-testid={"open-project-" + p.id}
                        onClick={() => go("projects", p.id, { ...route.params })}
                      >
                        <span className="sb-node-icon">
                          <Folder size={18} />
                        </span>
                        <span>
                          <strong>{p.name}</strong>
                          <small>{p.id}</small>
                        </span>
                      </button>
                    </td>
                    <td>{p.owner}</td>
                    <td>
                      <Flag tone={p.enabled ? "good" : "warn"}>
                        {p.enabled ? t("接收作业", "Active") : t("暂停调度", "Paused")}
                      </Flag>
                    </td>
                    <td>
                      <Action small test={"configure-" + p.id} onPress={() => setGrantId(p.id)}>
                        {t("执行配置", "Execution settings")} · {p.managerIds.length}
                      </Action>
                    </td>
                    <td>
                      {def ? (
                        <>
                          <strong>{def.name}</strong>
                          <small className="cp-sub">
                            {p.defaults.backend} · {p.defaults.ttl} min
                          </small>
                        </>
                      ) : (
                        <span className="sb-muted">{t("待配置", "Not configured")}</span>
                      )}
                    </td>
                    <td>
                      <button
                        className="sb-link"
                        onClick={() => go("instances", "", { project: p.id })}
                      >
                        {instancesFor(store, p.id).filter((i) => i.phase !== "terminated").length}
                      </button>
                    </td>
                    <td>
                      {store.runs.filter((r) => r.request.project === p.id && holdsLease(r)).length} /{" "}
                      {p.parallel}
                    </td>
                    <td>
                      {projectUsage(store, p.id).cpu} / {p.limit.cpu} vCPU
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty>{t("没有匹配的项目", "No matching projects")}</Empty>}
      </Panel>
      {grant && <ProjectExecution p={grant} close={() => setGrantId("")} />}
      {create && <ProjectForm close={() => setCreate(false)} />}
    </>
  );
}
