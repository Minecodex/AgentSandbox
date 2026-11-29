import type { ProjectRecord, Request, Run, Store } from "./model";
import { defaultRequest, languages, tasks, workspaceNote } from "./model";
import { exampleWorktree } from "./workspace-source";
import { retentionWindow, sessionRetentionMs } from "./session-retention";
import { validSshTarget } from "./infrastructure";
import type { Route } from "./context";
import {
  initialTarget,
  inlineSpec,
  instanceSpec,
  modeFor,
  projectSpec,
  type OpenMode,
  type Source,
} from "./sdk-target";

export type Lifetime = "workspace" | "job";
export interface Draft {
  restored?: boolean;
  previousUnavailable?: boolean;
  savedAt?: number;
  request: Request;
  mode: OpenMode;
  source: Source;
  lifetime: Lifetime;
  workspaceKey: string;
  automaticKey: string;
  explicitKey: string;
  advanced: boolean;
  taskChosen: boolean;
  clientWaitSeconds?: string;
}
export interface ActiveHandle {
  id: string;
  session: string;
  language: Request["language"];
  nextTask?: Request["task"];
  unavailable?: boolean;
}
const cache = new Map<string, string>();
const storagePrefix = "sandbox-sdk-v2:";
const draftExpiries = new Map<string, number>();
const handleProjects = new Set<string>();
let indexed = false;
const unavailable: ActiveHandle = { id: "", session: "", language: "Python", unavailable: true };
function record<T>(kind: string, project: string): T | undefined {
  const k = storagePrefix + kind + ":" + project;
  try {
    let value = cache.get(k);
    try {
      value = sessionStorage.getItem(k) ?? value;
    } catch {
      /* File previews can be memory-only. */
    }
    const item = value ? JSON.parse(value) : undefined;
    return item?.project === project && item.version === 1 ? item.value : undefined;
  } catch {
    return undefined;
  }
}
function write(kind: string, project: string, value: unknown) {
  const k = storagePrefix + kind + ":" + project,
    json = JSON.stringify({ version: 1, project, value });
  cache.set(k, json);
  try {
    sessionStorage.setItem(k, json);
  } catch {
    /* The current tab can still restore this navigation. */
  }
}
function forget(kind: string, project: string) {
  const k = storagePrefix + kind + ":" + project;
  if (kind === "authorization") draftExpiries.delete(project);
  if (kind === "handle") handleProjects.delete(project);
  cache.delete(k);
  try {
    sessionStorage.removeItem(k);
  } catch {
    /* Optional browser storage. */
  }
}
export function rememberHandle(project: string, value: ActiveHandle) {
  handleProjects.add(project);
  write("handle", project, value);
}
export const forgetHandle = (project: string) => forget("handle", project);
export const clearReturnDraft = (project: string) => forget("authorization", project);
export function activeHandle(store: Store, profile: ProjectRecord) {
  const chosen = record<ActiveHandle>("handle", profile.id);
  if (chosen?.unavailable) return unavailable;
  if (!chosen?.id || typeof chosen.session !== "string") return undefined;
  const box = store.instances.find((i) => i.id === chosen.id && i.project === profile.id);
  const period = retentionWindow(store, profile.id, chosen.session);
  if (
    box &&
    box.phase !== "terminated" &&
    box.expires > store.clock &&
    (period.active || (period.expiresAt !== null && store.clock < period.expiresAt))
  )
    return chosen;
  // Retain only an unbound UI state. Returning to this tab must never silently create a replacement.
  rememberHandle(profile.id, unavailable);
  return unavailable;
}
export function saveReturnDraft(project: string, draft: Draft, savedAt: number) {
  const request: Request = { ...draft.request, preparedWrite: undefined };
  // Keep reference-only SSH drafts; never persist pasted credential material.
  if (request.connection && !validSshTarget(request.connection)) {
    const safe = { host: "example.invalid", credentialRef: "vault/demo", trustRef: "trust/demo" };
    const c = request.connection;
    request.connection = {
      host: validSshTarget({ ...safe, host: c.host }) ? c.host : "",
      credentialRef: validSshTarget({ ...safe, credentialRef: c.credentialRef }) ? c.credentialRef : "",
      trustRef: validSshTarget({ ...safe, trustRef: c.trustRef }) ? c.trustRef : "",
    };
  }
  draftExpiries.set(project, savedAt + sessionRetentionMs);
  write("authorization", project, { ...draft, savedAt, request });
}

export function pruneSdkClientState(store: Store) {
  if (!indexed) {
    indexed = true;
    try {
      for (const key of Object.keys(sessionStorage)) {
        const prefix = storagePrefix + "authorization:";
        if (key.startsWith(prefix)) {
          const project = key.slice(prefix.length),
            d = record<Draft>("authorization", project);
          draftExpiries.set(
            project,
            typeof d?.savedAt === "number" && Number.isFinite(d.savedAt)
              ? d.savedAt + sessionRetentionMs
              : 0,
          );
        } else if (key.startsWith(storagePrefix + "handle:")) {
          handleProjects.add(key.slice((storagePrefix + "handle:").length));
        }
      }
    } catch {
      /* In-memory drafts are indexed at write time. */
    }
  }
  for (const [project, expires] of draftExpiries) if (store.clock >= expires) clearReturnDraft(project);
  for (const id of handleProjects) {
    const p = store.projects.find((project) => project.id === id);
    if (p) activeHandle(store, p);
    else forgetHandle(id);
  }
}
function validGrantDraft(store: Store, p: ProjectRecord) {
  const d = record<Draft>("authorization", p.id);
  if (
    d &&
    (typeof d.savedAt !== "number" ||
      !Number.isFinite(d.savedAt) ||
      store.clock >= d.savedAt + sessionRetentionMs)
  ) {
    clearReturnDraft(p.id);
    return undefined;
  }
  if (!d || d.request?.project !== p.id || !d.automaticKey || !d.workspaceKey) return undefined;
  return d;
}
function ordinaryRoute(route: Route){
  return !route.id && !route.params.replay &&
    !Object.keys(route.params).some(k=>!["project","receiptProject","tab","resumeDraft"].includes(k));
}

// A reader can keep its receipt filters through cleanup. Returning to an expired execution form
// also discards its mounted React state, even when its local storage entry was already removed.
export function invalidatedSdkForm(store:Store,p:ProjectRecord,route:Route){
  if(route.params.tab==="receipts" || route.params.replay)return false;
  if(route.params.resumeDraft==="1" && !validGrantDraft(store,p))return true;
  return ordinaryRoute(route) && Boolean(activeHandle(store,p)?.unavailable);
}
function restoredDraft(store: Store, p: ProjectRecord) {
  const d=validGrantDraft(store,p);
  if(!d)return undefined;
  let request = { ...d.request },
    mode = d.mode;
  if (!request.instance && d.source === "defaults") {
    request = { ...request, ...projectSpec(p), needsDiff: d.request.needsDiff };
    mode = modeFor(request.backend);
  } else if (!request.instance && !request.managerId) {
    request.managerId = inlineSpec(store, p, request.backend).managerId;
  }
  if (!p.keys.some((k) => k.id === request.credential && k.active))
    request.credential = p.keys.find((k) => k.active)?.id ?? "";
  return { ...d, mode, request, restored: true };
}
export function startingDraft(store: Store, p: ProjectRecord, route: Route, retry: Run | undefined) {
  const params = route.params;
  const build = params.workflow === "source-build";
  const service = ["background-command", "background-service"].includes(params.workflow);
  const shell = params.workflow === "persistent-shell";
  const returning = params.resumeDraft === "1" && !retry;
  if (returning) {
    const saved = restoredDraft(store, p);
    if (saved) return saved;
  }
  const ordinary = !retry && ordinaryRoute(route);
  const active = ordinary && !returning ? activeHandle(store, p) : undefined;
  const previousUnavailable = returning || Boolean(active?.unavailable);
  const initial = previousUnavailable
    ? { mode: "connect" as const, source: "override" as const, spec: instanceSpec(store, p, "") }
    : initialTarget(store, p, active ? { ...route, params: { ...params, instance: active.id } } : route);
  const reusable =
    service || (shell && params.lifetime !== "job") || params.background === "true" || params.lifetime === "workspace" ||
    (params.lifetime !== "job" &&
      !["create", "attach"].includes(params.mode) &&
      (!params.scenario || params.scenario === "normal" || params.scenario === "captureUnavailable"));
  const lifetime: Lifetime = retry
    ? retry.request.instance
      ? "workspace"
      : "job"
    : initial.mode === "connect" || reusable
      ? "workspace"
      : "job";
  const mode: OpenMode = retry
    ? retry.request.instance
      ? "connect"
      : modeFor(retry.request.backend)
    : initial.mode;
  const scenario = asScenario(params.scenario) ?? "normal";
  const wanted = tasks.find(
    (task) =>
      task === (params.task ?? (build ? "package" : service ? "serve" : shell ? "shell" : undefined)) &&
      (task !== "write" || initial.spec.instance || lifetime === "workspace"),
  );
  const selected = store.instances.find((i) => i.id === initial.spec.instance && i.project === p.id);
  const request: Request = retry
    ? {
        ...structuredClone(retry.request),
        credential:
          p.keys.find((k) => k.active && k.id === retry.request.credential)?.id ??
          p.keys.find((k) => k.active)?.id ??
          "",
        preparedWrite: undefined,
      }
    : {
        ...defaultRequest(p.id),
        ...initial.spec,
        ...(build && !initial.spec.instance ? { workspaceSource: exampleWorktree() } : {}),
        ...(build ? { outputs: [{ path: "dist/app.zip", required: true }] } : {}),
        ...(params.runTimeoutMs !== undefined
          ? { runTimeoutMs: /^\d+$/.test(params.runTimeoutMs) ? Number(params.runTimeoutMs) : -1 }
          : build
            ? { runTimeoutMs: 120000 }
            : {}),
        session: params.session ?? (active?.session || "sess-sdk-01"),
        language: languages.find((v) => v === params.language) ?? active?.language ?? "Python",
        needsDiff: false,
        requiredEvidence: [],
        ...(lifetime === "workspace" && params.waitTimeoutMs !== undefined
          ? { waitTimeoutMs: /^\d+$/.test(params.waitTimeoutMs) ? Number(params.waitTimeoutMs) : -1 }
          : {}),
        traceparent: params.traceparent || undefined,
        scenario,
        sessionLabels: undefined,
        labels: [],
        credential: p.keys.find((k) => k.active)?.id ?? "",
        ...(wanted === "serve" ? { service: defaultService(), background: true } : {}),
        ...(params.background === "true" && wanted !== "shell" && wanted !== "write" && wanted !== "probeService" ? { background: true } : {}),
        ...(wanted === "shell" ? { shellSessionId: params.shell ?? params.shellSessionId, shellCommand: 'echo "$DEMO"; pwd' } : {}),
        ...(wanted === "probeService" ? {
          serviceId: params.serviceId,
          servicePort: params.port === undefined ? undefined : Number(params.port),
          servicePath: params.path,
        } : {}),
        task:
          wanted ??
          (scenario === "recovery" ||
          (scenario === "captureUnavailable" && initial.spec.backend !== "ssh")
            ? "append"
            : (active?.nextTask ?? (lifetime === "workspace" ? "inspect" : "fixture"))),
        note: selected
          ? workspaceNote(store, selected) || (active?.nextTask === "write" ? "reviewed" : "")
          : "",
      };
  const explicitKey = retry?.key ?? params.idempotencyKey ?? params.key ?? "";
  const d: Draft = {
    previousUnavailable,
    request,
    mode,
    source: retry ? "override" : initial.source,
    lifetime,
    workspaceKey: params.workspaceKey ?? crypto.randomUUID(),
    automaticKey: crypto.randomUUID(),
    explicitKey,
    advanced: Boolean(
      retry ||
        explicitKey ||
        params.workspaceKey ||
        params.traceparent ||
        (params.scenario && params.scenario !== "normal"),
    ),
    taskChosen: Boolean(retry || wanted),
  };
  return d;
}
const scenarios: Request["scenario"][] = [
  "normal",
  "gap",
  "disconnect",
  "failure",
  "createLost",
  "auditOffline",
  "releaseLag",
  "recovery",
  "longRunning",
  "guestBoot",
  "captureUnavailable",
  "readinessTimeout",
  "residualChild",
];
export function defaultService(): NonNullable<Request["service"]> {
  return { name: "workspace-http", port: 8000, readyPath: "/", readyTimeoutMs: 30_000 };
}
function asScenario(s: string | undefined) {
  return scenarios.find((v) => v === s);
}
