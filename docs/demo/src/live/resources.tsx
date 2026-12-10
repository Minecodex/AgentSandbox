import { driverName, runtimes } from "./presentation";
import { useState } from "react";
import { Action, Field, Pick, useWords } from "../ui";
import { Form, Input, ObjectField, useDetail, type Props } from "./shared";
import { pretty, projectPath, type Manager, type Project } from "./api";
const kinds = ["docker", "kubernetes", "local", "ssh", "firecracker", "windows"];
export function KeysPanel(props: Props & { project: string }) {
  const t = useWords(),
    [token, setToken] = useState(""),
    [revision, bump] = useState(0);
  return (
    <div className="live-stack">
      <Keys key={revision} {...props} />
      <div>
        <Action
          onPress={async () => {
            try {
              const r = await props.api.json<{ token: string }>(
                "/admin" + projectPath(props.project) + "/keys",
                "POST",
                {},
              );
              setToken(r.token);
              bump((v) => v + 1);
              props.refresh();
            } catch (e) {
              props.notify(String(e));
            }
          }}
        >
          {t("生成新密钥", "Generate key")}
        </Action>
      </div>
      {token && (
        <Field title={t("仅本次显示，请保存", "Shown once. Save this key")}>
          <input readOnly value={token} />
        </Field>
      )}
    </div>
  );
}
function Keys({ project, api, notify }: Props & { project: string }) {
  const t = useWords();
  const path = "/admin" + projectPath(project) + "/keys";
  const { value } = useDetail(() => api.list<{ id: string; enabled: boolean }>(path), [api, project]);
  return (
    <div className="live-stack">
      {value?.map((k) => (
        <div className="live-between" key={k.id}>
          <code>{k.id.slice(0, 12)}</code>
          <Action
            small
            disabled={!k.enabled}
            onPress={async () => {
              try {
                await api.json(path + "/" + k.id, "DELETE");
                notify(t("密钥已撤销", "Key revoked"));
              } catch (e) {
                notify(String(e));
              }
            }}
          >
            {t("撤销", "Revoke")}
          </Action>
        </div>
      ))}
    </div>
  );
}
export function ProjectForm({
  item,
  configuration,
  close,
  data,
  api,
  refresh,
}: Props & { item: Project | null; configuration: boolean; close: () => void }) {
  const t = useWords(),
    [name, setName] = useState(item?.name || ""),
    [id, setId] = useState(item?.id || "");
  const [owner, setOwner] = useState(item?.config.owner || ""),
    [description, setDescription] = useState(item?.config.description || "");
  const [parallel, setParallel] = useState(String(item?.config.parallel ?? 8)),
    [grants, setGrants] = useState(item?.config.manager_ids || []);
  const [def, setDef] = useState(item?.config.default_manager_id || ""),
    [runtime, setRuntime] = useState(item?.config.default_runtime || "");
  const currentQuota = item?.config.quota as Record<string, number> | undefined;
  const [quota, setQuota] = useState<Record<string, string>>(
    Object.fromEntries(["cpu", "memory_gib", "disk_gib"].map((k) => [k, String(currentQuota?.[k] ?? "")])),
  );
  const [cfg, setCfg] = useState(pretty(item?.config || {}));
  return (
    <Form
      title={
        configuration
          ? t("项目执行配置", "Project execution settings")
          : item
            ? t("编辑项目与配额", "Edit project and quotas")
            : t("新建项目", "New project")
      }
      close={close}
      submitLabel={configuration ? t("保存执行配置", "Save settings") : t("保存项目", "Save project")}
      save={async () => {
        const config = configuration
          ? {
              ...JSON.parse(cfg),
              manager_ids: grants,
              default_manager_id: grants.includes(def) ? def : null,
              ...(runtime ? { default_runtime: runtime } : {}),
            }
          : { ...item?.config, owner, description, parallel: Number(parallel) };
        if (configuration && !runtime) delete config.default_runtime;
        if (!configuration) {
          if (Object.values(quota).some(Boolean)) {
            if (Object.values(quota).some((n) => !(Number(n) > 0)))
              throw Error(
                t("请填写 CPU、内存与磁盘三项正数配额", "Enter a positive quota for CPU, memory and disk"),
              );
            config.quota = Object.fromEntries(Object.entries(quota).map(([k, v]) => [k, Number(v)]));
          } else delete config.quota;
        }
        await api.json("/admin/projects", "POST", { id, name, config, enabled: item?.enabled ?? true });
        refresh();
      }}
    >
      {configuration ? (
        <>
          <fieldset>
            <legend>{t("授权管理器", "Granted managers")}</legend>
            {data.managers.map((m) => (
              <label className="live-check" key={m.id}>
                <input
                  type="checkbox"
                  checked={grants.includes(m.id)}
                  onChange={(e) =>
                    setGrants(e.target.checked ? [...grants, m.id] : grants.filter((k) => k !== m.id))
                  }
                />
                {m.name}
              </label>
            ))}
          </fieldset>
          <div className="sb-formgrid">
            <Field title={t("默认管理器", "Default manager")}>
              <Pick
                label="Manager"
                value={grants.includes(def) ? def : ""}
                change={setDef}
                options={[
                  ["", "—"],
                  ...grants.map((k): [string, string] => [
                    k,
                    data.managers.find((m) => m.id === k)?.name || k,
                  ]),
                ]}
              />
            </Field>
            <Field title={t("默认运行类型", "Default runtime")}>
              <Pick
                label="Runtime"
                value={runtime}
                change={setRuntime}
                options={
                  [["", t("平台默认", "Platform default")], ...Object.entries(runtimes)] as [string, string][]
                }
              />
            </Field>
          </div>
          <details>
            <summary>{t("执行规格、网络与证据配置", "Execution, network and evidence settings")}</summary>
            <ObjectField label="JSON" value={cfg} set={setCfg} />
          </details>
        </>
      ) : (
        <>
          <div className="sb-formgrid">
            <Input label={t("项目名称", "Project name")} required value={name} set={setName} />
            <Field title={t("项目 ID", "Project ID")}>
              <input
                required
                disabled={!!item}
                placeholder="team-search"
                value={id}
                onChange={(e) => setId(e.target.value)}
                pattern="[a-zA-Z0-9_.\\-]{1,64}"
              />
            </Field>
            <Input label={t("负责人", "Owner")} value={owner} set={setOwner} />
            <Input
              type="number"
              label={t("并发作业上限", "Concurrent job limit")}
              value={parallel}
              set={setParallel}
            />
          </div>
          <Input label={t("项目说明", "Description")} value={description} set={setDescription} />
          <p className="sb-field-title">{t("项目可预留的资源总量", "Project reservation limits")}</p>
          <div className="sb-sizefields">
            {[
              ["cpu", "CPU (vCPU)"],
              ["memory_gib", t("内存 (GiB)", "Memory (GiB)")],
              ["disk_gib", t("磁盘 (GiB)", "Disk (GiB)")],
            ].map(([k, n]) => (
              <Input
                type="number"
                key={k}
                label={n}
                value={quota[k]}
                set={(v) => setQuota({ ...quota, [k]: v })}
              />
            ))}
          </div>
        </>
      )}
    </Form>
  );
}
export function ManagerForm({
  data,
  item,
  api,
  refresh,
  close,
}: Props & { item: Manager | null; close: () => void }) {
  const t = useWords();
  const [id, setId] = useState(item?.id || ""),
    [name, setName] = useState(item?.name || ""),
    [kind, setKind] = useState(item?.kind || "docker"),
    [group, setGroup] = useState(item?.group_id || ""),
    [endpoint, setEndpoint] = useState(
      String(item?.config.endpoint || (item ? "" : "unix:///var/run/docker.sock")),
    ),
    [gvisor, setGvisor] = useState(String((item?.config.handlers as Record<string, string>)?.gvisor || "")),
    [kata, setKata] = useState(String((item?.config.handlers as Record<string, string>)?.kata || "")),
    [namespace, setNamespace] = useState(String(item?.config.namespace || "")),
    [fingerprint, setFp] = useState(""),
    [config, setConfig] = useState(pretty(item?.config || {})),
    [enabled, setEnabled] = useState(item?.enabled ?? true);
  return (
    <Form
      title={
        item
          ? t("编辑管理器连接", "Edit manager connection")
          : t("接入资源管理器", "Connect a resource manager")
      }
      submitLabel={t("保存配置", "Save configuration")}
      close={close}
      save={async () => {
        await api.json("/admin/managers", "POST", {
          id,
          name,
          kind,
          fingerprint: fingerprint || undefined,
          enabled,
          group_id: group || null,
          config: (() => {
            const next = JSON.parse(config);
            if (!next || typeof next !== "object" || Array.isArray(next))
              throw Error(t("需要 JSON 对象", "Expected a JSON object"));
            if (endpoint) next.endpoint = endpoint;
            else delete next.endpoint;
            if (kind === "kubernetes" && namespace) next.namespace = namespace;
            else delete next.namespace;
            if ((kind === "docker" || kind === "kubernetes") && (gvisor || kata))
              next.handlers = { ...(gvisor && { gvisor }), ...(kata && { kata }) };
            else delete next.handlers;
            return next;
          })(),
        });
        refresh();
      }}
    >
      <div className="sb-formgrid">
        <Field title={t("管理器分组", "Group")}>
          <Pick
            label={t("分组", "Group")}
            value={group}
            change={setGroup}
            options={[
              ["", t("未分组", "Ungrouped")],
              ...(data.groups || []).map((g): [string, string] => [g.id, g.name]),
            ]}
          />
        </Field>
        <Input label={t("管理器名称", "Name")} value={name} set={setName} required />

        <Field title={t("原生驱动", "Native driver")}>
          <Pick
            value={kind}
            label="Driver"
            change={(v) => {
              setKind(v);
              setEndpoint(v === "docker" ? "unix:///var/run/docker.sock" : "");
              setNamespace("");
              setGvisor("");
              setKata("");
              setConfig("{}");
            }}
            options={kinds.map((k) => [k, driverName(k)])}
          />
        </Field>
        <Input label="Manager ID" disabled={!!item} value={id} set={setId} required />
        <Input
          label={
            kind === "docker" ? t("Docker daemon API 地址", "Docker Engine API") : t("连接端点", "Endpoint")
          }
          value={endpoint}
          set={setEndpoint}
        />
        {kind === "kubernetes" && (
          <Input label={t("工作负载命名空间", "Workload namespace")} value={namespace} set={setNamespace} />
        )}
        {(kind === "docker" || kind === "kubernetes") && (
          <>
            <Input
              label={t("gVisor 处理器（选填）", "gVisor handler (optional)")}
              value={gvisor}
              set={setGvisor}
            />
            <Input label={t("Kata 处理器（选填）", "Kata handler (optional)")} value={kata} set={setKata} />
          </>
        )}
      </div>
      <Input
        label={t("Runner 客户端证书 SHA-256", "Runner client certificate SHA-256")}
        value={fingerprint}
        set={setFp}
        required={!item}
      />
      <details>
        <summary>{t("其他管理器配置", "Additional manager settings")}</summary>
        <ObjectField
          label={t("管理器配置与凭据引用", "Configuration and credential references")}
          value={config}
          set={setConfig}
        />
      </details>
      <label className="live-check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        {t("接收新作业", "Accept new jobs")}
      </label>
    </Form>
  );
}
