import { go, href, parseRoute, type Route } from "./context";
import type { Store } from "./model";
import type { QueuedCall } from "./workspace-queue";
import type { RejectedRequest } from "./admission";
import type { Observation } from "./request-history";
export { observations, sessionKey, type Observation } from "./request-history";
import type { T } from "./ui";

export function queueName(q: QueuedCall["state"], t: T) {
  return {
    waiting: t("排队中", "Waiting"),
    dispatched: t("已派发", "Dispatched"),
    cancelled: t("排队已取消", "Queue cancelled"),
    timedOut: t("排队已超时", "Wait timed out"),
    blocked: t("未派发", "Blocked before dispatch"),
  }[q];
}
export function rejectionName(r: RejectedRequest, t: T) {
  return r.intent === "check"
    ? t("服务端准入核对未通过", "Server admission check declined")
    : t("准入拒绝", "Admission rejected");
}
export function workspaceName(s: Store, e: Observation, t: T) {
  if (!e.sandbox) return t("未分配工作区", "No workspace allocated");
  const named = s.instances.find((i) => i.project === e.project && i.id === e.sandbox);
  if (named) return named.name;
  if (e.run?.receipt?.placement === "unconfirmed") return t("工作区待确认", "Workspace unconfirmed");
  if (e.run?.resource.origin === "attached")
    return e.run.request.connection?.host ?? e.run.resource.name;
  return e.run?.resource.name ? e.run.resource.name + " · " + e.sandbox : e.sandbox;
}
export function waitLength(q: QueuedCall, now: number) {
  return Math.max(0, (q.finishedAt ?? now) - q.created);
}
export function openSession(route: Route, project: string, session: string) {
  if (
    route.params.tab === "timeline" &&
    route.params.project === project &&
    route.params.session === session
  ) {
    go("traces", "", route.params);
    return;
  }
  const previous = route.params.fromTimeline;
  if (previous) {
    const saved = parseRoute(previous);
    if (
      saved.page === "traces" &&
      saved.params.tab === "timeline" &&
      saved.params.project === project &&
      saved.params.session === session
    ) {
      go("traces", "", saved.params);
      return;
    }
  }
  go("traces", "", { tab: "timeline", project, session, from: href("traces", route.id, route.params) });
}
export function returnFromSession(route: Route) {
  const previous = route.params.from ? parseRoute(route.params.from) : undefined;
  if (previous?.page === "traces" && previous.params.tab !== "timeline") {
    go("traces", previous.id, previous.params);
    return;
  }
  go("traces", "", { tab: "sessions", project: route.params.project });
}
export function backFromDetail(route: Route) {
  const from = route.params.detailFrom ? parseRoute(route.params.detailFrom) : undefined;
  if (from?.page === "traces" && from.id) {
    go("traces", from.id, from.params);
    return;
  }
  go("traces", "", route.params);
}
