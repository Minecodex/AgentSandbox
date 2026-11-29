import type { Request, Run, Resource } from "./model.ts";

export interface ServiceSpec {
  name: string;
  port: number;
  readyPath: string;
  readyTimeoutMs: number;
}
export interface ManagedService extends ServiceSpec {
  id: string;
  state: "starting" | "ready" | "stopping" | "stopped" | "failed" | "unknown";
  readyDeadlineAt: number;
  readyAt: number | null;
  stopRequestedAt: number | null;
  stoppedAt: number | null;
  reason?: "startup_failed" | "readiness_timeout" | "process_exit" | "port_in_use";
}
export function serviceSpec(q: Request): ServiceSpec {
  return { name: "http", port: 8000, readyPath: "/", readyTimeoutMs: 30000, ...q.service };
}
export function serviceCommandArgs(q: Request): string[] {
  const python = q.backend === "windows" ? ["py", "-3"] : ["python3"];
  return [...python, "-m", "http.server", String(serviceSpec(q).port)];
}
export function serviceProbeArgs(backend: Request["backend"], port: number, path: string) {
  return [backend === "windows" ? "curl.exe" : "curl", "-fsS", "http://localhost:" + port + path];
}
function portValid(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
function pathValid(path: string) {
  return typeof path === "string" && /^\/(?!\/)[^\s?#\\]*$/.test(path) && path.length <= 256;
}
export function serviceIssue(q: Request, resource: Resource, opening: boolean) {
  if (q.scenario === "readinessTimeout" && q.task !== "serve") return "scenario";
  if (
    q.scenario === "residualChild" &&
    (q.task === "serve" || q.task === "write" || resource.collector === "ssh")
  )
    return "scenario";
  if (q.task !== "serve" && q.task !== "probeService")
    return q.service || q.serviceId || q.servicePath || q.servicePort !== undefined
      ? "invalidService"
      : null;
  if (resource.collector === "ssh") return "serviceUnsupported";
  if (!opening && !q.instance) return "serviceWorkspace";
  if (q.task === "probeService")
    return !q.service &&
      (q.serviceId === undefined || Boolean(q.serviceId)) &&
      (q.servicePort === undefined || portValid(q.servicePort)) &&
      (q.servicePath === undefined || pathValid(q.servicePath))
      ? null
      : "invalidService";
  const spec = serviceSpec(q);
  if (
    q.serviceId ||
    q.servicePort !== undefined ||
    q.servicePath ||
    typeof spec.name !== "string" ||
    !spec.name.trim() ||
    spec.name.length > 64 ||
    !portValid(spec.port) ||
    !pathValid(spec.readyPath) ||
    !Number.isInteger(spec.readyTimeoutMs) ||
    spec.readyTimeoutMs < 1000 ||
    spec.readyTimeoutMs > 120000
  )
    return "invalidService";
  return null;
}
export function sameServiceSpec(a: Request, b: Request) {
  if (a.serviceId !== b.serviceId || a.servicePort !== b.servicePort || a.servicePath !== b.servicePath)
    return false;
  if (a.task !== "serve") return !a.service && !b.service;
  const left = serviceSpec(a),
    right = serviceSpec(b);
  return (
    left.name === right.name &&
    left.port === right.port &&
    left.readyPath === right.readyPath &&
    left.readyTimeoutMs === right.readyTimeoutMs
  );
}
export function initialService(run: Run): ManagedService {
  const spec = serviceSpec(run.request);
  return {
    ...spec,
    id: "svc-" + run.id,
    state: "starting",
    readyDeadlineAt: run.started + spec.readyTimeoutMs,
    readyAt: null,
    stopRequestedAt: null,
    stoppedAt: null,
  };
}
