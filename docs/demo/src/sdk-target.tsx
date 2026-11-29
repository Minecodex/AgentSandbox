import { Box, MapPin, Settings2 } from "lucide-react";
import {
  backends,
  backendNames,
  metrics,
  type Backend,
  type Instance,
  type ProjectRecord,
  type Request,
  type Store,
} from "./model";
import {
  isAttached,
  projectManagers,
  projectResources,
  validSshTarget,
  verified,
} from "./infrastructure";
import type { Route } from "./context";
import { go } from "./context";
import { Action, Field, metricName, Pick, useWords, type T } from "./ui";
import { Empty, sizeText } from "./controls";
import { providerGuidance, providerLaunchIssue, providerPolicy } from "./provider-policy";
import { openSandboxCreateFields } from "./sdk-examples";

export type OpenMode = "create" | "attach" | "connect";
export type Source = "defaults" | "override";
type Spec = Pick<
  Request,
  "backend" | "managerId" | "size" | "ttl" | "image" | "connection" | "target" | "instance" | "needsDiff"
>;
export const modeFor = (backend: Backend): OpenMode => (isAttached(backend) ? "attach" : "create");
const connectionFrom = (p: ProjectRecord) => ({
  host: p.defaults.sshHost,
  credentialRef: p.defaults.sshCredentialRef,
  trustRef: p.defaults.sshTrustRef,
});

export function projectSpec(p: ProjectRecord): Spec {
  const d = p.defaults;
  return {
    backend: d.backend,
    managerId: d.managerId,
    size: { ...d.size },
    ttl: d.ttl,
    image: isAttached(d.backend) ? undefined : d.image,
    connection: d.backend === "ssh" ? connectionFrom(p) : undefined,
    target: "",
    instance: undefined,
    needsDiff: false,
  };
}
export function inlineSpec(store: Store, p: ProjectRecord, backend: Backend, preferred?: string): Spec {
  const options = projectManagers(store, p.id, backend);
  const managerId = preferred ?? p.defaults.managerId;
  const manager = options.find((m) => m.id === managerId);
  const image =
    backend === p.defaults.backend
      ? p.defaults.image
      : backend === "windows"
        ? "windows-server-2022"
        : backend === "firecracker"
          ? "linux-python"
          : "python:3.12-slim";
  const preset = manager ? providerPolicy(manager).preset : undefined;
  return {
    ...projectSpec(p),
    backend,
    managerId,
    image: isAttached(backend) ? undefined : (preset?.image ?? image),
    size: { ...(preset?.size ?? p.defaults.size) },
    needsDiff: false,
    connection: backend === "ssh" ? connectionFrom(p) : undefined,
  };
}
export function instanceSpec(store: Store, p: ProjectRecord, id: string): Spec {
  const i = store.instances.find((x) => x.project === p.id && x.id === id);
  if (!i) return { ...projectSpec(p), instance: id, managerId: "", needsDiff: false };
  return {
    backend: i.backend,
    managerId: i.managerId,
    size: { ...i.size },
    target: i.resourceId,
    instance: i.id,
    image: undefined,
    ttl: undefined,
    connection: undefined,
    needsDiff: false,
  };
}
export function initialTarget(
  store: Store,
  p: ProjectRecord,
  route: Route,
): { mode: OpenMode; source: Source; spec: Spec } {
  if (route.params.instance)
    return { mode: "connect", source: "override", spec: instanceSpec(store, p, route.params.instance) };
  const connect = route.params.mode === "connect";
  const shell = route.params.workflow === "persistent-shell" || route.params.task === "shell";
  if (connect && !shell) {
    return {
      mode: "connect",
      source: "override",
      spec: instanceSpec(
        store,
        p,
        store.instances.find((i) => i.project === p.id && i.phase !== "terminated")?.id ?? "",
      ),
    };
  }
  const target = route.params.target || route.resource || route.id;
  const fromResource = target
    ? projectResources(store, p.id).find((r) => r.id === target)
    : undefined;
  const managerId = route.params.manager || fromResource?.managerId || p.defaults.managerId;
  const requested = backends.find((b) => b === route.params.runtime);
  if (requested || route.params.manager || target) {
    const m = projectManagers(store, p.id).find((x) => x.id === managerId);
    const backend = requested ?? fromResource?.backend ?? m?.kind ?? p.defaults.backend;
    return {
      mode: connect ? "connect" : modeFor(backend),
      source: "override",
      spec: { ...inlineSpec(store, p, backend, managerId), managerId, target },
    };
  }
  if (connect) return { mode: "connect", source: "defaults", spec: projectSpec(p) };
  if (route.params.mode === "attach" || route.params.mode === "create")
    return newEnvironment(store, p, route.params.mode);
  return { mode: modeFor(p.defaults.backend), source: "defaults", spec: projectSpec(p) };
}
function newEnvironment(
  store: Store,
  p: ProjectRecord,
  mode: "attach" | "create",
): { mode: OpenMode; source: Source; spec: Spec } {
  if (mode === modeFor(p.defaults.backend)) return { mode, source: "defaults", spec: projectSpec(p) };
  const ordered: Backend[] =
    mode === "attach" ? ["ssh", "local"] : backends.filter((b) => !isAttached(b));
  const backend = ordered[0];
  return { mode, source: "override", spec: inlineSpec(store, p, backend) };
}
export function modeName(mode: OpenMode, t: T) {
  if (mode === "connect") return t("复用已有实例", "Connect to existing instance");
  if (mode === "attach") return t("接入已有目标", "Attach to existing target");
  return t("动态创建沙箱", "Create a sandbox");
}

interface Props {
  store: Store;
  project: ProjectRecord;
  instances: Instance[];
  q: Request;
  mode: OpenMode;
  source: Source;
  change: (p: Partial<Request>) => void;
  assign: (spec: Spec, mode: OpenMode, source: Source) => void;
  setMode: (mode: OpenMode) => void;
  setSource: (s: Source) => void;
  compact?: boolean;
  settings: () => void;
}
export function TargetFields({
  store,
  project,
  instances,
  q,
  mode,
  source,
  change,
  assign,
  setMode,
  setSource,
  compact = false,
  settings,
}: Props) {
  const t = useWords(),
    options = projectManagers(store, project.id, q.backend);
  const m = options.find((item) => item.id === q.managerId),
    instance = instances.find((i) => i.id === q.instance);
  const boundNode = q.target && projectResources(store, project.id).find((r) => r.id === q.target);
  const policy = m ? providerPolicy(m) : undefined;
  const golden = Boolean(policy?.fixedShape && policy.templateId);
  const lifecycleFields =
    policy?.adapter === "opensandbox" && mode === "create" ? openSandboxCreateFields(q) : undefined;
  const defaultMode = modeFor(project.defaults.backend),
    fitsDefault = defaultMode === mode;
  const modeBackends = backends.filter((b) => modeFor(b) === mode);
  const edit = (patch: Partial<Request>) => {
    setSource("override");
    change(patch);
  };
  function pickMode(value: OpenMode) {
    if (q.task === "shell" && !q.instance && (value === "connect" || value === modeFor(q.backend))) {
      setMode(value);
      return;
    }
    if (value === "connect") {
      assign(instanceSpec(store, project, instances[0]?.id ?? ""), value, "override");
      return;
    }
    const next = newEnvironment(store, project, value);
    assign(next.spec, next.mode, next.source);
  }
  const managerOptions: Array<[string, string]> = options.map((item) => [
    item.id,
    item.name + (!verified(item, q.backend) ? t(" · 待验证或不可用", " · unavailable") : ""),
  ]);
  if (!m)
    managerOptions.unshift([
      q.managerId ?? "",
      q.managerId
        ? [
            projectManagers(store, project.id).find((item) => item.id === q.managerId)?.name,
            t("指定管理器不可用于此项目或运行类型", "Selected manager unavailable for project or runtime"),
          ].filter(Boolean).join(" · ")
        : t("选择项目已授权的管理器", "Select a granted manager"),
    ]);
  const runtimeOptions: Array<[string, string]> = modeBackends.map((b) => [b, backendNames[b]]);
  return (
    <>
      <Field title={t("环境来源", "Environment source")}>
        <Pick
          test="sdk-mode"
          label={t("环境来源", "Environment source")}
          value={mode}
          change={(v) => pickMode(v as OpenMode)}
          options={(["create", "attach", "connect"] as const).map((id) => [id, modeName(id, t)])}
        />
      </Field>
      {mode === "connect" ? (
        <>
          <Field title={t("已有沙箱实例", "Existing sandbox instance")}>
            <Pick
              test="sdk-instance"
              value={q.instance ?? ""}
              label={t("已有沙箱实例", "Existing sandbox instance")}
              change={(id) => assign(instanceSpec(store, project, id), "connect", "override")}
              options={[
                ...(!instance
                  ? [
                      [
                        q.instance ?? "",
                        t("选择当前项目的实例", "Select an instance in this project"),
                      ] as [string, string],
                    ]
                  : []),
                ...instances.map(
                  (i) => [i.id, i.name + " · " + backendNames[i.backend]] as [string, string],
                ),
              ]}
            />
          </Field>
          {instance ? (
            <div className="sb-project-binding">
              <Box size={16} />
              <span>{instance.managerName}</span>
              <code>{instance.externalId}</code>
            </div>
          ) : (
            <Empty
              action={
                <Action small onPress={() => go("instances", "", { project: project.id })}>
                  {t("查看项目实例", "View project instances")}
                </Action>
              }
            >
              {t(
                "请选择已有沙箱实例，或切换环境来源。",
                "Select an existing sandbox instance or change the environment source.",
              )}
            </Empty>
          )}
          {instance && (
            <p className="sb-help">
              {isAttached(instance.backend)
                ? t(
                    "复用此接入记录，目标机器仍归用户管理。",
                    "Reuses this attachment to a user-managed target.",
                  )
                : t("复用实例的工作区和现有配置。", "Reuses the instance workspace and settings.")}{" "}
              {isAttached(instance.backend) ? "" : sizeText(instance.size)}
            </p>
          )}
        </>
      ) : (
        <>
          <Field title={t("配置来源", "Configuration source")}>
            <Pick
              test="sdk-spec-mode"
              label={t("配置来源", "Configuration source")}
              value={source}
              change={(v) => {
                if (v === "defaults") assign(projectSpec(project), mode, "defaults");
                else setSource("override");
              }}
              options={[
                ...(fitsDefault
                  ? [["defaults", t("项目默认配置", "Project defaults")] as [string, string]]
                  : []),
                ["override", t("本次调用指定", "Inline options")],
              ]}
            />
          </Field>
          {compact &&
          source === "defaults" &&
          !(q.backend === "ssh" && !validSshTarget(q.connection)) &&
          !(m && providerLaunchIssue(m, q)) ? (
            <div className="sb-project-binding">
              <Box size={16} />
              <span>{backendNames[q.backend]}</span>
              <code>
                {m?.name ??
                  (project.managerIds.length
                    ? t("无匹配管理器", "No matching manager")
                    : t("待项目授权", "Awaiting project grant"))}
              </code>
              {q.backend === "ssh" && q.connection && <small>{q.connection.host}</small>}
              {q.backend === "local" && m && <small>{m.config.endpoint}</small>}
            </div>
          ) : (
            <>
              <div className="sb-formgrid">
                <Field title={t("执行类型", "Runtime")}>
                  <Pick
                    test="sdk-backend"
                    label={t("执行类型", "Runtime")}
                    value={q.backend}
                    options={runtimeOptions}
                    change={(v) => {
                      const next = inlineSpec(store, project, v as Backend, q.managerId);
                      const selected = projectManagers(store, project.id, v as Backend).find(
                        (item) => item.id === next.managerId,
                      );
                      const preset = selected ? providerPolicy(selected).preset : undefined;
                      assign(
                        { ...next, size: { ...(preset?.size ?? q.size) }, ttl: q.ttl },
                        mode,
                        "override",
                      );
                    }}
                  />
                </Field>
                <Field title={t("项目授权的管理器", "Granted manager")}>
                  <Pick
                    test="sdk-manager"
                    label={t("项目授权的管理器", "Granted manager")}
                    value={q.managerId ?? ""}
                    options={managerOptions}
                    change={(managerId) => {
                      const next = options.find((item) => item.id === managerId);
                      const preset = next ? providerPolicy(next).preset : undefined;
                      edit(
                        preset
                          ? { managerId, target: "", image: preset.image, size: { ...preset.size } }
                          : { managerId, target: "" },
                      );
                    }}
                  />
                </Field>
              </div>
              {boundNode && <p className="sb-help" data-testid="sdk-bound-node">
                {t("指定节点", "Selected node")} · {boundNode.name}
              </p>}
              {mode === "create" && (
                <>
                  {m && policy?.adapter === "opensandbox" && (
                    <div className="sb-note" data-testid="sdk-provider-guidance">
                      <Settings2 size={16} />
                      <div>
                        <strong>{t("上游创建约束", "Provider launch requirements")}</strong>
                        <p>{providerGuidance(m, t)}</p>
                        {policy.preset && (
                          <Action
                            small
                            test="sdk-provider-preset"
                            onPress={() =>
                              edit({ image: policy.preset!.image, size: { ...policy.preset!.size } })
                            }
                          >
                            {t("使用管理器预设", "Use manager preset")}
                          </Action>
                        )}
                      </div>
                    </div>
                  )}
                  <Field
                    title={
                      policy?.templateId
                        ? t("Fast Sandbox 模板 ID", "Fast Sandbox template ID")
                        : q.backend === "windows" || q.backend === "firecracker"
                          ? t("虚拟机镜像 / 启动模板", "VM image or boot template")
                          : t("容器镜像", "Container image")
                    }
                  >
                    <input
                      data-testid="sdk-image"
                      readOnly={golden}
                      value={q.image ?? ""}
                      maxLength={256}
                      onChange={(e) => edit({ image: e.target.value })}
                    />
                  </Field>
                  <div className="sb-sizefields">
                    {metrics.map((metric) => (
                      <Field
                        key={metric}
                        title={metricName(metric, t) + (metric === "cpu" ? " (vCPU)" : " (GiB)")}
                      >
                        <input
                          data-testid={"request-" + metric}
                          readOnly={golden}
                          type="number"
                          min={1}
                          max={65536}
                          value={q.size[metric] || ""}
                          onChange={(e) =>
                            edit({ size: { ...q.size, [metric]: Number(e.target.value) } })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                  {lifecycleFields && (
                    <details className="exec-ssh" data-testid="sdk-provider-fields">
                      <summary>
                        {t("OpenSandbox 创建字段（摘录）", "OpenSandbox create fields (excerpt)")}
                      </summary>
                      <pre className="cp-codeblock">{JSON.stringify(lifecycleFields, null, 2)}</pre>
                    </details>
                  )}
                </>
              )}
              {mode === "attach" && q.backend === "local" && (
                <div className="sb-note">
                  <MapPin size={16} />
                  <div>
                    <b>{t("工作站上的执行器", "Workstation runner")}</b>
                    <p>
                      {m?.config.endpoint || t("等待选择管理器", "Select a manager")} ·{" "}
                      {m?.config.scope || t("工作目录待验证", "Workspace pending verification")}
                    </p>
                  </div>
                </div>
              )}
              {mode === "attach" && q.backend === "ssh" && (
                <>
                  <Field title={t("目标主机 / IP", "Target host / IP")}>
                    <input
                      data-testid="sdk-ssh-host"
                      maxLength={240}
                      placeholder="build.example.invalid:22"
                      value={q.connection?.host ?? ""}
                      onChange={(e) =>
                        edit({
                          connection: {
                            ...(q.connection ?? connectionFrom(project)),
                            host: e.target.value,
                          },
                        })
                      }
                    />
                  </Field>
                  <div className="sb-formgrid">
                    <Field title={t("SSH 凭据引用", "SSH credential reference")}>
                      <input
                        data-testid="sdk-ssh-credential"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={150}
                        placeholder="vault/ssh-build"
                        value={q.connection?.credentialRef ?? ""}
                        onChange={(e) =>
                          edit({
                            connection: {
                              ...(q.connection ?? connectionFrom(project)),
                              credentialRef: e.target.value,
                            },
                          })
                        }
                      />
                    </Field>
                    <Field title={t("主机信任引用", "Host trust reference")}>
                      <input
                        data-testid="sdk-ssh-trust"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={150}
                        placeholder="trust/build-host"
                        value={q.connection?.trustRef ?? ""}
                        onChange={(e) =>
                          edit({
                            connection: {
                              ...(q.connection ?? connectionFrom(project)),
                              trustRef: e.target.value,
                            },
                          })
                        }
                      />
                    </Field>
                  </div>
                </>
              )}
              <Field
                title={
                  mode === "create"
                    ? t("沙箱租期（分钟）", "Sandbox TTL (minutes)")
                    : t("接入会话租期（分钟）", "Attachment TTL (minutes)")
                }
              >
                <input
                  data-testid="sdk-ttl"
                  type="number"
                  min={1}
                  max={1440}
                  step={1}
                  value={q.ttl || ""}
                  onChange={(e) => edit({ ttl: Number(e.target.value) })}
                />
              </Field>
            </>
          )}
          {project.managerIds.length > 0 && (
            <div className="sb-actions">
              <Action small onPress={settings}>
                <Settings2 size={14} />
                {t("项目执行配置", "Project execution settings")}
              </Action>
            </div>
          )}
        </>
      )}
    </>
  );
}
