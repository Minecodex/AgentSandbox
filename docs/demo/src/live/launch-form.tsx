import { useState } from "react";
import { Field, Pick, useWords } from "../ui";
import { Empty, ViewTabs } from "../controls";
import { Form, Input, ObjectField, type Props } from "./shared";
import { projectPath, requestKey, type Json, type Template } from "./api";
import { managerState, runtimeName, runtimes } from "./presentation";
type Mode = "image" | "template" | "attach";
export function LaunchForm({
  data,
  api,
  scope,
  refresh,
  close,
  initial = "image",
  asset,
}: Props & { close: () => void; initial?: Mode; asset?: Template }) {
  const t = useWords(),
    [project, setProject] = useState(asset?.project || scope),
    [mode, setMode] = useState<Mode>(asset ? "template" : initial);
  const [name, setName] = useState(asset?.name || ""),
    [mgr, chooseManager] = useState(""),
    [runtime, chooseRuntime] = useState("");
  const [image, setImage] = useState(""),
    [template, setTemplate] = useState(asset?.id || ""),
    [advanced, setAdvanced] = useState("");
  const [cpu, setCpu] = useState(""),
    [memory, setMemory] = useState(""),
    [disk, setDisk] = useState(""),
    [ttl, setTtl] = useState("");
  const [host, setHost] = useState(""),
    [credential, setCredential] = useState(""),
    [trust, setTrust] = useState("");
  const entry = data.projects.find((p) => p.id === project),
    cfg = entry?.config;
  const allowed = (r: string) =>
    mode === "attach" ? ["local", "ssh"].includes(r) : !["local", "ssh"].includes(r);
  const compatible = data.managers.filter(
    (m) =>
      cfg?.manager_ids?.includes(m.id) && managerState(m) === "verified" && m.report.runtimes?.some(allowed),
  );
  const managerId = mgr || cfg?.default_manager_id || "";
  const selected = compatible.find((m) => m.id === managerId);
  const choices = (selected?.report.runtimes || []).filter(allowed);
  const assets = data.templates.filter((a) => a.project === project);
  const chosen = assets.find((a) => a.id === template);
  const actualRuntime =
    (mode === "template" && chosen?.spec.runtime) ||
    runtime ||
    (choices.includes(cfg?.default_runtime || "")
      ? cfg?.default_runtime
      : choices.length === 1
        ? choices[0]
        : "");
  const[init,setInit]=useState(""),[volume,setVolume]=useState(""),[readOnly,setReadOnly]=useState(false);
  const launchKey = useState(requestKey)[0];
  function clearTarget() {
    chooseManager("");
    chooseRuntime("");
    setTemplate("");
    setAdvanced("");
  }
  const canLaunch =
    !!project &&
    !!selected &&
    !!actualRuntime &&
    choices.includes(String(actualRuntime)) &&
    (mode !== "template" || !!chosen);
  return (
    <Form
      title={
        asset?.kind === "snapshot"
          ? t("从快照恢复新实例", "Restore a new instance")
          : t("创建或连接沙箱", "Create or connect a sandbox")
      }
      close={close}
      disabled={!canLaunch}
      submitLabel={
        mode === "attach" ? t("连接环境", "Connect environment") : t("创建实例", "Create instance")
      }
      save={async () => {
        const extra: Json = advanced.trim() ? JSON.parse(advanced) : {};
        if (!extra || Array.isArray(extra) || typeof extra !== "object")
          throw Error(t("环境规格需要 JSON 对象", "Environment settings require a JSON object"));
        const resources = Object.fromEntries(
          Object.entries({ cpu, memory_gib: memory, disk_gib: disk })
            .filter(([, v]) => v !== "")
            .map(([k, v]) => [k, Number(v)]),
        );
        const spec: Json = { ...extra, mode: mode === "attach" ? "attach" : "create" };
        if (mode === "template") spec.artifact = { kind: "template", ref: template };
        else if (mode === "image" && image.trim()) spec.artifact = { kind: "image", ref: image.trim() };
        if (mode !== "template" && actualRuntime) spec.runtime = actualRuntime;
        if (selected) spec.manager_id = selected.id;
        if (Object.keys(resources).length)
          spec.resources = { ...((extra.resources as Json) || {}), ...resources };
        if (ttl) spec.ttl_minutes = Number(ttl);
        if(init.trim())spec.initialization={commands:init.split("\n").map(s=>s.trim()).filter(Boolean).map(command=>({type:"exec",command})),timeout_ms:300000};
        if(volume.trim())spec.workspace_volume={id:volume.trim(),read_only:readOnly};
        for (const [key, value] of Object.entries({ host, credential_ref: credential, trust_ref: trust }))
          if (mode === "attach" && value.trim()) spec[key] = value.trim();
        await api.json(
          projectPath(project) + "/environments",
          "POST",
          { name, environment: spec },
          launchKey,
        );
        refresh();
      }}
    >
      <Field title={t("所属项目", "Project")}>
        <Pick
          label="Project"
          value={project}
          change={(v) => {
            setProject(v);
            clearTarget();
          }}
          options={
            asset
              ? [[asset.project, entry?.name || asset.project]]
              : [
                  ["", t("选择项目", "Select a project")],
                  ...data.projects.map((p): [string, string] => [p.id, p.name]),
                ]
          }
        />
      </Field>
      {entry&&<details><summary>{t("初始化与持久工作区","Initialization & persistent workspace")}</summary><ObjectField label={t("初始化 Shell 命令，每行一步（可选）","Initialization Shell commands, one per line (optional)")} value={init} set={setInit}/><Input label={t("项目持久卷 ID（可选）","Project volume ID (optional)")} value={volume} set={setVolume}/><label><input type="checkbox" checked={readOnly} onChange={e=>setReadOnly(e.target.checked)}/>{t("只读挂载","Read-only mount")}</label><p className="sb-help">{t("初始化成功后实例才会就绪；已有持久卷不再从源码重新播种。","The instance becomes ready after successful initialization. Existing volume contents are not reseeded.")}</p></details>}
      {!entry ? (
        <p className="sb-help">
          {t(
            "选择项目以载入可用的管理器和执行配置。",
            "Select a project to load its managers and execution settings.",
          )}
        </p>
      ) : (
        <>
          <ViewTabs
            test="launch-mode"
            label={t("环境来源", "Environment source")}
            value={mode}
            change={(v) => {
              if (asset || v === mode) return;
              setMode(v as Mode);
              clearTarget();
            }}
            options={
              asset
                ? [{ id: "template", label: t("从此版本创建", "Use this version") }]
                : [
                    { id: "image", label: t("从镜像创建", "From image") },
                    { id: "template", label: t("从模板创建", "From template") },
                    { id: "attach", label: t("接入已有环境", "Attach environment") },
                  ]
            }
          >
            <div className="sb-formgrid">
              <Input required label={t("实例名称", "Sandbox name")} value={name} set={setName} />
              {
                <Field title={t("执行管理器", "Execution manager")}>
                  <Pick
                    label="Manager"
                    value={selected?.id || ""}
                    change={(v) => {
                      chooseManager(v);
                      chooseRuntime("");
                    }}
                    options={[
                      ["", t("选择已验证的管理器", "Choose a verified manager")],
                      ...compatible.map((m): [string, string] => [m.id, m.name]),
                    ]}
                  />
                </Field>
              }
              {mode === "template" ? (
                <Field title={t("模板或快照", "Template or snapshot")}>
                  <Pick
                    label="Template"
                    value={template}
                    change={setTemplate}
                    options={
                      asset
                        ? [[asset.id, asset.name + " · v" + asset.version]]
                        : [
                            ["", t("选择版本", "Select a revision")],
                            ...assets.map((a): [string, string] => [a.id, a.name + " · v" + a.version]),
                          ]
                    }
                  />
                </Field>
              ) : (
                <Field title={t("运行时", "Runtime")}>
                  <Pick
                    label="Runtime"
                    value={String(actualRuntime || "")}
                    change={chooseRuntime}
                    options={[
                      ["", t("选择运行时", "Select runtime")],
                      ...choices.map((r): [string, string] => [r, runtimeName(r)]),
                    ]}
                  />
                </Field>
              )}
              {mode === "image" && (
                <Input label={t("镜像引用", "Image reference")} value={image} set={setImage} />
              )}
              {mode === "attach" && actualRuntime === "ssh" && (
                <>
                  <Input label={t("主机地址", "SSH host")} value={host} set={setHost} />
                  <Input
                    label={t("身份凭据引用", "Credential reference")}
                    value={credential}
                    set={setCredential}
                  />
                  <Input label={t("主机信任引用", "Trust reference")} value={trust} set={setTrust} />
                </>
              )}
            </div>
          </ViewTabs>
          {!compatible.length && (
            <Empty>
              {t(
                "该项目尚无支持此来源的已验证管理器。",
                "No verified manager supports this source for this project.",
              )}
            </Empty>
          )}
          {mode !== "attach" && (
            <div className="sb-sizefields">
              {[
                [t("CPU (vCPU)", "CPU (vCPU)"), cpu, setCpu],
                [t("内存 (GiB)", "Memory (GiB)"), memory, setMemory],
                [t("磁盘 (GiB)", "Disk (GiB)"), disk, setDisk],
              ].map(([label, v, change]) => (
                <Input
                  key={String(label)}
                  type="number"
                  label={String(label)}
                  value={String(v)}
                  set={change as (v: string) => void}
                />
              ))}
            </div>
          )}
          <Input type="number" label={t("租期（分钟）", "Lease (minutes)")} value={ttl} set={setTtl} />
          <details>
            <summary>{t("其他环境规格", "Additional settings")}</summary>
            <ObjectField label="JSON" value={advanced} set={setAdvanced} />
          </details>
        </>
      )}
    </Form>
  );
}
export function PublishTemplate({
  data,
  api,
  refresh,
  scope,
  close,
}: Pick<Props, "data" | "api" | "refresh" | "scope"> & { close: () => void }) {
  const t = useWords(),
    [project, choose] = useState(scope),
    [name, setName] = useState(""),
    [runtime, setRuntime] = useState("docker");
  const [image, setImage] = useState(""),
    [ttl, setTtl] = useState(""),
    [network, setNetwork] = useState("inherit"),
    [hosts, setHosts] = useState("");
  const [sizes, setSize] = useState<Record<string, string>>({ cpu: "", memory_gib: "", disk_gib: "" }),
    [advanced, setAdvanced] = useState("");
  return (
    <Form
      title={t("新建环境模板", "Create environment template")}
      submitLabel={t("发布版本", "Publish revision")}
      close={close}
      disabled={!project || !name.trim()}
      save={async () => {
        const extra = advanced.trim() ? JSON.parse(advanced) : {};
        if (!extra || typeof extra !== "object" || Array.isArray(extra))
          throw Error(t("需要 JSON 对象", "Expected a JSON object"));
        const resources = Object.fromEntries(
          Object.entries(sizes)
            .filter(([, v]) => v)
            .map(([k, v]) => [k, Number(v)]),
        );
        const spec = {
          ...extra,
          mode: "create",
          runtime,
          ...(image.trim() ? { artifact: { kind: "image", ref: image.trim() } } : {}),
          ...(ttl ? { ttl_minutes: Number(ttl) } : {}),
          ...(Object.keys(resources).length ? { resources } : {}),
          network:
            network === "allowlist"
              ? {
                  mode: network,
                  hosts: hosts
                    .split(",")
                    .map((v) => v.trim())
                    .filter(Boolean),
                }
              : { mode: network },
        };
        await api.json(projectPath(project) + "/templates", "POST", { name, spec });
        refresh();
      }}
    >
      <Field title={t("归属项目", "Project")}>
        <Pick
          label="Project"
          value={project}
          change={choose}
          options={[
            ["", t("选择项目", "Select a project")],
            ...data.projects.map((v): [string, string] => [v.id, v.name]),
          ]}
        />
      </Field>
      <div className="sb-formgrid">
        <Input required label={t("模板名称", "Template name")} value={name} set={setName} />
        <Field title={t("执行方案", "Runtime")}>
          <Pick
            label="Runtime"
            value={runtime}
            change={setRuntime}
            options={Object.entries(runtimes).filter(([k]) => !["ssh", "local"].includes(k))}
          />
        </Field>
      </div>
      <Input label={t("镜像或来宾构件", "Image or guest artifact")} value={image} set={setImage} />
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
            value={sizes[k]}
            set={(v) => setSize({ ...sizes, [k]: v })}
          />
        ))}
      </div>
      <Input
        label={t("默认租期（分钟）", "Default lease (minutes)")}
        type="number"
        value={ttl}
        set={setTtl}
      />
      <Field title={t("出站网络策略", "Outbound network policy")}>
        <Pick
          label="Network policy"
          value={network}
          change={setNetwork}
          options={[
            ["inherit", t("继承目标环境", "Inherit target policy")],
            ["allowlist", t("仅允许清单域名", "Allowed hosts")],
            ["deny", t("拒绝出站", "Deny outbound")],
          ]}
        />
      </Field>
      {network === "allowlist" && (
        <Input label={t("允许的域名", "Allowed host names")} value={hosts} set={setHosts} />
      )}
      <details>
        <summary>{t("其他环境规格", "Additional settings")}</summary>
        <ObjectField label="JSON" value={advanced} set={setAdvanced} />
      </details>
    </Form>
  );
}
