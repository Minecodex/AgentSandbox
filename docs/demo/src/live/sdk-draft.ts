import type { Env, Json, Label, LiveApi, Operation, Project } from "./api";
import { projectPath, requestKey } from "./api";
import { defaultRequest, type Backend, type Language } from "../model";
import { renderExecutionSample } from "../sdk-call-renderer";
import { named, quote, optionLiteral, metadataLiteral, networkLiteral } from "../sdk-literals";
import type { NetworkPolicy } from "../network-policy";

export const initialDraft = {
  manager: "",
  runtime: "",
  image: "",
  template: "",
  cpu: "",
  memory: "",
  disk: "",
  ttl: "",
  session: "agent-session",
  title: "",
  argv: '["pwd"]',
  method: "exec",
  shellId: "",
  shellCommand: "pwd",
  cwd: "",
  labels: "[]",
  sessionLabels: "[]",
  metadata: "{}",
  network: "",
  source: "",
  outputs: "[]",
  required: "[]",
  host: "",
  credential: "",
  trust: "",
  timeout: "",
  queue: "",
  clientWait: "",
  step: "",
  trace: "",
  background: false,
};
export type Draft = typeof initialDraft;
function json<T>(text: string, fallback: T): T {
  return text.trim() ? JSON.parse(text) : fallback;
}
function number(text: string, min: number, max: number) {
  if (!text.trim()) return undefined;
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || n > max) throw Error("Invalid numeric option / 数值超出范围");
  return n;
}
function labels(raw: string): Label[] {
  const a = json<Label[]>(raw, []);
  if (
    !Array.isArray(a) ||
    a.some((v) => typeof v?.key !== "string" || typeof v.value !== "string") ||
    new Set(a.map((v) => v.key)).size !== a.length
  )
    throw Error("Invalid labels / 标签数组无效");
  return a;
}
export function prepareDraft(d: Draft) {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(d.session)) throw Error("Invalid session ID / 会话 ID 无效");
  const argv = json<string[]>(d.argv, []);
  if (
    d.method !== "shell" &&
    (!Array.isArray(argv) || !argv.length || argv.some((v) => typeof v !== "string"))
  )
    throw Error("Expected argv array / 命令参数必须是数组");
  if (d.method === "shell" && (!d.shellId.trim() || !d.shellCommand.trim() || d.background))
    throw Error("Shell session and command required / 请指定 Shell 会话和命令");
  const sessionLabels = labels(d.sessionLabels);
  if (d.title) {
    const old = sessionLabels.find((v) => v.key === "title");
    if (old) old.value = d.title;
    else sessionLabels.push({ key: "title", value: d.title });
  }
  const callLabels = labels(d.labels),
    metadata = json<Record<string, string>>(d.metadata, {});
  if (
    !metadata ||
    Array.isArray(metadata) ||
    typeof metadata !== "object" ||
    Object.values(metadata).some((v) => typeof v !== "string")
  )
    throw Error("Invalid metadata / Metadata 必须是字符串映射");
  const environment: Json = { metadata };
  for (const [key, value] of Object.entries({
    manager_id: d.manager,
    runtime: d.runtime,
    host: d.host,
    credential_ref: d.credential,
    trust_ref: d.trust,
  }))
    if (value) environment[key] = value;
  if (d.template) environment.artifact = { kind: "template", ref: d.template };
  else if (d.image) environment.artifact = { kind: "image", ref: d.image };
  const resources: Json = {};
  for (const [key, value] of Object.entries({
    cpu: d.cpu,
    memory_gib: d.memory,
    disk_gib: d.disk,
  })) {
    const n = number(value, 0.01, 65536);
    if (n !== undefined) resources[key] = n;
  }
  if (Object.keys(resources).length) environment.resources = resources;
  const ttl = number(d.ttl, 1, 1440);
  if (ttl !== undefined) environment.ttl_minutes = ttl;
  const network = json<NetworkPolicy | undefined>(d.network, undefined);
  if (network) {
    if (
      !["inherit", "deny", "allowlist"].includes(network.mode) ||
      (network.mode === "allowlist" &&
        (!Array.isArray(network.hosts) || network.hosts.some((h) => typeof h !== "string")))
    )
      throw Error("Invalid network policy / 网络策略无效");
    environment.network = network;
  }
  const source = json<{ kind: string; source_id?: string; directory?: string } | undefined>(
    d.source,
    undefined,
  );
  if (source) {
    if (
      !["worktree", "git", "inPlace"].includes(source.kind) ||
      (source.kind === "inPlace" ? !source.directory : !source.source_id)
    )
      throw Error("Expected an uploaded source_id or inPlace directory / 请提供已上传的源码 ID 或原地目录");
    environment.workspace_source = source;
  }
  const outputs = json<{ path: string; required: boolean }[]>(d.outputs, []);
  if (
    !Array.isArray(outputs) ||
    outputs.some((v) => typeof v?.path !== "string" || typeof v?.required !== "boolean")
  )
    throw Error("Invalid outputs / 产物声明无效");
  const required = json<("workspace_diff" | "egress_destination")[]>(d.required, []);
  if (!Array.isArray(required) || required.some((v) => !["workspace_diff", "egress_destination"].includes(v)))
    throw Error("Invalid evidence requirements / 必需证据无效");
  const runTimeout = number(d.timeout, 1000, 86400000),
    queueTimeout = number(d.queue, 0, 120000),
    clientWait = number(d.clientWait, 0, 86400000);
  return {
    environment,
    argv,
    sessionLabels,
    callLabels,
    network,
    source,
    outputs,
    required,
    runTimeout,
    queueTimeout,
    clientWait,
  };
}
export function codeFor(
  d: Draft,
  p: Project,
  language: Language,
  baseURL: string,
  choice: string,
  selected?: Env,
  examples: { lifecycle?: boolean; metadata?: boolean; async?: boolean } = {},
) {
  const v = prepareDraft(d),
    l = language,
    str = (s: string) => quote(s, l);
  const entries: Array<[string, string]> = [];
  const raw = { ...v.environment };
  delete raw.metadata;
  delete raw.resources;
  delete raw.artifact;
  delete raw.workspace_source;
  delete raw.network;
  for (const [key, value] of Object.entries(raw))
    entries.push([key, typeof value === "string" ? str(value) : String(value)]);
  for (const [key, value] of Object.entries((v.environment.resources || {}) as Json))
    entries.push([key, String(value)]);
  if (d.template) entries.push(["template_id", str(d.template)]);
  else if (d.image) entries.push(["image", str(d.image)]);
  if (Object.keys(v.environment.metadata as object).length)
    entries.push(["metadata", metadataLiteral(v.environment.metadata as Record<string, string>, l)]);
  if (v.network) entries.push(["network", networkLiteral(v.network, l)]);
  if (v.source) {
    const s = v.source;
    const source =
      l === "Rust"
        ? s.kind === "inPlace"
          ? "WorkspaceSource::in_place(" + str(s.directory!) + ")"
          : "WorkspaceSource::uploaded(" + str(s.kind) + ", " + str(s.source_id!) + ")"
        : l === "Go"
          ? "sandbox.WorkspaceSource{Kind: " +
            str(s.kind) +
            (s.kind === "inPlace"
              ? ", Directory: " + str(s.directory!)
              : ", SourceID: " + str(s.source_id!)) +
            "}"
          : "{ " +
            str("kind") +
            ": " +
            str(s.kind) +
            ", " +
            str(s.kind === "inPlace" ? "directory" : "source_id") +
            ": " +
            str(s.kind === "inPlace" ? s.directory! : s.source_id!) +
            " }";
    entries.push(["workspace_source", source]);
  }
  const options = optionLiteral("Options", entries, l),
    workspace = choice !== "job";
  const method =
    d.runtime === "local"
      ? "attach_local"
      : d.runtime === "ssh"
        ? "attach_ssh"
        : ["windows", "firecracker"].includes(d.runtime)
          ? "create_vm"
          : "create_container";
  let open = "";
  if (workspace) {
    const id = selected?.sandbox_id;
    if (l === "Python")
      open = id
        ? "box = await session.connect(" + str(id) + ")"
        : "box = await session." + method + "(" + entries.map(([k, v]) => k + "=" + v).join(", ") + ")";
    else if (l === "Node.js")
      open = id
        ? "const box = await session.connect(" + str(id) + ");"
        : "const box = await session." + named(method, l) + "(" + options + ");";
    else if (l === "Go")
      open =
        (id
          ? "box, err := session.Connect(ctx, " + str(id) + ")"
          : "box, err := session." + named(method, l) + "(ctx, " + options + ")") +
        "\nif err != nil { return err }";
    else
      open = id
        ? "let workspace = session.connect(" + str(id) + ").await?;"
        : "let workspace = session." + method + "(" + options + ").await?;";
  }
  const q = {
    ...defaultRequest(p.id),
    language: l,
    session: d.session,
    backend: (selected?.runtime || d.runtime || p.config.default_runtime || "docker") as Backend,
    task: d.method === "shell" ? ("shell" as const) : ("inspect" as const),
    shellSessionId: d.shellId || undefined,
    shellCommand: d.shellCommand,
    shellCwd: d.cwd || undefined,
    needsDiff: false,
    sessionLabels: v.sessionLabels,
    labels: v.callLabels,
    background: d.background,
    outputs: v.outputs,
    requiredEvidence: v.required,
    runTimeoutMs: v.runTimeout,
    waitTimeoutMs: v.queueTimeout,
    network: v.network,
  };
  return renderExecutionSample(q, {
    workspace,
    endpoint: baseURL,
    open,
    environment: workspace ? "" : optionLiteral("SandboxSpec", entries, l),
    argv: v.argv.map(str).join(", "),
    clientWaitMs: v.clientWait,
    key: d.step ? str(d.step) : undefined,
    trace: d.trace ? str(d.trace) : undefined,
    lifecycleExample: workspace && examples.lifecycle,
    asyncExample: examples.async,
    metadataPatch: examples.metadata ? { team: "search" } : undefined,
    commentMetadataPatch: true,
    workingDirectory: d.cwd || undefined,
  });
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 150));
async function observe<T>(
  milliseconds: number,
  work: (signal: AbortSignal) => Promise<T>,
  describe: () => string,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired =
    milliseconds === 0
      ? Promise.reject(new Error(describe()))
      : new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(describe())), milliseconds);
        });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}
export async function readyWorkspace(
  api: LiveApi,
  project: string,
  environment: Json,
  name: string,
  key: string,
  accepted: (v: Env) => void,
) {
  const path = projectPath(project) + "/environments";
  let known = "";
  return observe(
    120000,
    async (signal) => {
      let env = await api.json<Env>(path, "POST", { name, environment }, key, undefined, signal);
      signal.throwIfAborted();
      known = env.sandbox_id;
      accepted(env);
      while (env.state === "provisioning") {
        await pause();
        env = await api.json<Env>(
          path + "/" + encodeURIComponent(env.sandbox_id),
          "GET",
          undefined,
          undefined,
          undefined,
          signal,
        );
        signal.throwIfAborted();
        accepted(env);
      }
      if (env.state !== "running") throw Error("Workspace unavailable / 工作区不可用 · " + env.sandbox_id);
      return env;
    },
    () => "Workspace readiness observation ended / 工作区就绪观察已结束 · " + known,
  );
}
function submission(d: Draft, environment: Json, v = prepareDraft(d)) {
  return {
    session_id: d.session,
    session_labels: v.sessionLabels,
    environment,
    call: {
      ...(d.method === "shell"
        ? {
            type: "shell.run",
            shell_session_id: d.shellId,
            command: d.shellCommand,
          }
        : { type: "exec", argv: v.argv }),
      labels: v.callLabels,
      background: d.background,
      ...(d.cwd ? { cwd: d.cwd } : {}),
    },
    outputs: v.outputs,
    required_evidence: v.required,
    run_timeout_ms: v.runTimeout,
    wait_timeout_ms: v.queueTimeout,
    network: v.network,
  };
}
export async function checkDraft(
  api: LiveApi,
  project: string,
  draft: Draft,
  environment: Json,
  signal: AbortSignal,
) {
  return api.json<{ admissible: boolean; would_queue: boolean }>(
    projectPath(project) + "/admission-checks",
    "POST",
    submission(draft, environment),
    requestKey(),
    draft.trace || undefined,
    signal,
  );
}
export async function executeDraft(
  api: LiveApi,
  p: string,
  d: Draft,
  environment: Json,
  accepted: (op: Operation) => void,
) {
  const v = prepareDraft(d),
    path = projectPath(p) + "/operations",
    step = d.step || requestKey();
  let known = "";
  return observe(
    v.clientWait ?? 30000,
    async (signal) => {
      const op = await api.json<Operation>(
        path,
        "POST",
        submission(d, environment, v),
        step,
        d.trace || undefined,
        signal,
      );
      signal.throwIfAborted();
      known = op.operation_id;
      accepted(op);
      for (;;) {
        const res = await api.raw(
          path + "/" + op.operation_id + "/result",
          "GET",
          undefined,
          undefined,
          undefined,
          signal,
        );
        if (res.status !== 202) return (await res.json()) as { id?: string | null };
        await pause();
      }
    },
    () =>
      "Client observation ended; reconcile the original request / 本地观察已结束，请核对原请求 · " + known,
  );
}

export async function createShell(api: LiveApi, project: string, box: string) {
  const path = projectPath(project) + "/environments/" + encodeURIComponent(box) + "/shell-sessions";
  let known = "";
  return observe(
    30000,
    async (signal) => {
      let shell = await api.json<{ session_id: string; state: string }>(
        path,
        "POST",
        { cwd: "/workspace" },
        requestKey(),
        undefined,
        signal,
      );
      known = shell.session_id;
      while (shell.state === "opening") {
        await pause();
        shell = await api.json(
          path + "/" + encodeURIComponent(known),
          "GET",
          undefined,
          undefined,
          undefined,
          signal,
        );
      }
      if (shell.state !== "open") throw Error("Shell session unavailable / Shell 会话不可用 · " + known);
      return known;
    },
    () => "Shell observation ended / Shell 会话观察已结束 · " + known,
  );
}
