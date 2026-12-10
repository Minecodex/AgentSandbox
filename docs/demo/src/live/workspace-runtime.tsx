import { useState } from "react";
import { Action, Field, Pick, useWords } from "../ui";
import { Empty, Definition } from "../controls";
import {
  Card,
  Scope,
  Table,
  Form,
  Input,
  useDetail,
  ServerPagination,
  type Props,
} from "./shared";
import { projectPath, requestKey, pretty, type Template } from "./api";
import { StateFlag } from "./presentation";
interface Volume {
  id: string;
  name: string;
  manager: string;
  kind: string;
  capacity_gib: number;
  state: string;
  native: string | null;
  native_uid: string | null;
  in_use: boolean;
  last_error?: unknown;
}
interface Warm {
  id: string;
  name: string;
  template_id: string;
  manager: string;
  desired: number;
  ttl_minutes: number;
  ready: number;
  provisioning: number;
  last_error: unknown;
}
export function WorkspaceRuntime(props: Props) {
  const { api, data, scope, filter, route } = props;
  const t = useWords();
  const warm = route.params.tab === "prewarm";
  const [form, show] = useState(false),
    [edit, setEdit] = useState<Warm | null>(null),
    [confirm, setConfirm] = useState<Volume | null>(null),
    [removeWarm, setRemoveWarm] = useState<Warm | null>(null),
    [error, fail] = useState(""),
    [epoch, bump] = useState(0);
  const result = useDetail(async () => {
    if (!scope) return { volumes: [], warm: [], templates: [] };
    const [volumes, warmed, templates] = await Promise.all([
      api.list<Volume>(projectPath(scope) + "/volumes"),
      api.list<Warm>(projectPath(scope) + "/prewarm"),
      api.list<Template>(projectPath(scope) + "/templates"),
    ]);
    return { volumes, warm: warmed, templates };
  }, [api, scope, epoch]);
  const reload = () => bump((v) => v + 1);
  const managers = data.managers.filter((m) =>
    data.projects
      .find((p) => p.id === scope)
      ?.config.manager_ids?.includes(m.id),
  );
  return (
    <div className="live-pad live-stack" data-testid="workspace-runtime">
      <div className="cp-filterbar">
        <Scope
          projects={data.projects}
          value={scope}
          set={(project) => filter({ project })}
        />
        <Action small onPress={reload}>
          {t("刷新", "Refresh")}
        </Action>
        <Action
          small
          primary
          disabled={!scope}
          onPress={() => {
            setEdit(null);
            show(true);
          }}
        >
          {warm
            ? t("配置预热", "Configure prewarm")
            : t("创建持久卷", "Create workspace volume")}
        </Action>
      </div>
      <p className="sb-help">
        {warm
          ? t(
              "SDK 领取已初始化实例，每个实例领取一次；使用后销毁，再补充全新实例。预热占用真实项目配额，不需要登记资源池。",
              "The SDK claims initialized instances once. Used environments are destroyed and replaced with fresh instances. Prewarm consumes real project capacity.",
            )
          : t(
              "文件随工作区卷持久保存，不受七天追踪数据过期影响。实例确认释放后才能删除或重新挂载；Docker 容量用于记账，PVC 容量由存储后端处理。",
              "Workspace data persists independently of seven-day traces. Release an instance before deleting or remounting its volume. Docker capacity is accounting; PVC capacity is delegated to storage.",
            )}
      </p>
      {(error || result.error) && <p role="alert">{error || result.error}</p>}
      {!scope ? (
        <Empty>
          {t(
            "选择项目管理持久工作区和预热配置。",
            "Select a project to manage persistent workspaces and prewarm.",
          )}
        </Empty>
      ) : (
        <ServerPagination.Provider value={null}>
          <Table
            headers={
              warm
                ? [
                    t("预热配置", "Prewarm"),
                    t("管理器 / 模板", "Manager / template"),
                    t("就绪 / 目标", "Ready / desired"),
                    t("准备中", "Provisioning"),
                    t("租期", "Lease"),
                    t("操作", "Actions"),
                  ]
                : [
                    t("工作区卷", "Workspace volume"),
                    t("管理器", "Manager"),
                    t("声明容量", "Declared capacity"),
                    t("状态", "State"),
                    t("原生对象", "Native object"),
                    t("操作", "Actions"),
                  ]
            }
            rows={
              warm
                ? (result.value?.warm || []).map((v) => ({
                    key: v.id,
                    cells: [
                      <>
                        <strong>{v.name}</strong>
                        {v.last_error != null && (
                          <pre className="sb-error">{pretty(v.last_error)}</pre>
                        )}
                      </>,
                      <>
                        {managers.find((m) => m.id === v.manager)?.name ||
                          v.manager}
                        <small>
                          {result.value?.templates.find(
                            (a) => a.id === v.template_id,
                          )?.name || v.template_id}
                        </small>
                      </>,
                      `${v.ready} / ${v.desired}`,
                      v.provisioning,
                      `${v.ttl_minutes} min`,
                      <>
                        <Action
                          small
                          onPress={() => {
                            setEdit(v);
                            show(true);
                          }}
                        >
                          {t("调整目标", "Adjust target")}
                        </Action>
                        <Action small onPress={() => setRemoveWarm(v)}>
                          {t("移除配置", "Remove target")}
                        </Action>
                      </>,
                    ],
                  }))
                : (result.value?.volumes || []).map((v) => ({
                    key: v.id,
                    cells: [
                      <strong>{v.name}</strong>,
                      managers.find((m) => m.id === v.manager)?.name ||
                        v.manager,
                      `${v.capacity_gib} GiB · ${v.kind === "docker" ? t("记账", "accounting") : "PVC"}`,
                      <>
                        <StateFlag state={v.state} />
                        {v.in_use && <small>{t("已租用", "Leased")}</small>}
                        {v.last_error != null && (
                          <pre className="sb-error">{pretty(v.last_error)}</pre>
                        )}
                      </>,
                      <code title={v.native_uid || ""}>{v.native || "—"}</code>,
                      <Action
                        small
                        disabled={
                          v.in_use || ["deleting", "deleted"].includes(v.state)
                        }
                        onPress={() => setConfirm(v)}
                      >
                        {t("删除卷", "Delete volume")}
                      </Action>,
                    ],
                  }))
            }
          />
        </ServerPagination.Provider>
      )}
      {form && (
        <RuntimeForm
          key={scope + String(warm) + edit?.id}
          warm={warm}
          edit={edit}
          props={props}
          templates={result.value?.templates || []}
          close={() => show(false)}
          saved={reload}
        />
      )}
      {removeWarm && (
        <Form
          title={t("移除预热配置", "Remove prewarm target")}
          close={() => setRemoveWarm(null)}
          save={async () => {
            await api.json(
              projectPath(scope) + "/prewarm/" + removeWarm.id,
              "DELETE",
            );
            reload();
          }}
        >
          <p>
            {t(
              "停止补充并释放未领取的实例；已领取的实例继续运行。",
              "Stop replenishment and release unclaimed instances. Claimed instances keep running.",
            )}
          </p>
          <strong>{removeWarm.name}</strong>
        </Form>
      )}
      {confirm && (
        <Form
          title={t("永久删除工作区卷", "Permanently delete workspace volume")}
          close={() => setConfirm(null)}
          submitLabel={t("确认删除数据", "Delete volume data")}
          save={async () => {
            await api.json(
              projectPath(scope) + "/volumes/" + confirm.id,
              "DELETE",
            );
            reload();
          }}
        >
          <p>
            {t(
              "确认删除卷及其中的文件？此操作不能通过追踪记录恢复。",
              "Delete this volume and its files? Trace records cannot recover this data.",
            )}
          </p>
          <strong>{confirm.name}</strong>
        </Form>
      )}
    </div>
  );
}
function RuntimeForm({
  warm,
  edit,
  props,
  templates,
  close,
  saved,
}: {
  warm: boolean;
  edit: Warm | null;
  props: Props;
  templates: Template[];
  close: () => void;
  saved: () => void;
}) {
  const t = useWords(),
    { data, scope, api } = props;
  const [name, setName] = useState(edit?.name || ""),
    [manager, setManager] = useState(edit?.manager || ""),
    [template, setTemplate] = useState(edit?.template_id || ""),
    [size, setSize] = useState("1"),
    [desired, setDesired] = useState(String(edit?.desired ?? 1)),
    [ttl, setTtl] = useState(String(edit?.ttl_minutes ?? 30));
  const [key] = useState(requestKey);
  const managers = data.managers.filter(
    (m) =>
      data.projects
        .find((p) => p.id === scope)
        ?.config.manager_ids?.includes(m.id) &&
      m.enabled &&
      m.online &&
      (warm
        ? m.report.runtimes?.some((r) => !["ssh", "local"].includes(r))
        : m.report.capabilities?.persistent_volumes),
  );
  return (
    <Form
      title={
        warm
          ? t("项目模板预热", "Project template prewarm")
          : t("创建持久工作区卷", "Create persistent workspace volume")
      }
      close={close}
      disabled={!manager || !name || (warm && !template)}
      save={async () => {
        await api.json(
          projectPath(scope) + (warm ? "/prewarm" : "/volumes"),
          "POST",
          warm
            ? {
                id: edit?.id,
                name,
                manager_id: manager,
                template_id: template,
                desired: Number(desired),
                ttl_minutes: Number(ttl),
              }
            : { name, manager_id: manager, capacity_gib: Number(size) },
          key,
        );
        saved();
      }}
    >
      <div className="sb-formgrid">
        <Input required label={t("名称", "Name")} value={name} set={setName} />
        <Field title={t("管理器", "Manager")}>
          <Pick
            label="Manager"
            value={manager}
            change={setManager}
            options={[
              ["", t("选择可用管理器", "Choose available manager")],
              ...managers.map((m) => [m.id, m.name] as [string, string]),
            ]}
          />
        </Field>
        {warm ? (
          <>
            <Field title={t("固定模板版本", "Pinned template revision")}>
              <Pick
                label="Template"
                value={template}
                change={setTemplate}
                options={[
                  ["", t("选择模板", "Choose template")],
                  ...templates
                    .filter((v) => v.kind === "template")
                    .map(
                      (v) =>
                        [v.id, `${v.name} v${v.version}`] as [string, string],
                    ),
                ]}
              />
            </Field>
            <Input
              type="number"
              label={t(
                "目标就绪数，0 为停用",
                "Desired ready count, 0 disables",
              )}
              value={desired}
              set={setDesired}
            />
            <Input
              type="number"
              label={t("领取后的租期（分钟）", "Lease after claim (minutes)")}
              value={ttl}
              set={setTtl}
            />
          </>
        ) : (
          <Input
            type="number"
            label={t("声明容量（GiB）", "Declared capacity (GiB)")}
            value={size}
            set={setSize}
          />
        )}
      </div>
    </Form>
  );
}
export function InitializationReceipt({
  env,
}: {
  env: {
    initialization?: {
      state: string;
      steps: {
        index: number;
        command_id: string;
        receipt: Record<string, unknown>;
      }[];
    };
    workspace_volume?: { id: string; read_only?: boolean };
    prewarm?: {
      config_id: string;
      claimed: boolean;
      claimed_at: string | null;
    };
  };
}) {
  const t = useWords();
  return (
    <Card heading={t("初始化与工作区", "Initialization & workspace")}>
      <Definition
        items={[
          [
            t("初始化状态", "Initialization state"),
            env.initialization?.state || "not_required",
          ],
          [
            t("持久卷", "Persistent volume"),
            env.workspace_volume?.id || t("临时工作区", "Ephemeral workspace"),
          ],
          [
            t("挂载模式", "Mount mode"),
            env.workspace_volume?.read_only
              ? t("只读", "Read only")
              : t("读写", "Read and write"),
          ],
          [
            t("预热领取", "Prewarm claim"),
            env.prewarm
              ? env.prewarm.claimed
                ? t("已领取，使用后销毁", "Claimed; destroy after use")
                : t("等待领取", "Awaiting claim")
              : "—",
          ],
        ]}
      />
      {env.initialization?.steps.map((s) => (
        <details key={s.command_id}>
          <summary>
            {t("初始化步骤", "Initialization step")} {s.index + 1} ·{" "}
            {String(s.receipt.state)}
          </summary>
          <pre className="live-code">{pretty(s.receipt)}</pre>
        </details>
      ))}
    </Card>
  );
}
export function InitializationTimeline({
  api,
  project,
  session,
}: {
  api: import("./api").LiveApi;
  project: string;
  session: string;
}) {
  const t = useWords();
  const result = useDetail(
    () =>
      api.list<import("./api").Env>(
        projectPath(project) +
          "/sessions/" +
          encodeURIComponent(session) +
          "/initializations",
      ),
    [api, project, session],
  );
  if (!result.value?.length && !result.error) return null;
  return (
    <div className="live-stack">
      <h2>{t("工作区初始化", "Workspace initialization")}</h2>
      {result.error && <p role="alert">{result.error}</p>}
      {result.value?.map((env) => (
        <div key={env.sandbox_id}>
          <strong>{env.name}</strong>
          <InitializationReceipt env={env} />
        </div>
      ))}
    </div>
  );
}
