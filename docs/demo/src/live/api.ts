export type Json = Record<string, unknown>;
export type Words = (zh: string, en: string) => string;
export interface ManagerGroup {
  id: string;
  name: string;
}
export interface Manager {
  group_id?: string | null;
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  online: boolean;
  revision: number;
  heartbeat: string | null;
  config: Json;
  report: {
    runtimes?: string[];
    capacity_key?: string;
    capabilities?: Record<string, boolean>;
    capacity?: Record<string, number>;
    nodes?: Array<{
      id: string;
      scope: string;
      sampled_at: string;
      name?: string;
      schedulable?: boolean;
      verified_runtimes?: string[];
      metrics: {
        sources?:Record<string,string>;
        cpu_percent?: number | null;
        memory_used_bytes?: number | null;
        memory_total_bytes?: number | null;
        disk?: { used_bytes: number; total_bytes: number } | null;
      };
    }>;
  };
}
export interface Project {
  total_sandboxes?: number;
  total_operations?: number;
  reserved_memory_gib?: number;
  reserved_disk_gib?: number;
  active_keys?: number;
  active_operations?: number;
  active_sandboxes?: number;
  reserved_cpu?: number;
  id: string;
  name: string;
  enabled: boolean;
  config: {
    owner?: string;
    description?: string;
    manager_ids?: string[];
    default_manager_id?: string;
    default_runtime?: string;
    image?: string;
    parallel?: number;
    required_evidence?: string[];
    [k: string]: unknown;
  };
}
export interface Env {
  initialization?:{state:string;steps:{index:number;command_id:string;receipt:Record<string,unknown>}[]};
  workspace_volume?:{id:string;read_only?:boolean};
  prewarm?:{config_id:string;claimed:boolean;claimed_at:string|null};
  network?: { mode?: string; hosts?: string[] };
  ready_at?: string | null;
  object_created_at?: string | null;
  one_shot?: boolean;
  artifact?: { kind: string; ref: string };
  workspace_source?: { kind: string; source_id?: string; directory?: string };
  sandbox_id: string;
  name: string;
  project_id: string;
  state: string;
  runtime: string;
  origin: string;
  manager_id: string;
  node_id: string | null;
  backend_instance_id: string | null;
  expires_at: string;
  metadata: Record<string, string>;
  release: Receipt | null;
  resources: Record<string, number>;
}
export interface Receipt {
  state: string;
  requested_at: string;
  confirmed_at: string | null;
  pending_operations: string[];
  cancelled_queue: string[];
  reason: string | null;
  command_stop_confirmed: boolean;
}
export interface Label {
  key: string;
  value: string;
}
export interface Operation {
  timings?: { total_ms: number | null; phases: { name: string; state: string; started_at: string | null; ended_at: string | null; duration_ms: number | null; clock_domain: string; reused?: boolean }[] };
  sdk?: string | null;
  operation_id: string;
  attempt_id?: string;
  project_id: string;
  session_id: string;
  sandbox_id: string;
  operation_name: string;
  labels: Label[];
  session_labels: Label[];
  accepted_at?: string;
  enqueued_at?: string;
  state?: string;
  execution?: {
    state: string;
    exit_code: number | null;
    duration_ms: number | null;
    receipt_source: string;
    remote_exit_confirmed: boolean;
    confirmed_at?: string | null;
    started_at?: string | null;
    ended_at?: string | null;
  };
  evidence?: { state: string; delivery_state?: string; coverage_state?: string; coverage_gaps?: { source: string; reason: string }[]; streams: Json[] };
  trace?: Json;
  placement?: {
    manager_id: string;
    node_id?: string;
    backend_instance_id?: string;
    object_created_at?: string | null;
    ready_at?: string | null;
  };
  release?: Json;
  concurrent_command_ids?: string[];
}
export interface Evidence {
  kind: string;
  summary: string;
  path?: string;
  source: string;
  source_seq: number;
  before?: string | null;
  after?: string | null;
  before_sha256?: string;
  after_sha256?: string;
  stderr?: string;
  occurred_at: string;
  capture_method?: "file_api" | "workspace_snapshot";
}
export interface Output {
  output_id: string;
  path: string;
  required: boolean;
  status: string;
  sha256: string | null;
  size_bytes: number | null;
  reason_code: string | null;
}
export interface Template {
  source_environment?: string | null;
  id: string;
  project: string;
  name: string;
  version: number;
  kind: string;
  spec: Json;
  created: string;
}
export interface Rejection {
  request_id: string;
  project_id: string;
  session_id: string;
  operation_name: string;
  received_at: string;
  reason_code: string;
  session_labels: Label[];
  labels: Label[];
  idempotency_key: string;
}
export interface Inventory {
  data_labels?:Label[];
  list_ids?: string[];
  reservations?: Record<string,Record<string,number>>;
  page?: { total: number; perPage: number; page: number; pages: number; start: number; end: number; keys?: string[]; loading?:boolean } | null;
  stats?: Record<string, number | null>;
  rejections: Rejection[];
  groups: ManagerGroup[];
  projects: Project[];
  managers: Manager[];
  envs: Env[];
  ops: Operation[];
  sessions: { project: string; id: string; labels: Label[]; touched: string; operation_count?: number }[];
  templates: Template[];
}
export const empty: Inventory = {
  groups: [],
  rejections: [],
  projects: [],
  managers: [],
  envs: [],
  ops: [],
  sessions: [],
  templates: [],
};
export interface ConsoleSession {
  username: string;
  expires_at: string;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export class LiveApi {
  constructor(
    public token: string,
    public lang: string,
    public root = "/api/v1",
  ) {}
  async raw(
    path: string,
    method = "GET",
    body?: unknown,
    key?: string,
    trace?: string,
    signal?: AbortSignal,
  ) {
    const res = await fetch(this.root.replace(/\/$/, "") + path, {
      method,
      signal,
      redirect: "error",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        ...(this.token && { Authorization: "Bearer " + this.token }),
        "X-ASB-Console": "1",
        "X-AgentSandbox-SDK": "Console",
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }),
        ...(trace && { traceparent: trace }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const v = await res.json().catch(() => ({}));
      throw new ApiError(
        res.status,
        v.code || "RequestFailed",
        v.message?.[this.lang] || v.code || String(res.status),
      );
    }
    return res;
  }
  session(signal?: AbortSignal) {
    return this.json<ConsoleSession>("/auth/session", "GET", undefined, undefined, undefined, signal);
  }
  login(username: string, password: string) {
    return this.json<ConsoleSession>("/auth/session", "POST", { username, password });
  }
  async logout() {
    await this.raw("/auth/session", "DELETE");
  }
  async json<T>(
    path: string,
    method = "GET",
    body?: unknown,
    key?: string,
    trace?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    return (await this.raw(path, method, body, key, trace, signal)).json();
  }
  async list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const url = cursor
        ? path + (path.includes("?") ? "&" : "?") + "cursor=" + encodeURIComponent(cursor)
        : path;
      const page: { items: T[]; next_cursor?: string | null } = await this.json(url);
      items.push(...page.items);
      cursor = page.next_cursor ?? null;
    } while (cursor);
    return items;
  }
  async load(view = "overview", scope = "", tab = "", params: Record<string,string> = {}, record = "", signal?:AbortSignal): Promise<Inventory> {
    const query=new URLSearchParams({...params,view,project:scope,tab,record});
    return this.json<Inventory>("/admin/console-data?"+query,"GET",undefined,undefined,undefined,signal);
  }

}
export const projectPath = (id: string) => "/projects/" + encodeURIComponent(id);
export const envPath = (v: Env) =>
  projectPath(v.project_id) + "/environments/" + encodeURIComponent(v.sandbox_id);
export const stamp = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : "—");
export const pretty = (v: unknown) => JSON.stringify(v, null, 2);
export const gib = (v: number | null | undefined) => (v == null ? "—" : (v / 1073741824).toFixed(2) + " GiB");
export const title = (op: Operation) =>
  op.session_labels?.find((v) => v.key === "title")?.value || op.session_id;
export function phase(s: string, t: Words) {
  const names: Record<string, [string, string]> = {
    running: ["运行中", "Running"],
    creating:["创建中","Creating"],deleting:["删除中","Deleting"],deleted:["已删除","Deleted"],
    offline: ["离线", "Offline"],
    draft: ["待验证", "Pending verification"],
    disabled: ["已停用", "Disabled"],
    verified: ["已验证", "Verified"],
    succeeded: ["成功", "Succeeded"],
    failed: ["失败", "Failed"],
    error: ["调用错误", "Invocation error"],
    cancelled: ["已取消", "Cancelled"],
    terminated: ["已释放", "Released"],
    draining: ["回收中", "Draining"],
    provisioning: ["准备中", "Provisioning"],
    rejected: ["准入拒绝", "Rejected"],
    unknown: ["待核对", "Unconfirmed"],
    waiting: ["排队中", "Queued"],
    pending: ["待确认", "Pending"],
    ready: ["就绪", "Ready"],
    staged: ["已暂存", "Staged"],
    missing: ["缺失", "Missing"],
    complete: ["齐全", "Complete"],
    partial: ["有缺口", "Partial"],
    confirmed: ["已确认", "Confirmed"],
    paused: ["已暂停", "Paused"],
    timedOut: ["排队超时", "Queue timed out"],
    blocked: ["已阻塞", "Blocked"],
    conflict: ["冲突", "Conflict"],
    gap: ["序列缺口", "Sequence gap"],
  };
  return names[s] ? t(...names[s]) : s;
}

export function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
}
