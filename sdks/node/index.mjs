import {runtimeClient,runtimeSession,runtimeBox} from "./runtime.mjs";
import { FileTools } from "./filesystem.mjs";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { capture } from "./source.mjs";
export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export class ClientWaitTimeout extends Error {
  constructor(known = {}) {
    super("Local observation timed out / 本地观察超时");
    Object.assign(this, known);
  }
}
const enc = encodeURIComponent;
const camel = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const decode = (v) =>
  Array.isArray(v)
    ? v.map(decode)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v).map(([k, x]) => [
            camel(k),
            ["metadata", "sandbox_metadata", "envs", "headers", "spec"].includes(k) ? x : decode(x),
          ]),
        )
      : v;
function checkOptions(value,allowed) {
  for(const key of Object.keys(value)) if(!allowed.includes(key)) throw new ApiError("UnsupportedOption","Unsupported option / 不支持的选项: "+key);
}
function environment(o = {}, runtime = o.runtime) {
  checkOptions(o,["name","managerId","runtime","nodeId","image","templateId","cpu","memoryGib","diskGib","ttlMinutes","host","credentialRef","trustRef","metadata","envs","network","workspaceSource","idempotencyKey","useProjectDefaults","readyTimeoutMs","initialization","workspaceVolume"]);
  if(o.initialization)checkOptions(o.initialization,["commands","timeoutMs"]);
  if(o.workspaceVolume)checkOptions(o.workspaceVolume,["id","readOnly"]);
  const v = {
    mode: runtime
      ? ["ssh", "local"].includes(runtime)
        ? "attach"
        : "create"
      : undefined,
    runtime,
    manager_id: o.managerId,
    node_id: o.nodeId,
    ttl_minutes: o.ttlMinutes,
    metadata: o.metadata,
    envs: o.envs,
    workspace_source: o.workspaceSource,
    workspace_volume:o.workspaceVolume&&{id:o.workspaceVolume.id,read_only:o.workspaceVolume.readOnly||false},
    initialization:o.initialization&&{commands:o.initialization.commands,timeout_ms:o.initialization.timeoutMs??300000},
    host: o.host,
    credential_ref: o.credentialRef,
    trust_ref: o.trustRef,
    network: o.network,
  };
  if (o.image || o.templateId)
    v.artifact = {
      kind: o.templateId ? "template" : "image",
      ref: o.templateId || o.image,
    };
  if ([o.cpu, o.memoryGib, o.diskGib].some((n) => n !== undefined))
    v.resources = {
      cpu: o.cpu,
      memory_gib: o.memoryGib,
      disk_gib: o.diskGib,
    };
  return v;
}
function argvCall(cmd) {
  return typeof cmd === "string"
    ? { type: "exec", command: cmd }
    : { type: "exec", argv: cmd };
}
async function until(read, accept, ms, known = {}) {
  const end = ms === undefined ? Infinity : performance.now() + ms;
  let snapshot = known.snapshot;
  for (;;) {
    const remaining = end - performance.now();
    if (remaining <= 0) throw new ClientWaitTimeout({ ...known, snapshot });
    const v =
      ms === undefined
        ? await read()
        : await bounded(read, Math.max(0, Math.ceil(remaining)), {
            ...known,
            snapshot,
          });
    snapshot = v;
    if (accept(v)) return v;
    await sleep(Math.min(150, Math.max(0, end - performance.now())));
  }
}
async function bounded(fn, ms, known) {
  if (ms === undefined) return fn();
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 2147483647)
    throw new RangeError("Invalid clientWaitTimeoutMs");
  let timer;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new ClientWaitTimeout({ ...known })),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export class SandboxClient {
  constructor({ baseUrl, projectId, token }) {
    const u = new URL(baseUrl);
    if (
      !["http:", "https:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash
    )
      throw Error("Invalid private Server URL");
    this.root = u.href.replace(/\/$/, "") + "/projects/" + enc(projectId);
    this.token = token;
    runtimeClient(this);
    this.receipts = { byKey: (key) => this.byKey(key) };
    this.sessions = {
      timeline: (id,options={}) => this.json("GET", "/sessions/" + enc(id) + "/timeline?"+new URLSearchParams(options)),
    };
  }
  listEnvironments(filters={}) {const query=new URLSearchParams(Object.entries(filters).map(([k,v])=>[k,typeof v==="object"?JSON.stringify(v):String(v)]));return this.json("GET","/environments?"+query);}
  listTemplates(filters={}) {return this.json("GET","/templates?"+new URLSearchParams(filters));}
  getTemplate(id) {return this.json("GET","/templates/"+enc(id));}
  publishTemplate(name,spec) {return this.json("POST","/templates",{name,spec});}
  deleteTemplate(id) {return this.json("DELETE","/templates/"+enc(id));}
  async request(method, path, body, opts = {}) {
    const r = await fetch(this.root + path, {
      method,
      redirect: "error",
      signal: opts.signal || AbortSignal.timeout(60000),
      headers: {
        Authorization: "Bearer " + this.token,
        "X-AgentSandbox-SDK": "Node.js",
        "Content-Type": "application/json",
        ...(opts.key && { "Idempotency-Key": opts.key }),
        ...(opts.trace && { traceparent: opts.trace }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw new ApiError(
        e.code || "TransportError",
        e.message?.en || r.statusText,
        r.status,
      );
    }
    return r;
  }
  async json(method, path, body, opts) {
    return decode(await (await this.request(method, path, body, opts)).json());
  }
  session(id, { labels } = {}) {
    return new Session(this, id, labels);
  }
  byKey(key) {
    return this.json("GET", "/operation-receipts/by-key?key=" + enc(key));
  }
  async getRelease(id) {
    return (await this.json("GET", "/environments/" + enc(id))).release;
  }
}
class Session {
  constructor(client, id, labels) {
    this.client = client;
    this.id = id;
    this.labels = labels;
    runtimeSession(this,id=>new Box(this,id));
  }
  async prepare(env) {
    const s = env.workspace_source;
    if (s && ["git", "worktree"].includes(s.kind) && !s.source_id) {
      const manifest = await capture(s);
      const r = await this.client.json("POST", "/workspace-sources", {
        session_id: this.id,
        ...manifest,
      });
      env = {
        ...env,
        workspace_source: { kind: s.kind, source_id: r.sourceId },
      };
    }
    return env;
  }
  async open(v, o) {
    const env = await this.prepare(v);
    const c = this.client;
    const result = await c.json(
      "POST",
      "/environments",
      { name: o?.name || this.id, environment: env,session_id:this.id,session_labels:this.labels },
      { key: o?.idempotencyKey || randomUUID() },
    );
    const ready = await until(
      () => c.json("GET", "/environments/" + enc(result.sandboxId)),
      (x) => x.state !== "provisioning",
      o?.readyTimeoutMs??120000,
      { sandboxId: result.sandboxId },
    );
    if (ready.state !== "running")
      throw new ApiError(
        ready.failure?.code || "EnvironmentUnavailable",
        ready.failure?.cause || ready.state,
      );
    return new Box(this, ready.sandboxId);
  }
  createContainer(o = {}) {
    return this.open(environment(o), o);
  }
  createVm(o = {}) {
    return this.open(environment(o, o.runtime || "firecracker"), o);
  }
  createFromTemplate(o = {}) {
    return this.open(environment(o), o);
  }
  attachLocal(o = {}) {
    return this.open(environment(o, "local"), o);
  }
  attachSsh(o = {}) {
    return this.open(environment(o, "ssh"), o);
  }
  async connect(id) {
    const e = await this.client.json("GET", "/environments/" + enc(id));
    if (!["running","paused"].includes(e.state))
      throw new ApiError("EnvironmentUnavailable", e.state);
    return new Box(this, id);
  }
  async runOnce(argv, { environment: o, opts } = {}) {
    return this.run(await this.prepare(environment(o)), argvCall(argv), opts);
  }
  async submit(env, call, o = {}) {
    checkOptions(o,["background","timeoutMs","queueTimeoutMs","clientWaitTimeoutMs","labels","outputs","requiredEvidence","network","workingDirectory","envs","idempotencyKey","traceparent"]);
    const body = {
      session_id: this.id,
      session_labels: this.labels,
      environment: env,
      call: {
        ...call,
        background: o.background,
        labels: o.labels,
        cwd: o.workingDirectory,
        envs: o.envs,
      },
      outputs: o.outputs,
      run_timeout_ms: o.timeoutMs,
      wait_timeout_ms: o.queueTimeoutMs,
      network: o.network,
      required_evidence: o.requiredEvidence,
    };
    const r = await this.client.json("POST", "/operations", body, {
      key: o.idempotencyKey || randomUUID(),
      trace: o.traceparent,
    });
    return new Pending(this.client, r.sandboxId, r.operationId);
  }
  async run(env, call, o = {}) {
    const known = { sandboxId: env.sandbox_id };
    const abort = new AbortController();
    try {
      return await bounded(
        async () => {
          const pending = await this.submit(env, call, o);
          known.operationId = pending.id;
          known.sandboxId = pending.sandboxId;
          return pending.wait(abort.signal);
        },
        o.clientWaitTimeoutMs,
        known,
      );
    } finally {
      abort.abort();
    }
  }
}
class Pending {
  constructor(c, box, id) {
    this.c = c;
    this.id = id;
    this.sandboxId = box;
  }
  async *output({ cursor = 0, signal } = {}) {
    const res = await fetch(
      this.c.root + "/operations/" + enc(this.id) + "/output",
      {
        signal,
        redirect: "error",
        headers: {
          Authorization: "Bearer " + this.c.token,
          "Last-Event-ID": String(cursor),
        },
      },
    );
    if (!res.ok)
      throw new ApiError("TransportError", res.statusText, res.status);
    let pending = "",
      event = "message";
    const decode = new TextDecoder();
    for await (const chunk of res.body) {
      pending += decode.decode(chunk, { stream: true });
      let split;
      while ((split = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, split).trimEnd();
        pending = pending.slice(split + 1);
        if (line.startsWith("event:")) event = line.slice(6).trim();
        if (line.startsWith("data:")) {
          yield { event, data: JSON.parse(line.slice(5)) };
          if (event === "end") return;
        }
      }
    }
    throw new ApiError("TransportError", "Output stream ended before receipt");
  }
  async wait(signal) {
    for (;;) {
      const r = await this.c.request(
        "GET",
        "/operations/" + enc(this.id) + "/result",
        undefined,
        { signal },
      );
      const v = decode(await r.json());
      if (r.status !== 202)
        return { ...v, outputs: new Outputs(this.c, this.id) };
      await sleep(150, undefined, { signal });
    }
  }
}
class Outputs {
  constructor(c, id) {
    this.c = c;
    this.path = "/operations/" + enc(id) + "/outputs";
  }
  async list() {
    const v = await this.c.json("GET", this.path);
    return {
      state: v.status,
      settled: v.items.every((f) => !["staged", "pending"].includes(f.status)),
      files: v.items.map((f) => ({
        path: f.path,
        required: f.required,
        status: f.status,
        reason: f.reasonCode,
        size: f.sizeBytes,
        sha256: f.sha256,
      })),
    };
  }
  wait({ clientWaitTimeoutMs = 30000 } = {}) {
    return until(
      () => this.list(),
      (r) => r.settled,
      clientWaitTimeoutMs,
    );
  }
  async download(path) {
    const f = (await this.c.json("GET", this.path)).items.find(
      (f) => f.path === path,
    );
    if (!f) throw new ApiError("InvalidPath", "Undeclared output");
    if (f.status !== "ready") return { ...f, downloadStatus: "unavailable" };
    try {
      const bytes = Buffer.from(
        await (
          await this.c.request(
            "GET",
            this.path + "/" + enc(f.outputId) + "/content",
          )
        ).arrayBuffer(),
      );
      if (
        bytes.length !== f.sizeBytes ||
        createHash("sha256").update(bytes).digest("hex") !== f.sha256
      )
        throw new ApiError("IntegrityError", "Checksum mismatch");
      return { ...f, bytes, downloadStatus: "downloaded" };
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      return {
        ...f,
        reason: e.code || "TransportError",
        downloadStatus: "failed",
      };
    }
  }
}
class Box {
  constructor(s, id) {
    this.session = s;
    this.c = s.client;
    this.id = id;
    this.path = "/environments/" + enc(id);
    this.closed = false;
    const connected = () => {
      if (this.closed)
        throw new ApiError("ClientClosed", "The workspace client has closed");
      return { mode: "connect", sandbox_id: id };
    };
    const cmd = (id) => {
      connected();
      return this.path + "/commands/" + enc(id);
    };
    this.commands = {
      run: (argv, o) => s.run(connected(), argvCall(argv), o),
      submit: (argv, o) => s.submit(connected(), argvCall(argv), o),
      runInSession: (shell, command, o) =>
        s.run(
          connected(),
          { type: "shell.run", shell_session_id: shell, command },
          o,
        ),
      createSession: async ({ workingDirectory = "/workspace" } = {}) => {
        connected();
        const p = this.path + "/shell-sessions";
        const r = await this.c.json("POST", p, { cwd: workingDirectory });
        const sh = await until(
          () => this.c.json("GET", p + "/" + enc(r.sessionId)),
          (v) => v.state !== "opening",
          30000,
        );
        if (sh.state !== "open")
          throw new ApiError("ShellUnavailable", sh.state);
        return r.sessionId;
      },
      deleteSession: (id) =>
        this.c.json("DELETE", this.path + "/shell-sessions/" + enc(id)),
      getCommandStatus: (id) => this.c.json("GET", cmd(id) + "/status"),
      interrupt: (id) => this.c.json("POST", cmd(id) + "/interrupt", {}),
      getBackgroundCommandLogs: async (id, { cursor = 0 } = {}) => {
        const r = await this.c.request(
          "GET",
          cmd(id) + "/logs?cursor=" + cursor,
        );
        return {
          content: await r.text(),
          cursor: Number(r.headers.get("execd-commands-tail-cursor")),
          hasMore: r.headers.get("x-command-has-more") === "true",
        };
      },
    };
    runtimeBox(this,ApiError);
    this.files = new FileTools(s, connected, ApiError);
  }

  async getEndpoint(port) {
    if (this.closed) throw new ApiError("ClientClosed","Client closed");
    const value=await this.c.json("GET",this.path+"/endpoints/"+port);
    if(value.transport==="stream")return this.openChannel({port});
    return {...value,url:this.c.root+this.path+"/services/"+port,headers:{Authorization:"Bearer "+this.c.token,"X-ASB-Session-ID":this.session.id}};
  }
  async requestService(port,{method="GET",path="/",headers={},body=Buffer.alloc(0),timeoutMs=10000,opts={}}={}) {
    if (this.closed) throw new ApiError("ClientClosed","Client closed");
    const result=await this.session.run({mode:"connect",sandbox_id:this.id},{type:"http.request",http:{port,method:method.toUpperCase(),path,headers,body_base64:Buffer.from(body).toString("base64"),timeout_ms:timeoutMs}},opts);
    return {...result.http,operationId:result.operationId,body:Buffer.from(result.http.bodyBase64,"base64")};
  }
  listLifecycleTasks(options={}) {if(this.closed)throw new ApiError("ClientClosed","Client closed");return this.c.json("GET",this.path+"/lifecycle-tasks?"+new URLSearchParams(options));}
  async getInfo() {
    if (this.closed) throw new ApiError("ClientClosed", "Client closed");
    return this.c.json("GET", this.path);
  }
  async getCapabilities() { const info = await this.getInfo(); return this.c.json("GET", "/managers/" + enc(info.managerId) + "/capabilities"); }
  getMetrics() { if (this.closed) throw new ApiError("ClientClosed", "Client closed"); return this.c.json("GET", this.path + "/metrics"); }
  renew(durationMs = 1800000) {
    if (this.closed) throw new ApiError("ClientClosed", "Client closed");
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs % 60000) throw new TypeError("Renewal must use whole minutes / 续租应使用整分钟");
    return this.c.json("POST", this.path + "/renew", { minutes: durationMs / 60000 });
  }
  async lifecycle(action, options = {}) {
    if (this.closed) throw new ApiError("ClientClosed", "Client closed");
    const r = await this.c.json("POST", this.path + "/lifecycle/" + action, {session_id:this.session.id,session_labels:this.session.labels,...options});
    const get = () => this.c.json("GET", "/lifecycle-tasks/" + enc(r.taskId));
    return { ...r, get, wait: async ({ clientWaitTimeoutMs = 30000 } = {}) => {
      const v = await until(get, (v) => ["succeeded", "failed", "cancelled"].includes(v.state), clientWaitTimeoutMs);
      if (v.state !== "succeeded") throw new ApiError("LifecycleFailed", JSON.stringify(v.result));
      return v;
    }};
  }
  pause() { return this.lifecycle("pause"); }
  resume() { return this.lifecycle("resume"); }
  createSnapshot(name,options={}) { return this.lifecycle("snapshot", {...options,session_id:this.session.id,session_labels:this.session.labels,...(name?{name}:{})}); }
  patchMetadata(map) {
    if (this.closed) throw new ApiError("ClientClosed", "Client closed");
    return this.c.json("PATCH", this.path + "/metadata", map);
  }
  close() {
    this.closed = true;
  }
  getRelease() {
    return this.c.getRelease(this.id);
  }
  async kill() {
    const receipt = await this.c.json("DELETE", this.path);
    return {
      ...receipt,
      wait: ({ clientWaitTimeoutMs = 30000 } = {}) =>
        receipt.state === "confirmed"
          ? Promise.resolve(receipt)
          : until(
              () => this.getRelease(),
              (r) => r.state === "confirmed",
              clientWaitTimeoutMs,
            ),
    };
  }
  async destroy() {
    try {
      return await this.kill();
    } finally {
      this.close();
    }
  }
}
