import { useState } from "react";
import { Cable, SlidersHorizontal } from "lucide-react";
import { useDesk } from "./context";
import { Action, Dialog, Field, Pick, useWords } from "./ui";
import { Flag, useChange } from "./controls";
import { backendNames, type Backend, type ProjectRecord } from "./model";
import { providerPolicy, providerGuidance } from "./provider-policy";
import { evidenceKinds, type EvidenceRequirement } from "./audit-policy";
import { NetworkFields } from "./network-fields";
import { declaredProfiles, isAttached, saveExecutionConfig, verified } from "./infrastructure";

export function ProjectExecution({ p, close }: { p: ProjectRecord; close: () => void }) {
  const { store } = useDesk(),
    t = useWords(),
    apply = useChange();
  const [ids, setIds] = useState(p.managerIds),
    [draft, setDraft] = useState({ ...p.defaults, size: { ...p.defaults.size } });
  const [filter, setFilter] = useState("");
  const [required, setRequired] = useState<EvidenceRequirement[]>(p.requiredEvidence ?? []);
  const manager = store.managers.find((m) => m.id === draft.managerId);
  const profiles = manager ? declaredProfiles(manager) : [];
  const preset = manager ? providerPolicy(manager).preset : undefined;
  const changeDefault = (id: string) => {
    const next = store.managers.find((m) => m.id === id);
    setDraft((old) => ({
      ...old,
      managerId: id,
      backend:
        next && !declaredProfiles(next).includes(old.backend)
          ? (declaredProfiles(next)[0] ?? next.kind)
          : old.backend,
    }));
  };
  const toggle = (id: string, checked: boolean) => {
    const next = checked ? [...ids, id] : ids.filter((v) => v !== id);
    setIds(next);
    if (!next.includes(draft.managerId)) changeDefault(next[0] ?? "");
  };
  return (
    <Dialog title={t("执行配置", "Execution settings") + " · " + p.name} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply((s) => saveExecutionConfig(s, p.id, ids, draft, required), close);
        }}
      >
        <div className="exec-section-title">
          <Cable size={17} />
          <h3>{t("授权管理器", "Authorized managers")}</h3>
          <span>
            {ids.length} {t("已选", "selected")}
          </span>
        </div>
        <Pick
          label={t("按分组筛选管理器", "Filter managers by group")}
          value={filter}
          change={setFilter}
          options={[
            ["", t("全部分组", "All groups")],
            ...store.clusters.map((c) => [c.id, c.name] as [string, string]),
          ]}
        />
        <div className="exec-manager-choices">
          {store.managers
            .filter((m) => !filter || m.clusterId === filter)
            .map((m) => (
              <label key={m.id} className="fabric-choice">
                <input
                  type="checkbox"
                  data-testid={"allow-" + m.id}
                  checked={ids.includes(m.id)}
                  onChange={(e) => toggle(m.id, e.target.checked)}
                />
                <span>
                  <strong>{m.name}</strong>
                  <small>
                    {store.clusters.find((c) => c.id === m.clusterId)?.name} ·{" "}
                    {m.kind === "kubernetes" ? m.config.scope : m.config.mode}
                  </small>
                </span>
                <Flag tone={verified(m) ? "good" : "warn"}>
                  {verified(m) ? t("已验证", "Verified") : t("不可调度", "Unavailable")}
                </Flag>
              </label>
            ))}
        </div>
        <div className="exec-section-title">
          <SlidersHorizontal size={17} />
          <h3>{t("SDK 默认配置", "SDK defaults")}</h3>
        </div>
        {!ids.length ? (
          <p className="sb-help">
            {t(
              "选择管理器后可设置默认执行方式。也可以保存空授权，暂停该项目的新执行。",
              "Select a manager to set execution defaults. Saving without a grant prevents new executions for this project.",
            )}
          </p>
        ) : (
          <>
            {manager && preset && (
              <div className="sb-note">
                <span>{providerGuidance(manager, t)}</span>
                <Action
                  small
                  test="default-provider-preset"
                  onPress={() => setDraft({ ...draft, image: preset.image, size: { ...preset.size } })}
                >
                  {t("采用管理器预设", "Apply provider preset")}
                </Action>
              </div>
            )}
            <div className="sb-formgrid">
              <Field title={t("默认管理器", "Default manager")}>
                <Pick
                  test="default-manager"
                  label={t("默认管理器", "Default manager")}
                  value={draft.managerId}
                  change={changeDefault}
                  options={store.managers.filter((m) => ids.includes(m.id)).map((m) => [m.id, m.name])}
                />
              </Field>
              <Field title={t("默认运行类型", "Default runtime")}>
                <Pick
                  test="default-runtime"
                  label={t("默认运行类型", "Default runtime")}
                  value={draft.backend}
                  change={(v) => setDraft({ ...draft, backend: v as Backend })}
                  options={profiles.map((b) => [b, backendNames[b]])}
                />
              </Field>
              {!isAttached(draft.backend) && (
                <Field title={t("镜像或启动构件", "Image or boot artifact")}>
                  <input
                    required
                    data-testid="default-image"
                    value={draft.image}
                    onChange={(e) => setDraft({ ...draft, image: e.target.value })}
                  />
                </Field>
              )}
              <Field title={t("默认租期（分钟）", "Default lease (minutes)")}>
                <input
                  type="number"
                  min="1"
                  max="1440"
                  required
                  value={draft.ttl || ""}
                  data-testid="default-ttl"
                  onChange={(e) => setDraft({ ...draft, ttl: Number(e.target.value) })}
                />
              </Field>
            </div>
            {!isAttached(draft.backend) && (
              <div className="sb-sizefields">
                {(["cpu", "memory", "disk"] as const).map((k, i) => (
                  <Field
                    key={k}
                    title={
                      ["CPU (vCPU)", t("内存 (GiB)", "Memory (GiB)"), t("磁盘 (GiB)", "Disk (GiB)")][i]
                    }
                  >
                    <input
                      type="number"
                      min="0.1"
                      step="any"
                      required
                      value={draft.size[k] || ""}
                      data-testid={"default-" + k}
                      onChange={(e) =>
                        setDraft({ ...draft, size: { ...draft.size, [k]: Number(e.target.value) } })
                      }
                    />
                  </Field>
                ))}
              </div>
            )}
            {ids.some((id) => store.managers.some((m) => m.id === id && m.kind === "ssh")) && (
              <details className="exec-ssh" open={draft.backend === "ssh" || undefined}>
                <summary>{t("SSH 默认目标（选填）", "Default SSH target (optional)")}</summary>
                <div className="sb-formgrid">
                  {(["sshHost", "sshCredentialRef", "sshTrustRef"] as const).map((k, i) => (
                    <Field
                      key={k}
                      title={
                        [
                          t("主机或主机:端口", "Host or host:port"),
                          t("身份凭据引用", "Identity reference"),
                          t("主机信任引用", "Host trust reference"),
                        ][i]
                      }
                    >
                      <input
                        data-testid={"default-" + k}
                        value={draft[k]}
                        placeholder={
                          ["build.example.invalid", "vault/project/ssh", "trust/project/hosts"][i]
                        }
                        onChange={(e) => setDraft({ ...draft, [k]: e.target.value.trim() })}
                      />
                    </Field>
                  ))}
                </div>
              </details>
            )}
          </>
        )}
        <NetworkFields
          policy={draft.network ?? { mode: "inherit" }}
          onChange={(network) => setDraft({ ...draft, network })}
          test="project-network"
        />
        <fieldset className="exec-audit-policy">
          <legend>{t("项目必需证据", "Required project evidence")}</legend>
          <p className="sb-help">
            {t(
              "普通项目会采集可用证据，并标出未采集的部分。勾选的来源不可用时，作业在执行前被拒绝。",
              "Ordinary projects collect available evidence and show missing coverage. A selected source must be available before dispatch.",
            )}
          </p>
          {evidenceKinds.map((k) => (
            <label key={k} className="sb-check">
              <input
                type="checkbox"
                data-testid={"project-require-" + k}
                checked={required.includes(k)}
                onChange={(e) =>
                  setRequired(e.target.checked ? [...required, k] : required.filter((v) => v !== k))
                }
              />
              {k === "workspace_diff"
                ? t("工作区文件差异", "Workspace file changes")
                : t("网络出口目的地", "Network destinations")}
            </label>
          ))}
        </fieldset>
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button className="sb-submit" data-testid="save-execution">
            {t("保存执行配置", "Save execution settings")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
