import { ProjectPicker } from "./project-scope";
import { useState } from "react";
import { Check, CirclePlay, CodeXml, Copy, Cpu, Crosshair, Fingerprint, Terminal } from "lucide-react";
import { useDesk, go, href } from "./context";
import {
  backendNames,
  defaultWaitTimeout,
  digestMaterial,
  languages,
  maximumWaitTimeout,
  requestWorkspaceFiles,
  tasks,
  workspaceNote,
} from "./model";
import type {
  Backend,
  Exclusion,
  Language,
  ProjectRecord,
  Request,
  Run,
  Scenario,
  Store,
  Task,
} from "./model";
import { Action, Field, Panel, Pick, Title, useWords } from "./ui";
import { Definition, Empty, reason, taskName, ViewTabs } from "./controls";
import { snippet } from "./sdk-examples";
import { defaultServerURL, parseServerURL, readServerURL, saveServerURL } from "./sdk-connection";
import { checkPlatformRequest, submitPlatformRequest } from "./admission";
import { waitSubmissionIssue } from "./workspace-queue";
import { activeIn, pendingIn } from "./workspace-waiters";
import { SdkReceipts } from "./sdk-receipts";
import { SdkCommandRecovery } from "./sdk-command-recovery";
import { SdkShellFields } from "./sdk-shell-fields";
import { parseMetadata } from "./sandbox-metadata";
import { shellCapabilityIssue } from "./shell-sessions";
import {
  activeHandle,
  invalidatedSdkForm,
  defaultService,
  clearReturnDraft,
  forgetHandle,
  rememberHandle,
  saveReturnDraft,
  startingDraft,
  type Lifetime,
} from "./sdk-draft";
import { managerGate, projectManagers, validSshTarget, verified } from "./infrastructure";
import {
  initialTarget,
  modeFor,
  modeName,
  TargetFields,
  type OpenMode,
  type Source,
} from "./sdk-target";
import { providerPolicy } from "./provider-policy";
import { sessionLabels as knownLabels } from "./labels";
import { LabelEditor, Tags } from "./label-ui";
import { WorkspaceSourceFields } from "./workspace-source-fields";
import { workspaceText } from "./workspace-source";
import { OutputFields } from "./operation-outputs-ui";
import { minRunTimeoutMs, maxRunTimeoutMs } from "./execution-supervision";
import { getService } from "./background-services";
import { NetworkFields } from "./network-fields";
import { networkPolicyLabel, recordNetworkPolicy, resolveNetworkPolicy } from "./network-policy";
import { SdkServiceFields } from "./sdk-service-fields";
type DispatchError = Exclusion | "conflict";

const scenarioNames: Record<Scenario, [string, string]> = {
  normal: ["正常异步交付", "Normal async delivery"],
  gap: ["Trace 乱序、重复且缺一片", "Out of order, duplicate and missing event"],
  disconnect: ["作业回执中断，终态待核对", "Disconnect before exit confirmation"],
  failure: ["命令退出码为 1", "Command exits with code 1"],
  createLost: ["创建成功但响应丢失", "Provider creates sandbox, acknowledgement lost"],
  auditOffline: ["审计索引离线，执行器暂存证据", "Audit index offline, evidence staged"],
  releaseLag: ["托管资源删除回执迟到", "Provider deletion acknowledgement delayed"],
  recovery: ["创建、审计与回收联合演练", "Combined creation, audit and release recovery"],
  longRunning: ["长作业取消与退出确认", "Long-running operation with confirmed cancellation"],
  guestBoot: ["宿主已创建，等待来宾执行器", "Host created, waiting for the guest runner"],
  captureUnavailable: ["可选证据采集暂不可用", "Optional evidence capture unavailable"],
  readinessTimeout: ["服务就绪超时", "Service readiness timeout"],
  residualChild: ["父 Shell 退出后仍有后代进程", "Managed child outlives the parent shell"],
};
function scenarioFits(value: Scenario, mode: OpenMode, backend: Backend, runner: boolean, task?: Task) {
  if (value === "readinessTimeout") return task === "serve";
  if (value === "residualChild") return runner && task !== "serve" && task !== "write";
  if (value === "guestBoot")
    return mode === "create" && ["windows", "firecracker", "kata"].includes(backend);
  if (value === "longRunning") return runner && task !== "write" && task !== "serve";
  if (value === "createLost" || value === "releaseLag" || value === "recovery") return mode === "create";
  return true;
}
function hasCommandRunner(
  store: Store,
  q: Pick<Request, "project" | "backend" | "managerId" | "target" | "connection" | "instance">,
) {
  const host = q.instance
    ? store.instances.find((i) => i.project === q.project && i.id === q.instance)?.connection?.host
    : q.connection?.host;
  return store.resources.some(
    (r) =>
      r.managerId === q.managerId &&
      r.collector === "runner" &&
      (!q.target || r.id === q.target) &&
      r.profiles.includes(q.backend) &&
      (q.backend !== "ssh" || host === r.address),
  );
}

function colored(line: string) {
  return line
    .split(
      /("(?:[^"\\]|\\.)*"|'[^']*'|\b(?:let|const|await|return|if|err|nil|new|async|true|false)\b|\b\d+\b)/g,
    )
    .map((part, i) => {
      const cls = /^["']/.test(part)
        ? "str"
        : /^\d+$/.test(part)
          ? "num"
          : /^(let|const|await|return|if|err|nil|new|async|true|false)$/.test(part)
            ? "kw"
            : "";
      return (
        <span className={cls} key={i}>
          {part}
        </span>
      );
    });
}
export function Sdk() {
  const { store, route } = useDesk(),
    t = useWords();
  const [draftRevision, setDraftRevision] = useState(0);
  const loadDrill = (params: Record<string, string>) => {
    if (href("sdk", "", params) === location.hash) setDraftRevision((n) => n + 1);
    else go("sdk", "", params);
  };
  const owner =
    route.params.project ||
    (route.params.replay
      ? store.runs.find((r) => r.id === route.params.replay)?.request.project
      : route.params.instance
        ? store.instances.find((i) => i.id === route.params.instance)?.project
        : store.projects[0]?.id);
  const profile = store.projects.find((p) => p.id === owner);
  if (!profile)
    return (
      <>
        <Title heading={t("SDK 接入", "SDK integration")} />
        <Panel>
          <div className="cp-padded">
            <Field title={t("执行项目", "Execution project")}>
              <ProjectPicker
                test="sdk-project"
                purpose="target"
                value=""
                change={(id) => go("sdk", "", { ...route.params, project: id })}
              />
            </Field>
            <p className="sb-help">
              {t(
                "选择可用项目以加载该项目的凭据和执行配置。",
                "Choose an available project to load its credentials and execution settings.",
              )}
            </p>
          </div>
        </Panel>
      </>
    );
  const retry = route.params.replay
    ? store.runs.find((r) => r.id === route.params.replay && r.request.project === profile.id)
    : undefined;
  if (route.params.replay && !retry)
    return (
      <>
        <Title heading={t("SDK 接入", "SDK integration")} />
        <Panel>
          <Empty
            action={
              <Action onPress={() => go("sdk", "", { project: profile.id })}>
                {t("新建请求", "New request")}
              </Action>
            }
          >
            {t("当前项目没有这条调用回执。", "No matching operation receipt in this project.")}
          </Empty>
        </Panel>
      </>
    );
  const draftKey = JSON.stringify([
    profile.id,
    invalidatedSdkForm(store,profile,route),
    route.id,
    route.params.instance,
    route.params.manager,
    route.params.target,
    route.resource,
    route.params.mode,
    route.params.runtime,
    route.params.task,
    route.params.replay,
    route.params.scenario,
    route.params.traceparent,
    route.params.key,
    route.params.idempotencyKey,
    route.params.session,
    route.params.lifetime,
    route.params.resumeDraft,
    route.params.waitTimeoutMs,
    route.params.workspaceKey,
    route.params.workflow,
    route.params.serviceId,
    route.params.port,
    route.params.path,
    route.params.shell ?? route.params.shellSessionId,
    route.params.background,
    route.params.runTimeoutMs,
    route.params.clientWaitMs,
  ]);
  return (
    <SdkWorkspace
      key={draftKey + ":" + draftRevision}
      profile={profile}
      retry={retry}
      loadDrill={loadDrill}
    />
  );
}
function SdkWorkspace({
  profile,
  retry,
  loadDrill,
}: {
  profile: ProjectRecord;
  retry?: Run;
  loadDrill: (params: Record<string, string>) => void;
}) {
  const { store, route, commit, notify } = useDesk(),
    t = useWords();
  const project = profile.id;
  const instances = store.instances.filter((i) => i.project === project && i.phase !== "terminated");
  const [initial] = useState(() => startingDraft(store, profile, route, retry));
  const [mode, setMode] = useState<OpenMode>(initial.mode),
    [source, setSource] = useState<Source>(initial.source);
  const [q, setQ] = useState<Request>(initial.request);
  const [metadataText, setMetadataText] = useState(() => initial.request.metadata ? JSON.stringify(initial.request.metadata, null, 2) : "");
  const metadataIssue = mode !== "connect" && metadataText.trim() ? parseMetadata(metadataText).error : undefined;
  const [serverURL, setServerURL] = useState(readServerURL);
  const [serverDraft, setServerDraft] = useState(serverURL);
  const candidateURL = parseServerURL(serverDraft);
  const [runSeconds, setRunSeconds] = useState(
    initial.request.runTimeoutMs == null ? "" : String(initial.request.runTimeoutMs / 1000),
  );
  const [clientSeconds, setClientSeconds] = useState(
    initial.clientWaitSeconds ??
      (route.params.clientWaitMs == null
        ? route.params.workflow === "source-build"
          ? "10"
          : ""
        : String(Number(route.params.clientWaitMs) / 1000)),
  );
  const clientWaitMs = clientSeconds === "" ? undefined : Math.round(Number(clientSeconds) * 1000);
  const clientInvalid =
    clientWaitMs !== undefined &&
    (!Number.isSafeInteger(clientWaitMs) || clientWaitMs < 0 || clientWaitMs > 2147483647);
  const [waitSeconds, setWaitSeconds] = useState(
    String((initial.request.waitTimeoutMs ?? defaultWaitTimeout) / 1000),
  );
  const [lifetime, setLifetime] = useState<Lifetime>(initial.lifetime),
    [workspaceKey, setWorkspaceKey] = useState(initial.workspaceKey);
  const [advanced, setAdvanced] = useState(initial.advanced);
  const [durableExample, setDurableExample] = useState(false);
  const [metadataPatchExample, setMetadataPatchExample] = useState(false);
  const [lifecycleExample, setLifecycleExample] = useState(false);
  const showDurableExample = !q.background && q.task !== "serve" && q.task !== "shell";
  const active = activeHandle(store, profile);
  const creatingWorkspace = lifetime === "workspace" && !q.instance && mode !== "connect";
  const instance = instances.find((i) => i.id === q.instance);
  const missingShellWorkspace = q.task === "shell" && !instance;
  const shellIssue = missingShellWorkspace ? "shellUnavailable" :
    q.task === "shell" && instance ? shellCapabilityIssue(store, instance) : null;
  const shellWorkspaceHint = t("请选择已有沙箱实例，或先创建可复用工作区。", "Select an existing sandbox or create a reusable workspace first.");
  const localIssue = metadataIssue ?? shellIssue;
  const serviceRun = q.serviceId ? getService(store, project, q.serviceId) : undefined;
  const serviceTarget = serviceRun?.sandbox === q.instance ? serviceRun?.service : undefined;
  const network = resolveNetworkPolicy(profile.defaults.network, instance ? recordNetworkPolicy(instance) : undefined, q.network);
  const tab = ["connection", "receipts", "recovery", "dispatch"].includes(route.params.tab)
    ? route.params.tab
    : route.params.workflow === "command-recovery" ? "recovery" : "dispatch";
  const [automaticKey, setAutomaticKey] = useState<string>(initial.automaticKey);
  const [explicitKey, setExplicitKey] = useState(initial.explicitKey);
  const submissionKey = explicitKey || automaticKey;
  const previous = store.runs.find((r) => r.request.project === project && r.key === submissionKey);
  const previousQueue = store.queue?.find(
    (w) => w.request.project === project && w.key === submissionKey,
  );
  const alreadyAccepted = previous || previousQueue;
  const [taskChosen, setTaskChosen] = useState(initial.taskChosen);
  const [copied, setCopied] = useState(false),
    [blocked, setBlocked] = useState<DispatchError | null>(null);
  const [preparing, setPreparing] = useState(false),
    [editLabels, setEditLabels] = useState(false);
  const effectiveLabels =
    q.sessionLabels ??
    (previous?.request.session === q.session.trim()
      ? previous.sessionLabels
      : knownLabels(store, project, q.session.trim()));
  const evidence = new Set(q.requiredEvidence ?? []);
  if (q.needsDiff) evidence.add("workspace_diff");
  const mandatory = new Set(profile.requiredEvidence ?? []);
  function requireEvidence(kind: "workspace_diff" | "egress_destination", checked: boolean) {
    if (mandatory.has(kind)) return;
    const next = new Set(evidence);
    if (checked) next.add(kind);
    else next.delete(kind);
    change({ requiredEvidence: [...next], needsDiff: next.has("workspace_diff") });
  }
  const manager = projectManagers(store, project).find((m) => m.id === q.managerId);
  const managerIssue = manager ? managerGate(store, manager.id, q.backend) : null;
  const createKey = creatingWorkspace ? workspaceKey : undefined;
  const platformIssue = waitSubmissionIssue(store, q, submissionKey, createKey);
  const activeCredential = profile.keys.some((k) => k.active && k.id === q.credential);
  const issue = localIssue ?? (!activeCredential
    ? "credential"
    : !alreadyAccepted && !profile.managerIds.length
      ? "noManagerGrant"
      : !alreadyAccepted && mode === "connect" && !instance
        ? "instanceUnavailable"
        : !alreadyAccepted && !q.managerId
          ? (platformIssue ?? "managerRequired")
          : platformIssue);
  const checkable =
    !!issue &&
    !localIssue &&
    !!platformIssue &&
    activeCredential &&
    /^[A-Za-z0-9_.-]{1,64}$/.test(q.session.trim()) &&
    !(mode === "connect" && !q.instance) &&
    ![
      "credential",
      "invalid",
      "invalidKey",
      "invalidWait",
      "invalidRunTimeout",
      "invalidOutputs",
      "invalidNetwork",
      "invalidService",
      "sourceInvalid",
      "sourceLocked",
      "traceparent",
      "labels",
      "connection",
      "scenario",
    ].includes(platformIssue);
  const blocking = instance && activeIn(store, project, instance.id);
  const queuedAhead = instance && pendingIn(store, project, instance.id).length > 0;
  const willWait = !issue && !alreadyAccepted && Boolean(blocking || queuedAhead);
  const runnerAvailable = hasCommandRunner(store, q);
  const templateMode = Boolean(
    manager && manager.kind === "firecracker" && providerPolicy(manager).adapter === "opensandbox",
  );
  const incompleteSsh = mode === "attach" && q.backend === "ssh" && !validSshTarget(q.connection);
  const exampleReady =
    !localIssue &&
    (mode !== "connect" ||
      Boolean(instance) ||
      Boolean(previous?.request.instance === q.instance && q.instance)) &&
    !incompleteSsh &&
    (!q.serviceId || Boolean(serviceTarget));
  const exampleHint = missingShellWorkspace ? shellWorkspaceHint : localIssue ? reason(localIssue, t) : incompleteSsh
    ? t(
        "填写目标主机、凭据引用和信任引用后生成示例。",
        "Enter a host, credential reference and trust reference to generate the example.",
      )
    : q.task === "probeService" && q.serviceId && !serviceTarget
      ? t("此应用不属于所选工作区。", "This application is outside the selected workspace.")
      : t("请选择当前项目的现有沙箱实例。", "Select an existing sandbox instance in this project.");
  const code = exampleReady
    ? snippet(q, source === "defaults" && mode !== "connect", {
        baseURL: serverURL,
        idempotencyKey: durableExample && !explicitKey ? undefined : submissionKey,
        templateMode,
        lifetime,
        serviceTarget,
        advanced: advanced || Boolean(explicitKey || q.traceparent || retry),
        durable: durableExample,
        lifecycleExample: lifecycleExample && lifetime === "workspace",
        ...(metadataPatchExample && lifetime === "workspace" ? {
          metadataPatch: { environment: "staging", obsolete: null },
          commentMetadataPatch: true,
        } : {}),
        clientWaitMs: clientInvalid ? undefined : clientWaitMs,
        workspaceKey:
          durableExample && createKey === initial.workspaceKey && !route.params.workspaceKey
            ? undefined
            : createKey,
      })
    : "";
  function newKey() {
    setExplicitKey("");
    setAutomaticKey(crypto.randomUUID());
    setBlocked(null);
    setCopied(false);
  }
  function change(p: Partial<Request>) {
    const next = { ...q, ...p };
    if (next.task === "serve") {
      next.service ??= defaultService();
      next.background = true;
    } else {
      next.service = undefined;
      if (q.task === "serve") next.background = undefined;
    }
    if (next.task === "shell" || next.task === "probeService" || next.task === "write")
      next.background = undefined;
    if (next.task !== "shell" || ("instance" in p && p.instance !== q.instance)) {
      next.shellSessionId = undefined;
      next.shellCwd = undefined;
      next.shellCommand = undefined;
    } else {
      next.shellCommand ??= 'echo "$DEMO"; pwd';
    }
    if (next.task !== "probeService" || ("instance" in p && p.instance !== q.instance)) {
      next.serviceId = undefined;
      next.servicePort = undefined;
      next.servicePath = undefined;
    }
    if ((next.scenario === "readinessTimeout" || next.scenario === "residualChild") &&
      !scenarioFits(next.scenario, mode, next.backend, hasCommandRunner(store, next), next.task))
      next.scenario = "normal";
    if ((next.task === "write" || next.task === "serve") && next.scenario === "longRunning")
      next.scenario = "normal";
    if (
      next.scenario === "longRunning" &&
      (p.connection || p.managerId) &&
      !hasCommandRunner(store, next)
    )
      next.scenario = "normal";
    setQ(next);
    setBlocked(null);
    setCopied(false);
  }
  function configureProject() {
    saveReturnDraft(
      project,
      {
        request: q,
        clientWaitSeconds: clientSeconds,
        mode,
        source,
        lifetime,
        workspaceKey,
        automaticKey,
        explicitKey,
        advanced,
        taskChosen,
      },
      store.clock,
    );
    go("projects", project, { project, action: "execution", from: "sdk" });
  }
  function freshWorkspace(next: Lifetime = "workspace") {
    if (next === "workspace") forgetHandle(project);
    clearReturnDraft(project);
    loadDrill({ project, session: q.session.trim(), language: q.language, lifetime: next });
  }
  function setHandleLifetime(value: Lifetime) {
    if (value === lifetime) return;
    if (q.instance || mode === "connect") {
      freshWorkspace(value);
      return;
    }
    setLifetime(value);
    if (value === "job") setWaitSeconds(String(defaultWaitTimeout / 1000));
    setWorkspaceKey(crypto.randomUUID());
    newKey();
    const managedDrill = ["createLost", "releaseLag", "recovery", "guestBoot"].includes(q.scenario);
    change({
      ...(value === "job" ? { waitTimeoutMs: undefined, background: undefined } : {}),
      scenario: value === "workspace" && managedDrill ? "normal" : q.scenario,
      task:
        ["write", "serve", "probeService", "shell"].includes(q.task ?? "") && value === "job"
          ? "fixture"
          : taskChosen
            ? q.task
            : value === "workspace"
              ? "inspect"
              : "fixture",
    });
  }
  function assign(
    spec: ReturnType<typeof initialTarget>["spec"],
    nextMode: OpenMode,
    nextSource: Source,
  ) {
    const box = instances.find((i) => i.id === spec.instance);
    const runner = hasCommandRunner(store, { ...spec, project });
    const nextScenario = scenarioFits(q.scenario, nextMode, spec.backend, runner, q.task)
      ? q.scenario
      : "normal";
    setMode(nextMode);
    setSource(nextSource);
    if (nextMode === "connect") setLifetime("workspace");
    change({
      ...spec,
      workspaceSource: spec.instance ? undefined : q.workspaceSource,
      metadata: spec.instance || !metadataText.trim() ? undefined : parseMetadata(metadataText).value,
      task:
        (!box && q.task === "write" && lifetime === "job") ||
        (nextMode !== "connect" && (q.task === "probeService" || q.task === "shell")) ||
        (q.task === "append" &&
          !taskChosen &&
          nextScenario !== "recovery" &&
          nextScenario !== "captureUnavailable")
          ? lifetime === "workspace"
            ? "inspect"
            : "fixture"
          : q.task,
      scenario: nextScenario,
      note: box ? workspaceNote(store, box) : "",
      needsDiff: q.needsDiff,
      requiredEvidence: q.requiredEvidence,
    });
  }
  async function dispatch(checkOnly = false) {
    if (preparing || clientInvalid || (checkOnly ? !checkable : Boolean(issue))) return;
    const wall = Date.now();
    let request = q;
    if (q.task === "write" && !alreadyAccepted && !checkOnly) {
      setPreparing(true);
      const files = requestWorkspaceFiles(store, q, createKey);
      const before = files ? (workspaceText(files, "notes.md") ?? "") : "";
      const digest =
        q.scenario === "captureUnavailable"
          ? null
          : await digestMaterial(JSON.stringify([before, q.note ?? ""])).catch(() => null);
      request = { ...q, preparedWrite: { before, digest } };
    }
    let id = "",
      handle = "";
    let problem: DispatchError | null = null;
    commit((s) => {
      const result = checkOnly
        ? checkPlatformRequest(s, request, submissionKey, createKey)
        : submitPlatformRequest(s, request, submissionKey, createKey, wall);
      id = result.run?.id ?? result.queued?.id ?? result.rejection?.id ?? "";
      handle = result.run?.request.instance ?? result.queued?.sandbox ?? "";
      if (!id) problem = result.error ?? (checkOnly ? null : "invalid");
      return result.store;
    });
    setPreparing(false);
    if (id) {
      clearReturnDraft(project);
      if (lifetime === "workspace" && handle)
        rememberHandle(project, {
          id: handle,
          session: q.session.trim(),
          language: q.language,
          nextTask:
            q.task === "inspect" && q.backend !== "ssh"
              ? "write"
              : q.task === "write"
                ? "verify"
                : "inspect",
        });
      go("traces", id, {
        project,
        ...(!checkOnly
          ? {
              watch: "sdk",
              ...(clientWaitMs === undefined ? {} : { clientWaitMs: String(clientWaitMs) }),
            }
          : {}),
      });
    } else if (checkOnly && !problem) {
      notify(
        t(
          "准入条件已恢复，请确认后使用执行按钮。",
          "Admission is available now. Use the execution button to submit.",
        ),
      );
    } else setBlocked(problem ?? "invalid");
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      const el = document.createElement("textarea");
      el.value = code;
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.append(el);
      el.select();
      const ok = document.execCommand("copy");
      el.remove();
      setCopied(ok);
      if (!ok)
        notify(t("请在代码框中选择并复制示例。", "Select the example in the code panel to copy it."));
    }
  }
  const receiptProject = route.params.receiptProject ?? "";
  const ownerPicker = (
    <Field title={t("执行项目", "Execution project")}>
      <ProjectPicker
        purpose="target"
        label={t("执行项目", "Execution project")}
        test="sdk-project"
        value={project}
        change={(id) => go("sdk", "", { project: id, tab, receiptProject })}
      />
    </Field>
  );
  const demoEngine = projectManagers(store, project, "docker").find((m) => verified(m, "docker"));
  const guestManager = projectManagers(store, project, "windows").find((m) => verified(m, "windows"));
  const sshManager = projectManagers(store, project, "ssh").find((m) => verified(m, "ssh"));
  const plainSshDrill =
    sshManager &&
    !hasCommandRunner(store, {
      project,
      backend: "ssh",
      managerId: sshManager.id,
      target: "",
      connection: {
        host: profile.defaults.sshHost,
        credentialRef: profile.defaults.sshCredentialRef,
        trustRef: profile.defaults.sshTrustRef,
      },
    });
  const drillMode = creatingWorkspace ? "connect" : mode;
  const activeDrillFits = scenarioFits(q.scenario, drillMode, q.backend, runnerAvailable, q.task);
  const scenarios: Array<[string, string]> = (Object.keys(scenarioNames) as Scenario[])
    .filter((id) => scenarioFits(id, drillMode, q.backend, runnerAvailable, q.task))
    .map((id) => [id, t(...scenarioNames[id])] as [Scenario, string]);
  if (!activeDrillFits)
    scenarios.unshift(["", t("请选择此目标支持的演练", "Select a drill supported by this target")]);
  return (
    <>
      <Title
        heading={t("SDK 接入", "SDK integration")}
        detail={t(
          "使用项目授权的管理器创建沙箱、接入已有机器，或在已有沙箱实例上执行。",
          "Create a sandbox through a granted manager, attach to a host, or run on an existing sandbox instance.",
        )}
      >
        {tab !== "receipts" && tab !== "recovery" && (
          <Action small onPress={() => go("projects", project, { project, tab: "keys" })}>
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
        change={(v) => go("sdk", route.id, { ...route.params, project, tab: v })}
        options={[
          { id: "dispatch", label: t("模拟 Agent 调用", "Simulate an agent call") },
          { id: "connection", label: t("连接与凭据", "Connection & keys") },
          { id: "recovery", label: t("命令查回", "Command recovery") },
          { id: "receipts", label: t("平台回执", "Platform receipts") },
        ]}
      >
        {tab === "connection" ? (
          <div className="cp-two">
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Fingerprint size={17} />
                  {t("项目连接配置", "Project connection")}
                </h2>
              </div>
              <div className="cp-padded">
                {ownerPicker}
                <form
                  className="sdk-server-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const saved = saveServerURL(serverDraft);
                    if (saved) {
                      setServerURL(saved);
                      setServerDraft(saved);
                      setCopied(false);
                      notify(t("已保存当前标签页的 SDK 地址。", "SDK URL saved for this tab."));
                    }
                  }}
                  noValidate
                >
                  <Field title={t("私有 Server API 地址", "Private Server API URL")}>
                    <input
                      type="url"
                      data-testid="sdk-server-url"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={!candidateURL}
                      aria-describedby={!candidateURL ? "sdk-server-error" : "sdk-server-help"}
                      value={serverDraft}
                      placeholder={defaultServerURL}
                      onChange={(e) => setServerDraft(e.target.value)}
                    />
                  </Field>
                  {!candidateURL && (
                    <p
                      className="sb-error"
                      role="alert"
                      id="sdk-server-error"
                      data-testid="sdk-server-error"
                    >
                      {t(
                        "请输入完整的 HTTP 或 HTTPS 地址（含主机，可含端口和 API 路径）。请移除账号、密码、查询参数和片段，项目令牌通过 SANDBOX_TOKEN 传入。",
                        "Enter a full HTTP or HTTPS URL with a host and optional port or API path. Remove credentials, query parameters and fragments. Pass the project token through SANDBOX_TOKEN.",
                      )}
                    </p>
                  )}
                  <p className="sb-help" id="sdk-server-help">
                    {t(
                      "这是 Agent SDK 连接的平台地址。各管理器使用自己的后端地址。演示离线运行，不会向填写的地址发送请求。",
                      "The agent SDK connects to this platform URL. Each manager has its own backend endpoint. This offline demo sends no requests to the address you enter.",
                    )}
                  </p>
                  <button
                    className="sb-submit"
                    data-testid="sdk-save-server-url"
                    disabled={!candidateURL || (candidateURL === serverURL && serverDraft === serverURL)}
                  >
                    {t("保存 SDK 地址", "Save SDK URL")}
                  </button>
                </form>
                <Definition
                  items={[
                    [
                      t("当前 SDK 地址", "Current SDK URL"),
                      <code data-testid="sdk-server-saved">{serverURL}</code>,
                    ],
                    [t("项目 ID", "Project ID"), project],
                    [
                      t("项目状态", "Admission"),
                      profile.enabled ? t("接收作业", "Active") : t("暂停调度", "Paused"),
                    ],
                    [t("当前凭据引用", "Key reference"), q.credential || "—"],
                  ]}
                />
                <Field title={t("选择模拟凭据", "Select demo credential")}>
                  <Pick
                    label={t("选择模拟凭据", "Select demo credential")}
                    test="sdk-key"
                    value={q.credential ?? ""}
                    change={(credential) => change({ credential })}
                    options={profile.keys.map((k) => [
                      k.id,
                      k.label + " · " + (k.active ? t("有效", "Active") : t("已吊销", "Revoked")),
                    ])}
                  />
                </Field>
                <p className="cp-inset-note">
                  {t(
                    "示例从环境变量读取密钥。这里仅保存凭据引用与状态。",
                    "Examples read the token from the environment. The demo stores only references and state.",
                  )}
                </p>
              </div>
            </Panel>
            <Panel>
              <div className="sb-cardhead">
                <h2>
                  <Terminal size={17} />
                  {t("环境变量", "Environment variables")}
                </h2>
              </div>
              <div className="cp-padded">
                <pre className="cp-codeblock" data-testid="sdk-env">
                  {"SANDBOX_ENDPOINT='" +
                    serverURL.replaceAll("'", "'\\''") +
                    "'\nSANDBOX_PROJECT_ID='" +
                    project.replaceAll("'", "'\\''") +
                    "'\nSANDBOX_TOKEN='<project-credential>'"}
                </pre>
                <p className="sb-help">
                  {t(
                    "四种 SDK 共用同一项目与会话模型。调度页的示例会随实例、任务和语言更新。",
                    "All four SDKs share project and session identity. Dispatch examples reflect the selected instance, task and language.",
                  )}
                </p>
                <Action
                  onPress={() => go("sdk", route.id, { ...route.params, project, tab: "dispatch" })}
                >
                  {t("配置调度请求", "Configure dispatch")}
                </Action>
              </div>
            </Panel>
          </div>
        ) : tab === "recovery" ? (
          <SdkCommandRecovery owner={project} key={JSON.stringify([
            project, route.params.sandboxId, route.params.commandId, route.params.cursor, route.params.waitEnded,
          ])} />
        ) : tab === "receipts" ? (
          <SdkReceipts />
        ) : (
          <>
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
                      test="sdk-background-command"
                      onPress={() => {
                        setLifetime("workspace");
                        setTaskChosen(true);
                        if (q.task !== "serve") change({ task: "serve" });
                      }}
                    >
                      {t("后台命令", "Background command")}
                    </Action>
                    <Action small test="sdk-persistent-shell"
                      onPress={() => {
                        setTaskChosen(true);
                        if (q.task !== "shell") change({ task: "shell" });
                      }}>
                      {t("持久 Shell", "Persistent Shell")}
                    </Action>
                  {demoEngine && (
                    <Action
                      small
                      test="sdk-source-build"
                      onPress={() =>
                        loadDrill({ project, manager: demoEngine.id, workflow: "source-build" })
                      }
                    >
                      {t("从源码构建 ZIP", "Build ZIP from source")}
                    </Action>
                  )}
                  </div>
                </div>
                <div className="sb-formbody">
                  {ownerPicker}
                  {!profile.managerIds.length && (
                    <div className="sb-warning" data-testid="sdk-no-manager-grant">
                      <div>
                        <b>
                          {t(
                            "此项目尚未获得执行管理器授权",
                            "This project has no execution manager grant",
                          )}
                        </b>
                        <p>
                          {t(
                            "为项目选择可用管理器后可返回当前草稿。",
                            "Grant a manager to this project, then return to this draft.",
                          )}
                        </p>
                      </div>
                      <Action small test="sdk-grant-manager" onPress={configureProject}>
                        {t("授权管理器", "Grant a manager")}
                      </Action>
                    </div>
                  )}
                  {manager && managerIssue && (
                    <div className="sb-warning" data-testid="sdk-manager-unavailable">
                      <div>
                        <b>
                          {t(
                            "已授权的管理器尚不能执行此请求",
                            "Granted manager unavailable for this request",
                          )}
                        </b>
                        <p>
                          {manager.name} ·{" "}
                          {reason(managerIssue, t)}
                        </p>
                      </div>
                      <Action small onPress={() => go("managers", manager.id)}>
                        {t("查看管理器", "View manager")}
                      </Action>
                    </div>
                  )}
                  {initial.restored && (
                    <p className="sb-help">
                      {t(
                        "已按当前项目的授权、凭据和默认配置重新检查草稿。",
                        "The draft has been checked against the project's current grants, credential and defaults.",
                      )}
                    </p>
                  )}
                  <Field title={t("沙箱生命周期", "Sandbox lifetime")}>
                    <Pick
                      test="sdk-lifetime"
                      label={t("沙箱生命周期", "Sandbox lifetime")}
                      value={lifetime}
                      change={(v) => setHandleLifetime(v as Lifetime)}
                      options={[
                        ["workspace", t("可复用工作区", "Reusable workspace")],
                        ["job", t("一次性作业", "One-shot job")],
                      ]}
                    />
                  </Field>
                  {initial.previousUnavailable && mode === "connect" && !q.instance && (
                    <p className="sb-help" data-testid="sdk-previous-unavailable">
                      {t(
                        "无法继续上次配置。请明确选择当前项目的已有实例，或新建工作区。",
                        "The previous setup is unavailable. Select an existing instance in this project or create a new workspace.",
                      )}
                    </p>
                  )}
                  {(q.instance || active || initial.previousUnavailable) && (
                    <div className="sb-actions sb-wrap">
                      {q.instance && (
                        <span className="cp-mini">
                          {t("沙箱 ID", "Sandbox ID")}{" "}
                          <code data-testid="sdk-workspace-id">{q.instance}</code>
                        </span>
                      )}
                      {active &&
                        !active.unavailable &&
                        active.id !== q.instance &&
                        instances.some(
                          (i) => i.id === active.id && i.phase === "running" && i.expires > store.clock,
                        ) && (
                          <Action
                            small
                            test="sdk-continue-workspace"
                            onPress={() =>
                              go("sdk", "", {
                                project,
                                instance: active.id,
                                session: active.session,
                                task: active.nextTask ?? "inspect",
                              })
                            }
                          >
                            {t("继续上个工作区", "Continue previous workspace")}
                          </Action>
                        )}
                      <Action small test="sdk-new-workspace" onPress={() => freshWorkspace()}>
                        {t("新建另一个工作区", "New separate workspace")}
                      </Action>
                    </div>
                  )}
                  <TargetFields
                    store={store}
                    project={profile}
                    instances={instances}
                    q={q}
                    mode={mode}
                    source={source}
                    change={change}
                    assign={assign}
                    setMode={setMode}
                    setSource={setSource}
                    compact={!advanced && lifetime === "workspace"}
                    settings={configureProject}
                  />
                  <NetworkFields test="sdk-network" policy={q.network ?? { mode: "inherit" }}
                    onChange={(network) => change({ network })} />
                  <p className="sb-help" data-testid="sdk-network-effective">
                    {t("生效策略", "Effective policy")} · {networkPolicyLabel(network, t)}
                  </p>
                  <WorkspaceSourceFields
                    backend={q.backend}
                    value={q.workspaceSource}
                    onChange={(workspaceSource) => change({ workspaceSource })}
                    locked={
                      instance?.workspaceSource ??
                      (q.instance && q.instance === previous?.request.instance
                        ? previous.workspaceSource
                        : undefined)
                    }
                    existing={Boolean(q.instance)}
                  />
                  {mode !== "connect" && <Field title={t("沙箱 Metadata（可选 JSON）", "Sandbox metadata (optional JSON)")}>
                    <textarea className="cp-textarea" rows={2} data-testid="sdk-metadata"
                      placeholder={'{"team":"search"}'} aria-invalid={Boolean(metadataIssue)} value={metadataText}
                      onChange={(e) => {
                        const text = e.target.value;
                        setMetadataText(text);
                        change({ metadata: text.trim() ? parseMetadata(text).value : undefined });
                      }} />
                    {metadataIssue && <p className="sb-error" role="alert">{reason(metadataIssue, t)}</p>}
                  </Field>}
                  <Field title={t("Agent 业务会话 ID", "Agent session ID")}>
                    <input
                      data-testid="session"
                      value={q.session}
                      maxLength={64}
                      onChange={(e) => change({ session: e.target.value, sessionLabels: undefined })}
                    />
                  </Field>
                  <Field title={t("作业内容", "Task")}>
                    <Pick
                      test="sdk-task"
                      label={t("作业内容", "Task")}
                      value={q.task ?? "fixture"}
                      change={(v) => {
                        setTaskChosen(true);
                        change({ task: v as Task });
                      }}
                      options={tasks
                        .filter((k) => k !== "write" || Boolean(instance) || creatingWorkspace)
                        .filter((k) => k !== "serve" || lifetime === "workspace")
                        .filter((k) => k !== "probeService" || mode === "connect")
                        .map((k) => [k, taskName(k, t)])}
                    />
                  </Field>
                  <SdkServiceFields request={q} change={change} />
                  {q.task === "shell" && <SdkShellFields request={q} instance={instance} change={change} />}
                  {lifetime === "workspace" && !["serve", "write", "shell", "probeService"].includes(q.task ?? "") &&
                    <label className="sb-check">
                      <input type="checkbox" data-testid="sdk-background" checked={Boolean(q.background)}
                        onChange={(e) => change({ background: e.target.checked || undefined })} />
                      {t("后台运行", "Run in background")}
                    </label>}
                  {q.task === "write" && (
                    <Field
                      title={t(
                        "模拟 Agent 的 files.write 参数 · notes.md",
                        "Simulated agent files.write argument · notes.md",
                      )}
                    >
                      <textarea
                        className="cp-textarea"
                        rows={4}
                        maxLength={2000}
                        data-testid="sdk-note"
                        value={q.note ?? ""}
                        onChange={(e) => change({ note: e.target.value })}
                      />
                    </Field>
                  )}
                  {q.task === "append" && (
                    <p className="sb-help">
                      {t(
                        "脚本把本次操作号追加到 audit/operations.log。执行详情可核对追加次数和文件差异。",
                        "The script appends this operation ID to audit/operations.log. Its execution detail shows the append count and file diff.",
                      )}
                    </p>
                  )}
                  <OutputFields value={q.outputs ?? []} onChange={(outputs) => change({ outputs })} />
                  <details className="sdk-time-options" data-testid="sdk-time-options">
                    <summary>
                      {t("RunCommandOpts：运行与客户端等待", "RunCommandOpts: runtime and client wait")}
                      {(runSeconds || clientSeconds) && (
                        <small className="cp-mini">
                          {" "}
                          · {runSeconds ? t("运行 ", "run ") + runSeconds + " s" : ""}
                          {runSeconds && clientSeconds ? " / " : ""}
                          {clientSeconds ? t("客户端 ", "client ") + clientSeconds + " s" : ""}
                        </small>
                      )}
                    </summary>
                    <div className="sb-formgrid">
                      <Field title={t("命令运行时限（秒）", "Command runtime limit (seconds)")}>
                        <input
                          data-testid="sdk-run-timeout"
                          type="number"
                          min={minRunTimeoutMs / 1000}
                          max={maxRunTimeoutMs / 1000}
                          step="0.001"
                          value={runSeconds}
                          placeholder={t("无单独上限", "No separate deadline")}
                          onChange={(e) => {
                            const raw = e.currentTarget.value;
                            setRunSeconds(raw);
                            change({
                              runTimeoutMs: raw === "" ? undefined : Math.round(Number(raw) * 1000),
                            });
                          }}
                        />
                        <small className="cp-mini">
                          {t(
                            "从受管命令启动计时。到期请求取消，执行器确认退出后才释放执行槽。",
                            "Starts at managed command launch. Expiry requests cancellation. The executor confirms process exit before releasing its slot.",
                          )}
                        </small>
                      </Field>
                      <Field title={t("客户端最多等待（秒）", "Client wait limit (seconds)")}>
                        <input
                          data-testid="sdk-client-wait"
                          type="number"
                          min="0"
                          step="0.001"
                          value={clientSeconds}
                          placeholder={t("持续观察", "Keep watching")}
                          onChange={(e) => {
                            setClientSeconds(e.currentTarget.value);
                            setCopied(false);
                          }}
                        />
                        <small className="cp-mini">
                          {t(
                            "只控制这次等待。到期后可用启动确认返回的命令 ID 查回原命令。",
                            "Ends this client wait. Use the command ID from startup to recover the original execution.",
                          )}
                        </small>
                      </Field>
                    </div>
                    {clientInvalid && (
                      <p role="alert" className="sb-error">
                        {t("请输入有效的客户端等待时长。", "Enter a valid client wait duration.")}
                      </p>
                    )}
                  </details>
                  {lifetime === "workspace" && (
                    <Field
                      title={t("工作区忙碌时最多等待（秒）", "Wait for a busy workspace (seconds)")}
                    >
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={maximumWaitTimeout / 1000}
                        step="0.001"
                        data-testid="sdk-wait-timeout"
                        value={waitSeconds}
                        onChange={(e) => {
                          const raw = e.currentTarget.value;
                          const ms = e.currentTarget.valueAsNumber * 1000;
                          setWaitSeconds(raw);
                          change({
                            waitTimeoutMs:
                              Number.isFinite(ms) && Math.abs(ms - Math.round(ms)) < 1e-8
                                ? Math.round(ms)
                                : -1,
                          });
                        }}
                      />
                      <small className="cp-mini">
                        {t(
                          "同一工作区按提交顺序等待。默认 30 秒，填 0 可立即返回占用回执。",
                          "Calls wait in submission order on the same workspace. The default is 30 seconds. Set 0 for an immediate busy response.",
                        )}
                      </small>
                    </Field>
                  )}
                  <div>
                    <p className="sb-field-title">
                      {t("本次调用需要的证据", "Evidence required for this call")}
                    </p>
                    {(["workspace_diff", "egress_destination"] as const).map((kind) => (
                      <label className="sb-check" key={kind}>
                        <input
                          type="checkbox"
                          data-testid={kind === "workspace_diff" ? "need-diff" : "need-egress"}
                          checked={mandatory.has(kind) || evidence.has(kind)}
                          disabled={mandatory.has(kind)}
                          onChange={(e) => requireEvidence(kind, e.target.checked)}
                        />
                        {kind === "workspace_diff"
                          ? t("工作区差异", "Workspace diff")
                          : t("出口连接目的地", "Egress destination")}
                        {mandatory.has(kind) && <small>{t("项目要求", "Required by project")}</small>}
                      </label>
                    ))}
                    <small className="cp-mini">
                      {t(
                        "未勾选的证据按目标能力尽量采集。",
                        "Unselected evidence is collected when available on the target.",
                      )}
                    </small>
                  </div>
                  <div className="sb-actions">
                    <button
                      type="button"
                      className="sb-link"
                      data-testid="sdk-advanced"
                      aria-expanded={advanced}
                      onClick={() => setAdvanced(!advanced)}
                    >
                      {advanced
                        ? t("收起高级选项", "Hide advanced options")
                        : t(
                            "高级选项 · 追踪、标签与故障演练",
                            "Advanced · tracing, labels and fault drills",
                          )}
                    </button>
                  </div>
                  {advanced && (
                    <>
                      <Field title={t("上游 traceparent（可选）", "Upstream traceparent (optional)")}>
                        <input
                          data-testid="sdk-traceparent"
                          value={q.traceparent ?? ""}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
                          onChange={(e) => change({ traceparent: e.target.value || undefined })}
                        />
                      </Field>
                      {issue === "traceparent" && (
                        <p role="alert" className="sb-error">
                          {reason(issue, t)}
                        </p>
                      )}
                      <Field
                        title={t("稳定步骤键（调用幂等键）", "Stable step key (call idempotency key)")}
                      >
                        <input
                          data-testid="sdk-idempotency-key"
                          value={explicitKey}
                          placeholder={automaticKey}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(e) => {
                            setExplicitKey(e.target.value);
                            setBlocked(null);
                            setCopied(false);
                          }}
                        />
                      </Field>
                      <div className="sb-actions sb-wrap">
                        <small className="cp-mini" style={{ overflowWrap: "anywhere" }}>
                          {explicitKey ? t("生效键", "Effective key") : t("自动键", "Automatic key")}{" "}
                          <code data-testid="sdk-effective-key">{submissionKey}</code>
                        </small>
                        <Action small test="sdk-new-key" onPress={newKey}>
                          {t("生成新键", "Generate new key")}
                        </Action>
                      </div>
                      <p className="sb-help">
                        {t(
                          "步骤键用于提交幂等和平台诊断。每个业务步骤使用一个独立的键。",
                          "Step keys support idempotent submission and platform diagnostics. Use a distinct key per business step.",
                        )}
                      </p>
                      {creatingWorkspace ? (
                        <Field title={t("工作区创建键", "Workspace creation key")}>
                          <input
                            data-testid="sdk-workspace-key"
                            value={workspaceKey}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(e) => {
                              setWorkspaceKey(e.target.value);
                              setBlocked(null);
                              setCopied(false);
                            }}
                          />
                          <small className="cp-mini">
                            {t(
                              "首次创建或接入前保存此键，用于找回同一工作区。后续步骤可持久化并连接沙箱 ID。",
                              "Save this key before opening the workspace. Once opened, persist the sandbox ID and connect to it for later steps.",
                            )}
                          </small>
                        </Field>
                      ) : (
                        instance && (
                          <p className="sb-help">
                            {t(
                              "业务存储可保存所选沙箱 ID，以便重连此工作区。",
                              "Save the selected sandbox ID in your workflow store to reconnect to this workspace.",
                            )}
                          </p>
                        )
                      )}
                      <button
                        className="sb-link"
                        type="button"
                        data-testid="sdk-lookup-link"
                        onClick={() =>
                          go("sdk", "", {
                            project,
                            tab: "receipts",
                            recoverProject: project,
                            recoverKey: submissionKey,
                          })
                        }
                      >
                        {t("按此步骤键查回执", "Look up receipts for this step key")}
                      </button>
                      {issue === "invalidKey" && (
                        <p role="alert" className="sb-error">
                          {reason(issue, t)}
                        </p>
                      )}
                      {issue === "idempotencyConflict" && alreadyAccepted && (
                        <div className="sb-warning">
                          <div>
                            <b>
                              {t("幂等键已用于另一份参数", "Key already used with a different payload")}
                            </b>
                            <p>
                              {t(
                                "重试时载入原参数。要执行修改后的请求，先生成新键。",
                                "Load the original parameters for a retry, or generate a new key for this changed request.",
                              )}
                            </p>
                          </div>
                          <Action
                            small
                            test="sdk-load-original"
                            onPress={() => {
                              const restored = structuredClone(alreadyAccepted.request);
                              setMode(restored.instance ? "connect" : modeFor(restored.backend));
                              setLifetime(restored.instance ? "workspace" : "job");
                              setSource("override");
                              setTaskChosen(true);
                              setQ({ ...restored, credential: q.credential, preparedWrite: undefined });
                              setMetadataText(restored.metadata ? JSON.stringify(restored.metadata, null, 2) : "");
                              setRunSeconds(
                                restored.runTimeoutMs == null
                                  ? ""
                                  : String(restored.runTimeoutMs / 1000),
                              );
                              setWaitSeconds(
                                String((restored.waitTimeoutMs ?? defaultWaitTimeout) / 1000),
                              );
                              setExplicitKey(alreadyAccepted.key);
                              setCopied(false);
                              setBlocked(null);
                            }}
                          >
                            {t("载入原参数", "Load original parameters")}
                          </Action>
                        </div>
                      )}
                      {alreadyAccepted && !issue && (
                        <div className="sb-note">
                          <Fingerprint size={16} />
                          <div>
                            <strong>{t("同一逻辑请求", "Same logical request")}</strong>
                            <p>
                              {t(
                                "提交将返回原操作回执",
                                "Submission returns the original operation receipt",
                              )}{" "}
                              <code>{alreadyAccepted.id}</code>
                            </p>
                          </div>
                        </div>
                      )}
                      <div className="fabric-tag-summary">
                        <div>
                          <small>{t("会话标签", "Session labels")}</small>
                          <Tags values={effectiveLabels} />
                        </div>
                        <div>
                          <small>{t("调用标签", "Call labels")}</small>
                          <Tags values={q.labels ?? []} />
                        </div>
                        <Action small test="edit-labels" onPress={() => setEditLabels(true)}>
                          {t("设置标签", "Set labels")}
                        </Action>
                      </div>
                      <Field title={t("交付场景 · 模拟", "Delivery scenario · simulation")}>
                        <Pick
                          label={t("交付场景", "Delivery scenario")}
                          test="scenario"
                          value={activeDrillFits ? q.scenario : ""}
                          change={(v) =>
                            v &&
                            change({
                              scenario: v as Scenario,
                              ...(!taskChosen
                                ? {
                                    task:
                                      v === "recovery" ||
                                      (v === "captureUnavailable" && q.backend !== "ssh")
                                        ? "append"
                                        : lifetime === "workspace"
                                          ? "inspect"
                                          : "fixture",
                                  }
                                : {}),
                            })
                          }
                          options={scenarios}
                        />
                      </Field>
                      {(demoEngine || guestManager || plainSshDrill) && (
                        <div className="sb-actions sb-wrap">
                          {plainSshDrill && sshManager && (
                            <Action
                              small
                              test="sdk-ssh-check-drill"
                              onPress={() =>
                                loadDrill({
                                  project,
                                  manager: sshManager.id,
                                  runtime: "ssh",
                                  mode: "attach",
                                  scenario: "disconnect",
                                  task: "inspect",
                                })
                              }
                            >
                              {t("演练 SSH 退出回执核对", "Try SSH exit receipt checks")}
                            </Action>
                          )}
                          {demoEngine && (
                            <Action
                              small
                              test="sdk-timeout-drill"
                              onPress={() =>
                                loadDrill({
                                  project,
                                  manager: demoEngine.id,
                                  runtime: "docker",
                                  scenario: "longRunning",
                                  session: "runner-deadline",
                                  runTimeoutMs: "3000",
                                  clientWaitMs: "1000",
                                  task: "inspect",
                                })
                              }
                            >
                              {t("演练命令与客户端超时", "Try command and client timeouts")}
                            </Action>
                          )}
                          {demoEngine && (
                            <Action
                              small
                              test="sdk-recovery-drill"
                              onPress={() =>
                                loadDrill({
                                  project,
                                  manager: demoEngine.id,
                                  scenario: "recovery",
                                  task: "append",
                                  session: "receipt-review",
                                })
                              }
                            >
                              {t("载入 Docker 闭环演练", "Load Docker recovery drill")}
                            </Action>
                          )}
                          {guestManager && (
                            <Action
                              small
                              test="sdk-guest-drill"
                              onPress={() =>
                                loadDrill({
                                  project,
                                  manager: guestManager.id,
                                  runtime: "windows",
                                  scenario: "guestBoot",
                                })
                              }
                            >
                              {t("载入 Windows 来宾就绪演练", "Load Windows guest readiness drill")}
                            </Action>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </Panel>
              <div className="cp-sdk-right">
                <Panel className="sb-codepanel">
                  <div className="sb-cardhead">
                    <h2>
                      <CodeXml size={18} />
                      {t("SDK 调用示例", "SDK example")}
                    </h2>
                    <Action small test="copy-code" onPress={copy} disabled={!exampleReady}>
                      {copied ? <Check size={14} /> : <Copy size={14} />}{" "}
                      {copied ? t("已复制", "Copied") : t("复制", "Copy")}
                    </Action>
                  </div>
                  <div
                    className="sb-code-tabs"
                    role="group"
                    aria-label={t("示例语言", "Example language")}
                  >
                    {languages.map((l) => (
                      <button
                        key={l}
                        aria-pressed={q.language === l}
                        data-testid={"lang-" + l}
                        onClick={() => change({ language: l as Language })}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="sb-link sdk-endpoint-link"
                    data-testid="sdk-connection-settings"
                    onClick={() => go("sdk", route.id, { ...route.params, project, tab: "connection" })}
                  >
                    <span>{t("SDK 服务地址", "SDK Server URL")}</span>{" "}
                    <code data-testid="sdk-active-server">{serverURL}</code>
                  </button>
                  {(showDurableExample || lifetime === "workspace") && <div className="sdk-example-choice">
                    {showDurableExample && <button
                      type="button"
                      className="sb-link"
                      data-testid="sdk-durable-example"
                      aria-pressed={durableExample}
                      onClick={() => {
                        setDurableExample(!durableExample);
                        setCopied(false);
                      }}
                    >
                      {durableExample
                        ? t("查看常规调用示例", "Show ordinary calls")
                        : t("查看高级步骤键诊断示例", "Show advanced step-key diagnostic example")}
                    </button>}
                    {lifetime === "workspace" && <button type="button" className="sb-link"
                      data-testid="sdk-metadata-patch-example" aria-pressed={metadataPatchExample}
                      onClick={() => {
                        setMetadataPatchExample((visible) => !visible);
                        setCopied(false);
                      }}>
                      {t("查看 Metadata 修改示例", "Show metadata patch example")}
                    </button>}
                  </div>}
                  {lifetime === "workspace" && <button type="button" className="sb-link sdk-example-choice"
                    data-testid="sdk-lifecycle-example" aria-pressed={lifecycleExample}
                    onClick={() => { setLifecycleExample(!lifecycleExample); setCopied(false); }}>
                    {t("查看 close / kill / destroy 清理方式", "Show close / kill / destroy lifecycle actions")}
                  </button>}
                  {lifecycleExample && lifetime === "workspace" && <p className="sb-help" data-testid="sdk-release-help">{t(
                    "kill / destroy 影响此沙箱所有会话，返回释放回执；pending 仍保留容量。destroy 无论远端请求结果如何都关闭本地资源。",
                    "kill / destroy affect every session on this sandbox and return a release receipt. Pending keeps capacity reserved. destroy always closes local resources regardless of the remote request outcome.",
                  )}</p>}
                  <pre className="sb-code" data-testid="sdk-code">
                    <code>
                      {(code || (q.language === "Python" ? "# " : "// ") + exampleHint)
                        .split("\n")
                        .map((line, i) => (
                          <span className="sb-code-line" key={i}>
                            <i aria-hidden="true">{i + 1}</i>
                            <span>
                              {colored(line)}
                              {"\n"}
                            </span>
                          </span>
                        ))}
                    </code>
                  </pre>
                  <p className="sb-code-foot">
                    <Terminal size={14} />
                    {q.background || q.task === "serve"
                      ? t("启动确认返回原命令 ID，应用探测可单独运行。", "Startup returns the original command ID. Application probes can run independently.")
                      : q.task === "shell"
                        ? t("每条命令有独立的操作记录，同一 Shell 保留目录和环境变量。", "Each command has its own operation. The Shell preserves its working directory and environment variables.")
                      : durableExample
                      ? t(
                          "journal 是业务的持久化存储。为工作流、工作区和步骤分配固定标识，原子保存各自的键。恢复函数只查询已有回执。",
                          "Supply a durable journal and stable workflow, workspace and step identifiers. Atomically save each key before submission. The recovery function only reads receipts.",
                        )
                      : q.outputs?.length
                        ? t(
                            "Execution.outputs 独立等待交付，逐项报告失败并下载可用文件。",
                            "Execution.outputs waits for delivery independently, reports each failure and downloads ready files.",
                          )
                        : q.task === "package" ||
                            q.runTimeoutMs !== undefined ||
                            clientWaitMs !== undefined
                          ? t(
                              "运行上限随命令提交，客户端等待只控制当前读者。",
                              "The runtime deadline is submitted with the command. Each reader controls its own wait.",
                            )
                          : t(
                              lifetime === "workspace"
                                ? "本示例只执行所选调用，前台直接返回 Execution；无需 job.wait()。"
                                : "run_once 隐藏环境创建与回收；客户端超时只停止观察。",
                              lifetime === "workspace"
                                ? "This example performs only the selected call. Foreground run returns Execution without job.wait()."
                                : "run_once owns environment creation and cleanup. A client timeout ends observation only.",
                            )}
                  </p>
                </Panel>
                <Panel className="sb-placement">
                  <div className="sb-cardhead">
                    <h2>
                      <Cpu size={18} />
                      {t("调度预检", "Placement preview")}
                    </h2>
                    <small>
                      {manager && verified(manager, q.backend)
                        ? t("管理器已验证", "Manager verified")
                        : t("等待可用管理器", "Awaiting verified manager")}
                    </small>
                  </div>
                  <div className="cp-padded">
                    <Definition
                      items={[
                        [t("执行方式", "Access mode"), modeName(mode, t)],
                        [t("项目授权管理器", "Granted manager"), manager?.name ?? "—"],
                        [t("执行类型", "Runtime"), backendNames[q.backend]],
                        ...(mode === "connect" && instance
                          ? [
                              [t("实例实际标识", "External instance ID"), instance.externalId] as [
                                string,
                                string,
                              ],
                            ]
                          : []),
                        [
                          t("准入结果", "Admission"),
                          issue ? (
                            <span className="sb-reject" data-testid="sdk-preflight">
                              {missingShellWorkspace ? shellWorkspaceHint : issue === "invalidWait"
                                ? t(
                                    "请输入 0 到 120 秒，最多三位小数。",
                                    "Enter 0 to 120 seconds with up to three decimal places.",
                                  )
                                : reason(issue, t)}
                            </span>
                          ) : (
                            <span className="sb-accept" data-testid="sdk-preflight">
                              {alreadyAccepted
                                ? t("可返回原回执", "Original receipt available")
                                : willWait
                                  ? blocking?.phase === "unknown"
                                    ? t(
                                        "前序退出待核对，将返回阻塞回执",
                                        "Prior outcome unconfirmed · blocked receipt",
                                      )
                                    : t("工作区忙碌，可排队", "Workspace busy · queue available")
                                  : t("通过", "Ready")}
                            </span>
                          ),
                        ],
                      ]}
                    />
                  </div>
                  <div className="sb-dispatch">
                    <p>
                      {previous && !issue
                        ? t(
                            "保留原操作号、尝试和副作用计数。",
                            "Preserves the original operation, attempt and side-effect count.",
                          )
                        : creatingWorkspace
                          ? t(
                              "本次调用在可复用工作区内执行。下一次调用沿用同一实例并取得新的操作号。",
                              "Run this call in a reusable workspace. Further calls keep the instance and receive new operation IDs.",
                            )
                          : mode === "attach"
                            ? t(
                                "接入占用项目并发槽。结束作业后断开会话，保留用户机器。",
                                "Attachments use a project concurrency slot. Closing the operation keeps the user-owned host.",
                              )
                            : mode === "connect"
                              ? t(
                                  "复用原实例，提交时检查状态和工作区占用。",
                                  "The original instance is reused after checking its state and workspace lease.",
                                )
                              : t(
                                  "管理器在提交时校验镜像、配额与容量，回执中可查看实际创建的实例。",
                                  "The manager checks image, quota and capacity at dispatch. The receipt identifies the provisioned instance.",
                                )}
                    </p>
                    <Action
                      primary
                      test="dispatch"
                      disabled={Boolean(issue) || preparing || clientInvalid}
                      onPress={() => void dispatch()}
                    >
                      <CirclePlay size={16} />
                      {alreadyAccepted && !issue
                        ? t("重试并查看原回执", "Retry and open original receipt")
                        : willWait
                          ? blocking?.phase === "unknown"
                            ? t("提交并查看阻塞回执", "Submit and view blocked receipt")
                            : t("提交并查看等待回执", "Submit and view wait receipt")
                          : q.task === "serve" || q.background
                            ? t("模拟启动后台命令", "Simulate background command")
                            : q.task === "probeService"
                              ? t("模拟工作区内探测", "Simulate workspace probe")
                              : t("模拟调度并执行", "Simulate execution")}
                    </Action>
                    {issue && (
                      <p className="sb-help" data-testid="sdk-local-preflight">
                        {t(
                          "当前只做了本地预检，请求尚未发送。",
                          "Local preflight only. This request has not been sent.",
                        )}
                      </p>
                    )}
                    {checkable && !clientInvalid && (
                      <Action
                        small
                        test="sdk-server-check"
                        onPress={() => void dispatch(true)}
                        disabled={preparing}
                      >
                        {t("提交至平台核对", "Submit for admission review")}
                      </Action>
                    )}
                  </div>
                  {blocked && (
                    <p role="alert" className="sb-error">
                      {reason(blocked, t)}
                    </p>
                  )}
                </Panel>
              </div>
            </div>
          </>
        )}
      </ViewTabs>
      {editLabels && (
        <LabelEditor
          session={effectiveLabels}
          call={q.labels ?? []}
          close={() => setEditLabels(false)}
          saved={(sessionLabels, labels) => change({ sessionLabels, labels })}
        />
      )}
    </>
  );
}
