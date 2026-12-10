import { Box, CodeXml, Cpu, Crosshair, Fingerprint, SlidersHorizontal } from "lucide-react";
import { Definition, Flag, ViewTabs } from "../controls";
import { go } from "../context";
import { CodePanel, SdkReceipts } from "./sdk-panels";
import { runtimeName } from "./presentation";
import {HarnessExamples} from "./harness-examples";
import { CommandRecovery } from "./command-recovery";
import { requestKey } from "./api";
import { useEffect, useRef, useState } from "react";
import { Action, Field, Panel, Pick, Title, useWords } from "../ui";
import { Card, Input, ObjectField, type Props } from "./shared";
import { LiveApi, type Env, type Operation } from "./api";
import { TraceDialog } from "./observations";
import { type Language } from "../model";
import { parseServerURL } from "../sdk-connection";
import {
  checkDraft,
  codeFor,
  createShell,
  executeDraft,
  initialDraft,
  prepareDraft,
  readyWorkspace,
  type Draft,
} from "./sdk-draft";

export function Integration(props: Props) {
  const { data, api, notify } = props,
    t = useWords();
  const projectId = props.scope || data.projects[0]?.id || "";
  const tab = props.route.params.tab || "dispatch";
  const [custom, customize] = useState(false),
    [sourceMode, sourceChoice] = useState(""),
    [examples, setExamples] = useState({ lifecycle: false, metadata: false, async: false });
  const [form, setForm] = useState<Draft>({ ...initialDraft });
  const [choice, setChoice] = useState(props.route.params.instance || "new"),
    [created, setCreated] = useState<Env | null>(null);
  const [language, setLanguage] = useState<Language>("Python"),
    [token, setToken] = useState("");
  const [server, setServer] = useState(
    () => localStorage.getItem("asb-sdk-base") || window.location.origin + "/api/v1",
  );
  const [backgroundId, setBackgroundId] = useState(""),
    [recoveryBox, setRecoveryBox] = useState("");
  const [busy, setBusy] = useState(false),
    [stage, setStage] = useState("");
  const [record, show] = useState<{ op: Operation; api: LiveApi } | null>(null);
  useEffect(() => {
    setToken("");
    setRecoveryBox("");
    setChoice(props.route.params.instance || "new");
    setCreated(null);
    setBackgroundId("");
    customize(false);
    sourceChoice("");
    setForm((old) => ({ ...initialDraft, session: old.session, title: old.title }));
  }, [projectId, props.route.params.instance]);
  const [checkResult, setCheckResult] = useState<{ text: string; ok: boolean } | null>(null);
  const checkAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    setCheckResult(null);
    return () => checkAbort.current?.abort();
  }, [form, choice, projectId, token, server]);
  const creation = useRef({ signature: "", key: "" });
  const project = data.projects.find((p) => p.id === projectId);
  const permitted = data.managers.filter((m) => project?.config.manager_ids?.includes(m.id));
  const manager = permitted.find((m) => m.id === (form.manager || project?.config.default_manager_id));
  const boxes = data.envs.filter((e) => e.project_id === projectId);
  if (created) {
    const index = boxes.findIndex((e) => e.sandbox_id === created.sandbox_id);
    if (index < 0) boxes.push(created);
    else if (boxes[index].state === "provisioning" && created.state === "running") boxes[index] = created;
  }
  const selected = boxes.find((e) => e.sandbox_id === choice);
  const sources = [
    ...new Map(
      boxes.filter((b) => !!b.workspace_source?.source_id).map((b) => [b.workspace_source!.source_id!, b]),
    ).values(),
  ];
  const sdkUrl = parseServerURL(server) || "";
  const runtime = selected?.runtime || form.runtime || project?.config.default_runtime || "docker";
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setForm((old) => ({ ...old, [key]: value }));
  let code = "",
    error = "";
  try {
    if (project && sdkUrl) code = codeFor(form, project, language, sdkUrl, choice, selected, examples);
  } catch (e) {
    error = String(e);
  }
  const input = (key: Exclude<keyof Draft, "background">, zh: string, en: string, type = "text") => (
    <Input label={t(zh, en)} type={type} value={String(form[key])} set={(v) => update(key, v)} />
  );
  const object = (key: Exclude<keyof Draft, "background">, zh: string, en: string) => (
    <ObjectField label={t(zh, en)} value={String(form[key])} set={(v) => update(key, v)} />
  );
  const projectField = (
    <Field title={t("执行项目", "Execution project")}>
      <Pick
        label="Project"
        value={projectId}
        change={(project) => props.filter({ project, instance: "" })}
        options={data.projects.map((p) => [p.id, p.name])}
      />
    </Field>
  );
  const keyField = (
    <Input
      type="password"
      label={t("用于此次执行的项目密钥", "Project key for this execution")}
      value={token}
      set={setToken}
    />
  );
  const workspaceField = (
    <Field title={t("环境来源", "Environment source")}>
      <Pick
        label="Workspace"
        value={choice === "job" ? "job" : choice}
        change={(v) => {
          setChoice(v);
          setBackgroundId("");
          setForm((old) => ({ ...old, method: "exec", shellId: "" }));
        }}
        options={
          choice === "job"
            ? [["job", t("动态创建沙箱", "Create on demand")]]
            : [
                ["new", t("动态创建沙箱", "Create on demand")],
                ...boxes
                  .filter((e) => ["running", "provisioning"].includes(e.state))
                  .map((e): [string, string] => [e.sandbox_id, e.name]),
              ]
        }
      />
    </Field>
  );
  const setTab = (tab: string) => props.filter({ tab });
  const managerForCall = selected ? data.managers.find((m) => m.id === selected.manager_id) : manager;
  const candidateReady = !!(
    managerForCall?.online &&
    managerForCall.enabled &&
    managerForCall.report.runtimes?.includes(runtime)
  );
  const goKeys = () => go("projects", projectId, { project: projectId, tab: "keys" });
  return (
    <>
      <Title
        heading={t("SDK 接入", "SDK integration")}
        detail={t(
          "使用项目授权的管理器创建沙箱、接入已有机器，或在已有沙箱实例上执行。",
          "Create a sandbox through a granted manager, attach to a host, or run on a sandbox instance.",
        )}
      >
        {["dispatch", "connection"].includes(tab) && (
          <Action small disabled={!projectId} onPress={goKeys}>
            <Fingerprint size={14} />
            {t("管理凭据", "Manage credentials")}
          </Action>
        )}
      </Title>
      <ViewTabs
        test="sdk-tab"
        className="sdk-tabs"
        label={t("SDK 工作区", "SDK workspace")}
        value={tab}
        change={setTab}
        options={[
          { id: "dispatch", label: t("Agent 调用", "Agent call") },
          { id: "connection", label: t("连接与凭据", "Connection & keys") },
          { id: "recovery", label: t("命令查回", "Command recovery") },
          { id: "receipts", label: t("平台回执", "Platform receipts") },
          {id:"harness",label:t("运行时工具","Runtime tools")},
        ]}
      >
        {tab==="harness"?<HarnessExamples/>:tab === "connection" ? (
          <div className="cp-two">
            <Card heading={t("项目连接配置", "Project connection")}>
              <div className="live-form">
                {projectField}
                <Input
                  label={t("SDK 私有 Server 地址", "Private SDK Server URL")}
                  value={server}
                  set={(v) => {
                    setServer(v);
                    if (parseServerURL(v)) localStorage.setItem("asb-sdk-base", v);
                  }}
                />
                {!sdkUrl && (
                  <p role="alert" className="sb-error">
                    {t("请输入有效的 API 根地址", "Enter a valid API base URL")}
                  </p>
                )}
                {keyField}
                <Action small disabled={!projectId} onPress={goKeys}>
                  {t("管理项目凭据", "Manage project keys")}
                </Action>
              </div>
            </Card>
            <Card heading={t("应用连接参数", "Application configuration")}>
              <pre className="cp-codeblock">
                {[
                  "SANDBOX_BASE_URL=" + sdkUrl,
                  "SANDBOX_PROJECT_ID=" + projectId,
                  "SANDBOX_TOKEN=<project-key>",
                ].join("\n")}
              </pre>
              <Action onPress={() => setTab("dispatch")}>
                {t("打开调度配置", "Open scheduling request")}
              </Action>
            </Card>
          </div>
        ) : tab === "receipts" ? (
          <SdkReceipts
            key={projectId}
            rows={data.ops.filter((o) => o.project_id === projectId)}
            rejections={data.rejections.filter((r) => r.project_id === projectId)}
            api={api}
            project={projectId}
            projectField={projectField}
            token={token}
            open={(op) => show({ op, api })}
          />
        ) : tab === "recovery" ? (
          <Panel className="sdk-lookup">
            <div className="sb-cardhead">
              <h2>
                <CodeXml size={17} />
                {t("查回原命令", "Recover the original command")}
              </h2>
            </div>
            <div className="sdk-lookup-body">
              <p className="sb-help">
                {t(
                  "使用原沙箱 ID 和命令 ID 查询状态、追加日志或请求中断。",
                  "Look up status and logs or interrupt a command with its original sandbox and command IDs.",
                )}
              </p>
              <CommandRecovery
                expanded
                api={new LiveApi(token, api.lang, sdkUrl)}
                project={projectId}
                box={recoveryBox || selected?.sandbox_id || ""}
                original={backgroundId}
                notify={notify}
                targetFields={
                  <>
                    {projectField}
                    <Input
                      label={t("沙箱 ID", "Sandbox ID")}
                      value={recoveryBox || selected?.sandbox_id || ""}
                      set={setRecoveryBox}
                    />
                  </>
                }
              />
              <details>
                <summary>{t("项目连接与凭据", "Project connection & key")}</summary>
                {keyField}
              </details>
            </div>
          </Panel>
        ) : (
          <div className="sb-sdkgrid">
            <Panel className="sb-formpanel">
              <div className="sb-cardhead">
                <h2>
                  <Crosshair size={18} />
                  {t("调度配置", "Scheduling request")}
                </h2>
                <div className="sb-cardhead-actions">
                  <Action
                    small
                    disabled={!managerForCall?.report.capabilities?.background}
                    onPress={() => {
                      if (choice === "job") setChoice("new");
                      setForm({ ...form, background: true, method: "exec" });
                    }}
                  >
                    {t("后台命令", "Background command")}
                  </Action>
                  <Action
                    small
                    disabled={!selected || !managerForCall?.report.capabilities?.shell}
                    onPress={() => setForm({ ...form, method: "shell", background: false })}
                  >
                    {t("持久 Shell", "Persistent Shell")}
                  </Action>
                  <Action small onPress={() => sourceChoice("uploaded")}>
                    {t("已有源码", "Use source")}
                  </Action>
                </div>
              </div>
              <div className="sb-formbody live-form">
                {projectField}
                <Field title={t("沙箱生命周期", "Sandbox lifetime")}>
                  <Pick
                    label="Lifetime"
                    value={choice === "job" ? "job" : "workspace"}
                    change={(v) => {
                      setChoice(v === "job" ? "job" : "new");
                      setForm((old) => ({ ...old, method: "exec", background: false, shellId: "" }));
                    }}
                    options={[
                      ["workspace", t("可复用工作区", "Reusable workspace")],
                      ["job", t("一次性作业", "One-shot job")],
                    ]}
                  />
                </Field>
                {workspaceField}
                {!selected && (
                  <Field title={t("配置来源", "Configuration source")}>
                    <Pick
                      label="Configuration source"
                      value={custom ? "custom" : "default"}
                      change={(v) => {
                        customize(v === "custom");
                        if (v === "default")
                          setForm((old) => ({
                            ...old,
                            manager: "",
                            runtime: "",
                            template: "",
                            image: "",
                            cpu: "",
                            memory: "",
                            disk: "",
                            ttl: "",
                            host: "",
                            credential: "",
                            trust: "",
                          }));
                      }}
                      options={[
                        ["default", t("项目默认配置", "Project defaults")],
                        ["custom", t("为此次调用指定", "Override for this call")],
                      ]}
                    />
                  </Field>
                )}
                <div className="sb-project-binding">
                  <Box size={15} />
                  <span>{runtimeName(runtime)}</span>
                  <code>{managerForCall?.name || "—"}</code>
                </div>
                <div>
                  <Action
                    small
                    disabled={!projectId}
                    onPress={() => go("projects", projectId, { project: projectId })}
                  >
                    <SlidersHorizontal size={14} />
                    {t("项目执行配置", "Project settings")}
                  </Action>
                </div>
                {!selected && custom && (
                  <>
                    {" "}
                    <Field title={t("管理器", "Manager")}>
                      <Pick
                        label="Manager"
                        value={form.manager}
                        change={(v) => {
                          update("manager", v);
                          update("runtime", "");
                        }}
                        options={[
                          ["", t("项目默认值", "Project default")],
                          ...permitted.map((m): [string, string] => [m.id, m.name]),
                        ]}
                      />
                    </Field>
                    <Field title={t("运行类型", "Runtime")}>
                      <Pick
                        label="Runtime"
                        value={form.runtime}
                        change={(v) => update("runtime", v)}
                        options={[
                          ["", t("项目默认值", "Project default")],
                          ...(manager?.report.runtimes || []).map((r): [string, string] => [r, r]),
                        ]}
                      />
                    </Field>
                    {!["local", "ssh"].includes(runtime) && (
                      <>
                        <Field title={t("模板或快照", "Template or snapshot")}>
                          <Pick
                            label="Template"
                            value={form.template}
                            change={(v) => update("template", v)}
                            options={[
                              ["", t("使用镜像", "Use image")],
                              ...data.templates
                                .filter((v) => v.project === projectId)
                                .map((v): [string, string] => [v.id, v.name + " v" + v.version]),
                            ]}
                          />
                        </Field>
                        {!form.template &&
                          input("image", "镜像，留空继承项目配置", "Image, leave blank to inherit")}
                        <div className="live-fields">
                          {input("cpu", "CPU，留空继承", "CPU, blank inherits", "number")}
                          {input("memory", "内存 GiB，留空继承", "Memory GiB, blank inherits", "number")}
                          {input("disk", "磁盘 GiB，留空继承", "Disk GiB, blank inherits", "number")}
                        </div>
                      </>
                    )}
                    {runtime === "ssh" && (
                      <>
                        {input("host", "SSH 目标，留空继承", "SSH target, blank inherits")}
                        {input(
                          "credential",
                          "身份凭据引用，留空继承",
                          "Credential reference, blank inherits",
                        )}
                        {input("trust", "主机信任引用，留空继承", "Host trust reference, blank inherits")}
                      </>
                    )}
                    {input("ttl", "租期分钟，留空继承", "TTL minutes, blank inherits", "number")}
                  </>
                )}
                <Field title={t("出站网络策略", "Outbound network policy")}>
                  <Pick
                    label="Network policy"
                    value={form.network ? JSON.parse(form.network).mode : "inherit"}
                    change={(v) =>
                      update(
                        "network",
                        v === "inherit"
                          ? ""
                          : JSON.stringify(v === "allowlist" ? { mode: v, hosts: [] } : { mode: v }),
                      )
                    }
                    options={[
                      ["inherit", t("继承目标环境", "Inherit target policy")],
                      ["allowlist", t("仅允许清单域名", "Allow listed hosts")],
                      ["deny", t("拒绝出站", "Deny outbound")],
                    ]}
                  />
                </Field>
                {form.network.includes("allowlist") && (
                  <Input
                    label={t("允许的域名（逗号分隔）", "Allowed hosts (comma separated)")}
                    value={JSON.parse(form.network).hosts.join(", ")}
                    set={(v) =>
                      update(
                        "network",
                        JSON.stringify({ mode: "allowlist", hosts: v.split(",").map((v) => v.trim()) }),
                      )
                    }
                  />
                )}
                <p className="sb-help">
                  {t("生效策略", "Effective policy")} ·{" "}
                  {form.network ? JSON.parse(form.network).mode : t("继承目标环境", "Inherit target policy")}
                </p>
                {!selected && (
                  <>
                    <fieldset>
                      <legend>{t("工作区源码", "Workspace source")}</legend>
                      <Pick
                        label="Workspace source"
                        value={sourceMode}
                        change={(v) => {
                          sourceChoice(v);
                          if (!v) update("source", "");
                        }}
                        options={[
                          ["", t("使用环境默认内容", "Use environment contents")],
                          ["uploaded", t("使用源码引用", "Use uploaded source")],
                        ]}
                      />
                      {sourceMode && (
                        <>
                          <Field title={t("复用已有源码", "Reuse uploaded source")}>
                            <Pick
                              label="Uploaded source"
                              value=""
                              change={(id) => {
                                const ref = boxes.find(
                                  (b) => b.workspace_source?.source_id === id,
                                )?.workspace_source;
                                if (ref) update("source", JSON.stringify(ref, null, 2));
                              }}
                              options={[
                                ["", t("选择当前项目的源码引用", "Select a source")],
                                ...sources.map((b): [string, string] => [
                                  b.workspace_source!.source_id!,
                                  b.name,
                                ]),
                              ]}
                            />
                          </Field>
                          {object(
                            "source",
                            "源码引用，使用 SDK 已上传的 source_id 或 inPlace 目录",
                            "Source reference, uploaded source_id or inPlace directory",
                          )}
                        </>
                      )}
                    </fieldset>
                    {object("metadata", "沙箱 Metadata", "Sandbox metadata")}
                  </>
                )}
                {input("session", "业务会话 ID", "Business session ID")}
                {input("title", "会话标题", "Session title")}
                {selected && (
                  <Field title={t("执行方式", "Execution method")}>
                    <Pick
                      label="Execution method"
                      value={form.method}
                      change={(v) => setForm((old) => ({ ...old, method: v, background: false }))}
                      options={[
                        ["exec", t("普通命令", "Ordinary command")],
                        ...(data.managers.find((m) => m.id === selected.manager_id)?.report.capabilities
                          ?.shell
                          ? [["shell", t("持久 Shell 会话", "Persistent Shell session")] as [string, string]]
                          : []),
                      ]}
                    />
                  </Field>
                )}
                {form.method === "shell" ? (
                  <>
                    {input("shellId", "Shell 会话 ID", "Shell session ID")}
                    <Action
                      small
                      disabled={busy || !token || !selected}
                      onPress={async () => {
                        if (!selected) return;
                        setBusy(true);
                        try {
                          const id = await createShell(
                            new LiveApi(token, api.lang, sdkUrl),
                            projectId,
                            selected.sandbox_id,
                          );
                          update("shellId", id);
                        } catch (e) {
                          notify(String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {t("创建持久 Shell", "Create persistent Shell")}
                    </Action>
                    {object("shellCommand", "Shell 命令", "Shell command")}
                  </>
                ) : (
                  object("argv", "命令参数 argv", "Command arguments (argv)")
                )}
                {input("cwd", "单次工作目录，留空继承", "Working directory, blank inherits")}
                <label className="live-check">
                  <input
                    type="checkbox"
                    checked={form.background}
                    disabled={
                      choice === "job" ||
                      form.method === "shell" ||
                      !(selected ? data.managers.find((m) => m.id === selected.manager_id) : manager)?.report
                        .capabilities?.background
                    }
                    onChange={(e) => update("background", e.target.checked)}
                  />
                  {t("后台启动，返回原命令 ID", "Run in background and return original command ID")}
                </label>

                {object("outputs", "产物数组 [{path, required}]", "Output array [{path, required}]")}
                <details>
                  <summary>
                    {t("RunCommandOpts 与客户端观察", "RunCommandOpts and client observation")}
                  </summary>{" "}
                  <div className="live-fields">
                    {input(
                      "timeout",
                      "运行上限 ms，留空使用租约",
                      "Run timeout ms, blank uses lease",
                      "number",
                    )}
                    {input("queue", "排队等待 ms", "Queue timeout ms", "number")}
                    {input("clientWait", "客户端等待 ms", "Client wait timeout ms", "number")}
                  </div>
                </details>
                <details>
                  <summary>{t("标签与调用策略", "Labels and call policies")}</summary>
                  {object("sessionLabels", "会话标签数组", "Session labels array")}
                  {object("labels", "调用标签数组", "Call labels array")}
                  {object("required", "必需证据数组", "Required evidence array")}
                  {input("step", "步骤幂等键，可选", "Step idempotency key, optional")}
                  {input("trace", "父 Trace 上下文，可选", "Parent trace context, optional")}
                </details>

                {keyField}
                {selected && (
                  <CommandRecovery
                    key={selected.sandbox_id}
                    api={new LiveApi(token, api.lang, sdkUrl)}
                    project={projectId}
                    box={selected.sandbox_id}
                    original={backgroundId}
                    notify={notify}
                  />
                )}
              </div>
            </Panel>
            <div className="cp-sdk-right">
              <CodePanel
                language={language}
                change={setLanguage}
                code={code || error || t("请选择项目", "Select a project")}
                endpoint={sdkUrl}
                connection={() => setTab("connection")}
                workspace={choice !== "job"}
                examples={examples}
                toggle={(k) => setExamples({ ...examples, [k]: !examples[k] })}
                notify={notify}
              />
              <Panel className="sb-placement">
                <div className="sb-cardhead">
                  <h2>
                    <Cpu size={17} />
                    {t("调度预检", "Scheduling preflight")}
                  </h2>
                  <div className="sb-cardhead-actions">
                    <small>
                      {candidateReady ? t("管理器已验证", "Manager verified") : t("待验证", "Unverified")}
                    </small>
                    <Action
                      small
                      disabled={
                        !projectId ||
                        !token ||
                        !sdkUrl ||
                        !!error ||
                        !candidateReady ||
                        busy ||
                        (!selected && form.background)
                      }
                      onPress={async () => {
                        const pending = new AbortController();
                        checkAbort.current?.abort();
                        checkAbort.current = pending;
                        setCheckResult(null);
                        try {
                          const parsed = prepareDraft(form);
                          const env = selected
                            ? { mode: "connect", sandbox_id: selected.sandbox_id }
                            : parsed.environment;
                          const result = await checkDraft(
                            new LiveApi(token, api.lang, sdkUrl),
                            projectId,
                            form,
                            env,
                            pending.signal,
                          );
                          if (!pending.signal.aborted)
                            setCheckResult({
                              ok: result.admissible,
                              text: result.would_queue
                                ? t("服务端核对会进入队列", "Server would queue this call")
                                : t("服务端准入核对通过", "Admission check passed"),
                            });
                        } catch (e) {
                          if (!pending.signal.aborted) setCheckResult({ ok: false, text: String(e) });
                        }
                      }}
                    >
                      {t("核对准入", "Check admission")}
                    </Action>
                  </div>
                </div>
                <div className="cp-padded">
                  <Definition
                    items={[
                      [
                        t("执行方式", "Mode"),
                        choice === "job"
                          ? t("一次性作业", "One-shot job")
                          : selected
                            ? t("复用已有工作区", "Use workspace")
                            : t("动态创建沙箱", "Create on demand"),
                      ],
                      [t("项目授权管理器", "Granted manager"), managerForCall?.name || "—"],
                      [t("执行类型", "Runtime"), runtimeName(runtime)],
                      [
                        t("提交条件", "Submission readiness"),
                        <Flag
                          tone={
                            candidateReady && token && !error && checkResult?.ok !== false ? "good" : "warn"
                          }
                        >
                          {checkResult?.text ||
                            error ||
                            (!candidateReady
                              ? t("管理器未就绪", "Manager unavailable")
                              : !token
                                ? t("需填写项目密钥", "Project key required")
                                : t("可提交验证", "Ready to submit"))}
                        </Flag>,
                      ],
                    ]}
                  />
                </div>
                <div className="sb-dispatch">
                  <p className="sb-help">
                    {stage ||
                      t(
                        "提交后可按原操作号查看执行结果和行为记录。",
                        "After submission, open the operation to inspect its result and evidence.",
                      )}
                  </p>
                  <Action
                    primary
                    disabled={
                      busy ||
                      !project ||
                      !token ||
                      !sdkUrl ||
                      !!error ||
                      (!selected && !["new", "job"].includes(choice)) ||
                      !candidateReady
                    }
                    onPress={async () => {
                      if (!project) return;
                      const sdk = new LiveApi(token, api.lang, sdkUrl);
                      setBusy(true);
                      setStage("");
                      try {
                        const parsed = prepareDraft(form);
                        let env = selected;
                        if (choice === "new") {
                          const signature = JSON.stringify([
                            projectId,
                            parsed.environment,
                            form.session,
                            form.title,
                            sdkUrl,
                          ]);
                          if (creation.current.signature !== signature)
                            creation.current = { signature, key: requestKey() };
                          env = await readyWorkspace(
                            sdk,
                            projectId,
                            parsed.environment,
                            form.title || form.session,
                            creation.current.key,
                            (v) => {
                              setCreated(v);
                              setChoice(v.sandbox_id);
                              setStage(t("正在准备工作区", "Preparing workspace") + " · " + v.sandbox_id);
                            },
                          );
                        }
                        if (choice !== "job" && env?.state !== "running")
                          throw Error(t("原工作区尚未就绪", "Original workspace is not ready"));
                        const environment =
                          choice === "job"
                            ? parsed.environment
                            : { mode: "connect", sandbox_id: env?.sandbox_id };
                        const result = await executeDraft(sdk, projectId, form, environment, (op) => {
                          show({ op, api: sdk });
                          setStage(op.operation_id);
                        });
                        if (form.background && result?.id) setBackgroundId(result.id);
                        props.refresh();
                      } catch (e) {
                        notify(String(e));
                      } finally {
                        setBusy(false);
                        props.refresh();
                      }
                    }}
                  >
                    {t("执行命令", "Execute command")}
                  </Action>
                </div>
              </Panel>
            </div>
          </div>
        )}
      </ViewTabs>
      {record && <TraceDialog api={record.api} item={record.op} close={() => show(null)} notify={notify} />}
    </>
  );
}
