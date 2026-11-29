import { useState } from "react";
import { Archive, Check, Link2, Server } from "lucide-react";
import { createInstance, latestTemplates, templateBackends, validSize } from "./control";
import { go, useDesk } from "./context";
import { Empty, ViewTabs, reason, sizeText, useChange } from "./controls";
import { declaredProfiles, projectManagers, verified } from "./infrastructure";
import { NetworkFields } from "./network-fields";
import {
  networkPolicyLabel,
  recordNetworkPolicy,
  resolveNetworkPolicy,
  validNetworkPolicy,
  type NetworkPolicy,
} from "./network-policy";
import { providerPolicy, providerGuidance } from "./provider-policy";
import {
  backendNames,
  defaultRequest,
  placementIssue,
  metrics,
  type Backend,
  type Blueprint,
  type ProjectRecord,
  type Snapshot,
} from "./model";
import { ProjectPicker } from "./project-scope";
import { parseMetadata } from "./sandbox-metadata";
import { WorkspaceSourceFields } from "./workspace-source-fields";
import type { WorkspaceSource } from "./workspace-source";
import { Action, Dialog, Field, Pick, useWords } from "./ui";

type Source = "image" | "template" | "attach";
const hostBackends: Backend[] = ["ssh", "local"];
const metricUnits = { cpu: "CPU (vCPU)", memory: "RAM (GiB)", disk: "Disk (GiB)" };

type CreateBoxProps = {
  initialProject: string;
  close: () => void;
  created: (id: string, owner: string) => void;
};

export function CreateBox({ initialProject, close, created }: CreateBoxProps) {
  const { store, route } = useDesk(),
    t = useWords();
  const [selected, selectProject] = useState(initialProject);
  const requestedTemplate = route.params.template;
  const requestedSnapshot = route.params.snapshot;
  const inScope = (item: { project: string }) => !initialProject || item.project === initialProject;
  const snapshot = requestedSnapshot
    ? store.snapshots.find((v) => v.id === requestedSnapshot && inScope(v))
    : undefined;
  const linkedTemplate =
    requestedTemplate || snapshot?.templateId
      ? store.templates.find(
          (v) =>
            v.id === (requestedTemplate || snapshot?.templateId) &&
            inScope(v) &&
            (!snapshot || v.project === snapshot.project),
        )
      : undefined;
  const missingLink = Boolean(
    (requestedSnapshot && !snapshot) ||
      ((requestedTemplate || snapshot?.templateId) && !linkedTemplate) ||
      (snapshot && requestedTemplate && snapshot.templateId !== requestedTemplate),
  );
  const pinnedOwner = snapshot?.project || linkedTemplate?.project;
  const target = store.projects.find((p) => p.id === (pinnedOwner || selected));
  return (
    <Dialog
      title={
        snapshot
          ? t("从快照恢复新实例", "Restore a new instance")
          : t("创建或连接沙箱", "Create or connect a sandbox")
      }
      close={close}
    >
      {missingLink ? (
        <Empty action={<Action onPress={close}>{t("返回实例列表", "Back to instances")}</Action>}>
          {t(
            "找不到与此项目和来源匹配的模板或快照。",
            "A matching template or snapshot is unavailable for this project and source.",
          )}
        </Empty>
      ) : (
        <>
          {pinnedOwner && target ? (
            <div className="cp-instance-summary">
              <span>
                {t("所属项目", "Project")}{" "}
                <strong data-testid="box-project-locked">{target.name}</strong>
              </span>
            </div>
          ) : (
            <Field title={t("所属项目", "Target project")}>
              <ProjectPicker
                purpose="target"
                value={target?.id ?? ""}
                change={selectProject}
                test="box-project"
              />
            </Field>
          )}
          {target ? (
            <InstanceForm
              key={target.id}
              profile={target}
              snapshot={snapshot}
              linkedTemplate={linkedTemplate}
              close={close}
              created={created}
            />
          ) : (
            <>
              <p className="sb-help">
                {t(
                  "选择项目以载入可用的管理器和执行配置。",
                  "Select a project to load its managers and execution settings.",
                )}
              </p>
              <div className="sb-footer-actions">
                <Action onPress={close}>{t("取消", "Cancel")}</Action>
                <button type="button" data-testid="box-create" className="sb-submit" disabled>
                  {route.params.mode === "attach"
                    ? t("连接环境", "Connect environment")
                    : t("创建实例", "Create instance")}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

function InstanceForm({
  profile,
  snapshot,
  linkedTemplate,
  close,
  created,
}: {
  profile: ProjectRecord;
  snapshot?: Snapshot;
  linkedTemplate?: Blueprint;
  close: () => void;
  created: CreateBoxProps["created"];
}) {
  const { store, route } = useDesk(),
    project = profile.id;
  const t = useWords(),
    apply = useChange();
  const defaults = profile.defaults;
  const granted = projectManagers(store, project);
  const templates = latestTemplates(store, project);
  const linkedId = linkedTemplate?.id ?? "";
  const picker =
    linkedTemplate && !templates.some((v) => v.id === linkedTemplate.id)
      ? [linkedTemplate, ...templates]
      : templates;
  const [source, setSource] = useState<Source>(
    linkedId ? "template" : route.params.mode === "attach" ? "attach" : "image",
  );
  const [tplId, setTemplate] = useState(linkedId || templates[0]?.id || "");
  const tpl = store.templates.find((v) => v.project === project && v.id === tplId);
  function initialBackend(types: Backend[]) {
    if (types.includes(defaults.backend)) return defaults.backend;
    return types.find((b) => granted.some((m) => declaredProfiles(m).includes(b))) ?? types[0];
  }
  const configuredManagerId = route.params.manager || defaults.managerId;
  const configuredManager = granted.find((m) => m.id === configuredManagerId);
  function launchDefaults(b: Backend) {
    const preset = configuredManager && declaredProfiles(configuredManager).includes(b) &&
      providerPolicy(configuredManager).preset;
    if (preset && b !== defaults.backend) return preset;
    return {
      image:
        b === defaults.backend ? defaults.image : (templates.find((v) => v.backend === b)?.image ?? ""),
      size: { ...defaults.size },
    };
  }
  const [directBackend, setDirectBackend] = useState<Backend>(() => initialBackend(templateBackends));
  const [hostBackend, setHostBackend] = useState<Backend>(() => initialBackend(hostBackends));
  const [image, setImage] = useState(() => launchDefaults(directBackend).image);
  const [customSize, setSize] = useState(() => launchDefaults(directBackend).size);
  const [name, setName] = useState(snapshot ? snapshot.name + "-restored" : "");
  const [creationKey] = useState(() => crypto.randomUUID());
  const [metadataText, setMetadataText] = useState("");
  const metadata = parseMetadata(metadataText);
  const [workspaceSource, setWorkspaceSource] = useState<WorkspaceSource>();
  const [network, setNetwork] = useState<NetworkPolicy>({ mode: "inherit" });
  const [ttl, setTtl] = useState(linkedTemplate?.ttl ?? defaults.ttl);
  const [host, setHost] = useState(defaults.sshHost);
  const [identity, setIdentity] = useState(defaults.sshCredentialRef);
  const [trust, setTrust] = useState(defaults.sshTrustRef);
  const [chosenManager, selectManager] = useState("");
  const attaching = !snapshot && source === "attach";
  const fromTemplate = !snapshot && source === "template";
  const backend =
    snapshot?.backend ??
    (fromTemplate ? (tpl?.backend ?? directBackend) : attaching ? hostBackend : directBackend);
  const managers = projectManagers(store, project, backend);
  const managerId = chosenManager || configuredManagerId;
  const manager = granted.find((m) => m.id === managerId);
  const managerOptions = manager && !managers.some((m) => m.id === manager.id)
    ? [manager, ...managers]
    : managers;
  const policy = manager && providerPolicy(manager);
  const golden =
    !snapshot && source === "image" && policy?.adapter === "opensandbox" && backend === "firecracker";
  const artifact =
    snapshot?.image ??
    (fromTemplate ? (tpl?.image ?? "") : golden ? (policy.templateId ?? "") : image.trim());
  const size =
    snapshot?.size ??
    (fromTemplate && tpl ? tpl.size : golden && policy.fixedShape ? policy.fixedShape : customSize);
  const connection =
    backend === "ssh"
      ? { host: host.trim(), credentialRef: identity.trim(), trustRef: trust.trim() }
      : undefined;

  const templateId = snapshot ? snapshot.templateId || undefined : fromTemplate ? tpl?.id : undefined;
  const sourceNetwork = recordNetworkPolicy(snapshot ?? (fromTemplate ? tpl : undefined));
  const check = {
    ...defaultRequest(project),
    workspaceSource,
    backend,
    managerId,
    target: "",
    needsDiff: false,
    size,
    image: attaching ? undefined : artifact,
    ttl,
    connection,
    network: resolveNetworkPolicy(sourceNetwork, network),
  };

  const connectionFilled =
    !connection || Boolean(connection.host && connection.credentialRef && connection.trustRef);
  const sourceComplete = (!fromTemplate || Boolean(tpl)) && (attaching || Boolean(artifact));
  const error = metadata.error ?? (!validNetworkPolicy(network) ? "invalidNetwork" : placementIssue(store, check, true));
  const ready = error === null;
  const valid =
    sourceComplete &&
    connectionFilled &&
    ready &&
    (attaching || validSize(size)) &&
    Number.isInteger(ttl) &&
    ttl >= 1 &&
    ttl <= 1440;
  const chooseSource = (s: Source) => {
    setSource(s);
    if (s === "attach") setNetwork({ mode: "inherit" });
    setTtl(s === "template" && tpl ? tpl.ttl : defaults.ttl);
  };
  const fieldTtl = (
    <Field
      title={
        attaching
          ? t("连接有效期（分钟）", "Connection lifetime (minutes)")
          : t("租期（分钟）", "Lease (minutes)")
      }
    >
      <input
        data-testid="box-ttl"
        type="number"
        min="1"
        max="1440"
        required
        value={ttl || ""}
        onChange={(e) => setTtl(Number(e.target.value))}
      />
    </Field>
  );
  const contents = (
    <form
      className={snapshot ? undefined : "cp-padded"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || !name.trim()) return;
        apply(
          (s) =>
            createInstance(s, {
              idempotencyKey: creationKey,
              metadata: metadata.value,
              project,
              name,
              managerId,
              backend,
              templateId,
              snapshotId: snapshot?.id,
              workspaceSource,
              network,
              image: attaching ? undefined : artifact,
              size,
              ttl,
              connection,
            }),
          (id) => created(id, project),
        );
      }}
    >
      <div className="sb-formgrid">
        <Field title={t("实例名称", "Instance name")}>
          <input
            required
            maxLength={64}
            data-testid="box-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={attaching ? "build-host-session" : "build-workspace"}
          />
        </Field>
        {fieldTtl}
      </div>
      {fromTemplate && !snapshot && !linkedTemplate && (
        <Field title={t("启动模板", "Launch template")}>
          <Pick
            test="box-template"
            label={t("启动模板", "Launch template")}
            value={tplId}
            change={(id) => {
              setTemplate(id);
              selectManager("");
              setTtl(picker.find((v) => v.id === id)?.ttl ?? defaults.ttl);
            }}
            options={
              picker.length
                ? picker.map((v) => [v.id, v.name + " · v" + v.revision])
                : [["", t("项目尚未发布模板", "No templates in this project")]]
            }
          />
        </Field>
      )}
      {(snapshot || (fromTemplate && tpl)) && (
        <div className="sb-note">
          <Archive size={17} />
          <span>
            {snapshot
              ? snapshot.name + " · manifest r" + snapshot.revision
              : tpl!.name + " · v" + tpl!.revision}
            <small className="cp-sub">
              {artifact} · {sizeText(size)}
            </small>
          </span>
        </div>
      )}
      <div className="sb-formgrid">
        <Field title={t("运行类型", "Runtime")}>
          {fromTemplate || snapshot ? (
            <input readOnly value={backendNames[backend]} />
          ) : (
            <Pick
              test="box-backend"
              label={t("运行类型", "Runtime")}
              value={backend}
              change={(id) => {
                const next = id as Backend;
                if (attaching) setHostBackend(next);
                else {
                  const preset = launchDefaults(next);
                  setDirectBackend(next);
                  setImage(preset.image);
                  setSize({ ...preset.size });
                }
              }}
              options={(attaching ? hostBackends : templateBackends).map((v) => [v, backendNames[v]])}
            />
          )}
        </Field>
        <Field title={t("项目获授权的管理器", "Authorized manager")}>
          <Pick
            test="box-manager"
            label={t("项目获授权的管理器", "Authorized manager")}
            value={manager?.id ?? ""}
            change={selectManager}
            options={[
              ...(!manager ? [["", t("请选择管理器", "Select a manager")] as [string, string]] : []),
              ...managerOptions.map((m): [string, string] => [
                m.id,
                m.name + (verified(m, backend) ? "" : t(" · 未就绪", " · unavailable")),
              ]),
            ]}
          />
        </Field>
      </div>
      {!snapshot && source === "image" && (
        <>
          <Field
            title={
              golden
                ? t("黄金模板 ID（templateId）", "Golden template ID (templateId)")
                : t("镜像或启动构件", "Image or boot artifact")
            }
          >
            <input
              required
              data-testid="box-image"
              readOnly={golden}
              value={golden ? artifact : image}
              onChange={(e) => setImage(e.target.value)}
              placeholder={
                backend === "windows"
                  ? "windows-dev:v1"
                  : backend === "firecracker"
                    ? "linux-rootfs:v1"
                    : "python:3.12-slim"
              }
            />
          </Field>
          <div className="sb-sizefields">
            {metrics.map((m) => (
              <Field
                key={m}
                title={
                  m === "cpu"
                    ? metricUnits.cpu
                    : m === "memory"
                      ? t("内存 (GiB)", metricUnits.memory)
                      : t("磁盘 (GiB)", metricUnits.disk)
                }
              >
                <input
                  required
                  data-testid={"box-" + m}
                  type="number"
                  min="0.01"
                  step="any"
                  readOnly={golden}
                  value={(golden ? size[m] : customSize[m]) || ""}
                  onChange={(e) => setSize({ ...customSize, [m]: Number(e.target.value) })}
                />
              </Field>
            ))}
          </div>
        </>
      )}
      {attaching &&
        (backend === "ssh" ? (
          <>
            <Field title={t("已有主机地址", "Existing host address")}>
              <input
                required
                data-testid="box-ssh-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="build-01.example.invalid"
              />
            </Field>
            <div className="sb-formgrid">
              <Field title={t("SSH 身份凭据引用", "SSH identity reference")}>
                <input
                  required
                  data-testid="box-ssh-identity"
                  autoComplete="off"
                  value={identity}
                  onChange={(e) => setIdentity(e.target.value)}
                  placeholder="vault/project/deploy"
                />
              </Field>
              <Field title={t("主机密钥清单引用", "Trusted host keys reference")}>
                <input
                  required
                  data-testid="box-ssh-trust"
                  autoComplete="off"
                  value={trust}
                  onChange={(e) => setTrust(e.target.value)}
                  placeholder="trust/project/known-hosts"
                />
              </Field>
            </div>
          </>
        ) : (
          <div className="sb-note">
            <Link2 size={16} />
            <span>
              {t(
                "本机 Shell 在所选工作站执行器上运行。",
                "Local Shell runs on the selected workstation runner.",
              )}
              {manager && <code className="cp-sub">{manager.config.endpoint}</code>}
            </span>
          </div>
        ))}
      {manager && (policy?.adapter === "opensandbox" || manager.kind === "windows") && (
        <div className="sb-note" data-testid="box-provider-policy">
          <Server size={16} />
          <span>{providerGuidance(manager, t)}</span>
          {policy?.preset && !golden && !snapshot && source === "image" && (
            <Action
              small
              test="box-provider-preset"
              onPress={() => {
                const v = policy.preset!;
                setImage(v.image);
                setSize({ ...v.size });
              }}
            >
              {t("使用管理器预设", "Use manager preset")}
            </Action>
          )}
        </div>
      )}
      {manager?.kind === "kubernetes" && (
        <p className="sb-help">
          {t("命名空间", "Namespace")} <code>{manager.config.scope}</code>
        </p>
      )}
      {(sourceNetwork.mode !== "inherit" || (defaults.network && defaults.network.mode !== "inherit")) && (
        <p className="sb-help">
          {t("继承的限制", "Inherited restrictions")} {networkPolicyLabel(resolveNetworkPolicy(defaults.network, sourceNetwork), t)}
        </p>
      )}
      <NetworkFields policy={network} onChange={setNetwork} disabled={attaching} test="box-network" />
      <Field title={t("沙箱 Metadata（JSON 字符串映射）", "Sandbox metadata (JSON string map)")}>
        <textarea data-testid="box-metadata" className="cp-textarea" rows={2} aria-invalid={Boolean(metadata.error)}
          value={metadataText} onChange={e => setMetadataText(e.target.value)} placeholder={'{"team":"search"}'} />
      </Field>
      {sourceComplete && connectionFilled && (
        <div className="sb-note" data-testid="box-admission" role="status">
          {ready ? <Check size={16} /> : <Server size={16} />}
          <span>
            {ready
              ? attaching
                ? t("管理器可接入该环境", "Manager ready to attach")
                : t("管理器可受理当前规格", "Manager can admit this request")
              : reason(error ?? "target", t)}
          </span>
        </div>
      )}
      <WorkspaceSourceFields
        backend={backend}
        value={workspaceSource}
        onChange={setWorkspaceSource}
        locked={snapshot?.workspaceSource}
        existing={Boolean(snapshot)}
      />
      <div className="sb-footer-actions">
        {!managers.length && (
          <Action onPress={() => go("projects", project, { project, action: "execution" })}>
            {t("项目执行配置", "Project execution settings")}
          </Action>
        )}
        <Action onPress={close}>{t("取消", "Cancel")}</Action>
        <button
          className="sb-submit"
          type="submit"
          data-testid="box-create"
          disabled={!valid || !name.trim()}
        >
          {snapshot
            ? t("恢复为新实例", "Restore as new")
            : attaching
              ? t("连接环境", "Connect environment")
              : t("创建实例", "Create instance")}
        </button>
      </div>
    </form>
  );
  if (snapshot || linkedTemplate) return contents;
  return (
    <ViewTabs
      test="box-source"
      label={t("实例来源", "Instance source")}
      value={source}
      change={(v) => chooseSource(v as Source)}
      options={[
        { id: "image", label: t("按需创建", "On-demand") },
        { id: "template", label: t("使用模板", "From template") },
        { id: "attach", label: t("连接已有环境", "Attach existing") },
      ]}
    >
      {contents}
    </ViewTabs>
  );
}
