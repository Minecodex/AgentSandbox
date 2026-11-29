import { useState, type ReactNode } from "react";
import { CopyPlus, FileBox, Plus } from "lucide-react";
import { go, useDesk } from "./context";
import { ProjectPicker } from "./project-scope";
import { latestTemplates, publishTemplate, templateBackends, type TemplateInput } from "./control";
import {
  Definition,
  Empty,
  Flag,
  SearchField,
  ViewTabs,
  useChange,
  sizeText,
  splitWords,
} from "./controls";
import { NetworkFields } from "./network-fields";
import { networkPolicyLabel, recordNetworkPolicy } from "./network-policy";
import { backendNames, metrics, type Backend, type Blueprint } from "./model";
import { Action, Dialog, Field, metricName, Panel, Pick, time, Title, useWords } from "./ui";

function TemplateForm({ previous, close }: { previous?: Blueprint; close: () => void }) {
  const { route, store } = useDesk(),
    apply = useChange(),
    t = useWords();
  const scope = route.params.project ?? "";
  function fresh(project: string): TemplateInput {
    const d = store.projects.find((p) => p.id === project)?.defaults;
    return {
      project,
      name: "",
      backend: d && templateBackends.includes(d.backend) ? d.backend : "docker",
      image: d?.image || "python:3.12-slim",
      size: { ...(d?.size ?? { cpu: 1, memory: 2, disk: 4 }) },
      ttl: d?.ttl ?? 45,
      network: { mode: "inherit" },
      ports: [],
    };
  }
  const [form, set] = useState<TemplateInput>(
    () => previous ?? fresh(store.projects.some((p) => p.id === scope) ? scope : ""),
  );
  const [ports, setPorts] = useState(form.ports.join(", "));
  const chooseProject = (id: string) => {
    const draft = fresh(id);
    set(draft);
    setPorts("");
  };
  return (
    <Dialog
      title={
        previous
          ? t("发布模板新版本", "Publish a template revision")
          : t("新建环境模板", "New environment template")
      }
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!store.projects.some((p) => p.id === form.project)) return;
          apply(
            (s) =>
              publishTemplate(
                s,
                { ...form, ports: splitWords(ports).map(Number) },
                previous?.id,
              ),
            (id) => {
              close();
              const prior = route.params.returnProject ?? scope,
                different = !!prior && prior !== form.project;
              go("templates", id, {
                ...route.params,
                project: different ? form.project : prior,
                returnProject: different ? prior : "",
                tab: "templates",
              });
            },
          );
        }}
      >
        {previous ? (
          <Definition
            items={[
              [
                t("归属项目", "Project"),
                store.projects.find((p) => p.id === previous.project)?.name ?? previous.project,
              ],
            ]}
          />
        ) : (
          <Field title={t("归属项目", "Target project")}>
            <ProjectPicker
              purpose="target"
              test="template-project"
              value={form.project}
              change={chooseProject}
            />
          </Field>
        )}
        <div className="sb-formgrid">
          <Field title={t("模板名称", "Template name")}>
            <input
              required
              disabled={!!previous}
              maxLength={60}
              data-testid="template-name"
              value={form.name}
              onChange={(e) => set({ ...form, name: e.target.value })}
            />
          </Field>
          <Field title={t("执行方案", "Runtime profile")}>
            <Pick
              label={t("模板运行时", "Template runtime")}
              value={form.backend}
              change={(v) => set({ ...form, backend: v as Backend })}
              options={templateBackends.map((b) => [b, backendNames[b]])}
            />
          </Field>
        </div>
        <Field title={t("镜像或来宾构件", "Image or guest artifact")}>
          <input
            required
            data-testid="template-image"
            value={form.image}
            onChange={(e) => set({ ...form, image: e.target.value })}
          />
        </Field>
        <div className="sb-sizefields">
          {metrics.map((m) => (
            <Field key={m} title={metricName(m, t) + (m === "cpu" ? " (vCPU)" : " (GiB)")}>
              <input
                required
                min="1"
                type="number"
                value={form.size[m] || ""}
                onChange={(e) => set({ ...form, size: { ...form.size, [m]: Number(e.target.value) } })}
              />
            </Field>
          ))}
        </div>
        <div className="sb-formgrid">
          <Field title={t("默认租期（分钟）", "Default lease (min)")}>
            <input
              min="1"
              max="1440"
              required
              type="number"
              value={form.ttl || ""}
              onChange={(e) => set({ ...form, ttl: Number(e.target.value) })}
            />
          </Field>
          <Field title={t("服务端口", "Service ports")}>
            <input value={ports} placeholder="8000, 8080" onChange={(e) => setPorts(e.target.value)} />
          </Field>
        </div>
        <NetworkFields
          policy={form.network ?? (previous ? recordNetworkPolicy(previous) : { mode: "inherit" })}
          onChange={(network) => set({ ...form, network })}
          test="template-network"
        />
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button className="sb-submit" data-testid="publish-template" disabled={!form.project}>
            {t("发布版本", "Publish revision")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function Templates() {
  const { store, route } = useDesk(),
    t = useWords(),
    [form, setForm] = useState<Blueprint | "new" | null>(null);
  const { project: scope = "", q: query = "", runtime = "" } = route.params;
  const selected = store.templates.find((v) => v.id === route.id && (!scope || v.project === scope)),
    snap = store.snapshots.find((v) => v.id === route.id && (!scope || v.project === scope));
  const snapshotTemplate = snap?.templateId
    ? store.templates.find((v) => v.project === snap.project && v.id === snap.templateId)
    : undefined;
  const lineage = selected
    ? store.templates
        .filter(
          (v) => v.project === selected.project && v.name.toLowerCase() === selected.name.toLowerCase(),
        )
        .sort((a, b) => b.revision - a.revision)
    : [];
  const latest = latestTemplates(store, scope || undefined),
    allSnaps = store.snapshots.filter((v) => !scope || v.project === scope);
  const ownerName = (id: string) => store.projects.find((p) => p.id === id)?.name ?? id;
  const update = (values: Record<string, string>) =>
    go("templates", "", { ...route.params, ...values, page: "" });
  const shown = latest.filter(
    (v) =>
      (!runtime || runtime === v.backend) &&
      (v.name + " " + v.image).toLowerCase().includes(query.toLowerCase()),
  );
  const snaps = allSnaps.filter(
    (s) =>
      (!runtime || s.backend === runtime) &&
      (s.name + " " + s.source).toLowerCase().includes(query.toLowerCase()),
  );
  const tab = route.params.tab === "snapshots" || snap ? "snapshots" : "templates";
  const leave = () =>
    go("templates", "", {
      ...route.params,
      project: route.params.returnProject ?? scope,
      returnProject: "",
      tab,
    });
  if (route.id && !selected && !snap)
    return (
      <Panel>
        <Empty action={<Action onPress={leave}>{t("返回列表", "Back to list")}</Action>}>
          {t(
            "当前范围中找不到该模板或快照。",
            "This template or snapshot is unavailable in the selected scope.",
          )}
        </Empty>
      </Panel>
    );
  return (
    <>
      <Title
        heading={t("模板与快照", "Templates & snapshots")}
        detail={t(
          "管理启动规格和可恢复的工作区版本。",
          "Manage launch specifications and restorable workspace versions.",
        )}
      >
        <Action primary test="new-template" onPress={() => setForm("new")}>
          <Plus size={16} />
          {t("新建模板", "New template")}
        </Action>
      </Title>
      <Panel className="sb-listpanel">
        <ViewTabs
          label={t("环境资产", "Environment assets")}
          test="catalog-tab"
          value={tab}
          change={(v) => update({ tab: v })}
          options={[
            { id: "templates", label: t("环境模板", "Templates"), count: latest.length },
            { id: "snapshots", label: t("工作区快照", "Workspace snapshots"), count: allSnaps.length },
          ]}
        >
          <div className="cp-filterbar">
            <ProjectPicker
              test="templates-project"
              value={scope}
              change={(project) => update({ project })}
            />
            <SearchField
              label={t("搜索名称或来源", "Search name or origin")}
              value={query}
              onChange={(q) => update({ q })}
            />
            <Pick
              label={t("运行时", "Runtime")}
              value={runtime}
              change={(runtime) => update({ runtime })}
              options={[
                ["", t("全部运行时", "All runtimes")],
                ...templateBackends.map((k) => [k, backendNames[k]] as [string, string]),
              ]}
            />
          </div>
          {tab === "templates" ? (
            <div className="sb-table-scroll">
              <table className="sb-table">
                <thead>
                  <tr>
                    {[
                      t("模板 / 镜像", "Template / image"),
                      t("项目", "Project"),
                      t("运行时", "Runtime"),
                      t("发布版本", "Revision"),
                      t("CPU · 内存 / 磁盘", "CPU · RAM / disk"),
                      t("默认租期", "Lease"),
                      t("操作", "Actions"),
                    ].map((l) => (
                      <th key={l}>{l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((v) => (
                    <tr key={v.id}>
                      <td>
                        <button
                          className="sb-node"
                          onClick={() => go("templates", v.id, { ...route.params, tab: "templates" })}
                        >
                          <span className="sb-node-icon">
                            <FileBox size={17} />
                          </span>
                          <span>
                            <strong>{v.name}</strong>
                            <small>{v.image}</small>
                          </span>
                        </button>
                      </td>
                      <td>{ownerName(v.project)}</td>
                      <td>{backendNames[v.backend]}</td>
                      <td>
                        <Flag tone="accent">v{v.revision}</Flag>
                      </td>
                      <td>{sizeText(v.size)}</td>
                      <td>{v.ttl} min</td>
                      <td>
                        <Action
                          small
                          onPress={() => go("instances", "new", { project: v.project, template: v.id })}
                        >
                          {t("创建实例", "Create instance")}
                        </Action>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="sb-table-scroll">
              <table className="sb-table">
                <thead>
                  <tr>
                    {[
                      t("快照", "Snapshot"),
                      t("项目", "Project"),
                      t("来源实例", "Source instance"),
                      t("冻结内容", "Saved state"),
                      t("创建时间", "Created"),
                      t("操作", "Actions"),
                    ].map((l) => (
                      <th key={l}>{l}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {snaps.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <button
                          className="sb-run-link"
                          onClick={() => go("templates", s.id, { ...route.params, tab: "snapshots" })}
                        >
                          <strong>{s.name}</strong>
                          <code>{s.id}</code>
                        </button>
                      </td>
                      <td>{ownerName(s.project)}</td>
                      <td>
                        <button
                          className="sb-link"
                          onClick={() => go("instances", s.source, { project: s.project })}
                        >
                          {store.instances.find((i) => i.id === s.source)?.name ?? s.source}
                        </button>
                      </td>
                      <td>manifest · r{s.revision}</td>
                      <td>{time(s.created)}</td>
                      <td>
                        <Action
                          small
                          onPress={() => go("instances", "new", { project: s.project, snapshot: s.id })}
                        >
                          {t("恢复为新实例", "Restore as new")}
                        </Action>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(tab === "templates" ? !shown.length : !snaps.length) && (
            <Empty>
              {tab === "templates"
                ? t("没有匹配的模板，可新建模板。", "No matching templates. Create one to start.")
                : t(
                    "没有匹配的快照，可在支持的实例详情中创建。",
                    "No matching snapshots. Capture one from a supported instance.",
                  )}
            </Empty>
          )}
        </ViewTabs>
      </Panel>
      {selected && !form && (
        <Dialog title={selected.name + " · v" + selected.revision} close={leave}>
          <Definition
            items={[
              [t("归属项目", "Project"), ownerName(selected.project)],
              [t("镜像", "Image"), selected.image],
              [
                t("运行时 / 规格", "Runtime / size"),
                backendNames[selected.backend] + " · " + sizeText(selected.size),
              ],
              [t("默认租期", "Default lease"), selected.ttl + " min"],
              [
                t("出站网络策略", "Egress network policy"),
                networkPolicyLabel(recordNetworkPolicy(selected), t),
              ],
              [t("服务端口", "Ports"), selected.ports.join(", ") || "—"],
            ]}
          />
          <h3 className="cp-section-title">{t("已发布版本", "Published revisions")}</h3>
          {lineage.map((v) => (
            <button
              className="cp-activity"
              key={v.id}
              onClick={() => go("templates", v.id, { ...route.params, tab: "templates" })}
            >
              <strong>
                v{v.revision} · {v.image}
              </strong>
              <code>{v.id}</code>
            </button>
          ))}
          <div className="sb-footer-actions">
            <Action disabled={lineage[0]?.id !== selected.id} onPress={() => setForm(selected)}>
              <CopyPlus size={15} />
              {t("发布新版本", "New revision")}
            </Action>
            <Action
              primary
              onPress={() =>
                go("instances", "new", { project: selected.project, template: selected.id })
              }
            >
              {t("从此版本创建", "Launch this revision")}
            </Action>
          </div>
        </Dialog>
      )}
      {snap && (
        <Dialog title={snap.name} close={leave}>
          <Definition
            items={[
              [t("归属项目", "Project"), ownerName(snap.project)],
              [t("快照 ID", "Snapshot ID"), snap.id],
              [t("出站网络策略", "Egress network policy"), networkPolicyLabel(recordNetworkPolicy(snap), t)],
              [
                t("来源实例", "Source instance"),
                <button
                  className="sb-link"
                  onClick={() => go("instances", snap.source, { project: snap.project })}
                >
                  {snap.source}
                </button>,
              ],
              ...(snapshotTemplate
                ? [
                    [
                      t("模板版本", "Template revision"),
                      <button
                        className="sb-link"
                        onClick={() =>
                          go("templates", snap.templateId, { ...route.params, tab: "templates" })
                        }
                      >
                        {snapshotTemplate.name}
                        {" · v"}
                        {snapshotTemplate.revision}
                      </button>,
                    ] as [string, ReactNode],
                  ]
                : []),
              [
                t("冻结的启动配置", "Frozen launch configuration"),
                backendNames[snap.backend] + " · " + snap.image + " · " + sizeText(snap.size),
              ],
              [t("工作区清单", "Workspace manifest"), "fixtures/manifest.json · r" + snap.revision],
              [
                t("冻结的 notes.md", "Frozen notes.md"),
                <pre className="cp-text-preview">{snap.note || t("（空文件）", "(empty file)")}</pre>,
              ],
              [
                t("恢复范围", "Restore scope"),
                t("工作区文件、启动规格和网络设置", "Workspace files, launch spec and network settings"),
              ],
            ]}
          />
          <div className="sb-footer-actions">
            <Action
              primary
              onPress={() => go("instances", "new", { project: snap.project, snapshot: snap.id })}
            >
              {t("恢复为新实例", "Restore as new")}
            </Action>
          </div>
        </Dialog>
      )}
      {form && <TemplateForm previous={form === "new" ? undefined : form} close={() => setForm(null)} />}
    </>
  );
}
