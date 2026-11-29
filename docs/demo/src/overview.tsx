import { ProjectPicker } from "./project-scope";
import { useState } from "react";
import {
  Activity,
  CircleAlert,
  CircleCheck,
  Gauge,
  Layers3,
  RefreshCw,
  Server,
  Workflow,
} from "lucide-react";
import { go, useDesk } from "./context";
import { instancesFor } from "./control";
import { Empty, Flag, reason, taskName } from "./controls";
import { allocated, heartbeat, holdsLease, metrics, status, traceStatus, type Run } from "./model";

import {
  managerKinds,
  managerNames,
  resourceGate,
  verified,
  isAttached,
  sourceIdentity,
} from "./infrastructure";
import { Action, icons, metricName, Panel, time, Title, useWords } from "./ui";
import { RunBadge } from "./service-console";
import { Trend } from "./chart";
import type { T } from "./ui";
function followUp(run: Run, t: T) {
  if (run.phase === "provisioning" && run.receipt?.placement === "guestPending")
    return t("等待来宾执行器就绪", "Awaiting guest runner");
  if (run.phase === "provisioning") return t("创建回执待核对", "Creation receipt unconfirmed");
  if (run.phase === "unknown") return t("作业终态待核对", "Unconfirmed result");
  if (run.receipt?.cancel === "requested") return t("取消待确认", "Cancellation pending");
  if (run.receipt?.release === "pending") return t("回收回执待确认", "Cleanup pending");
  if (run.receipt?.exportState === "offline") return t("证据索引离线", "Evidence index offline");
  const quality = traceStatus(run);
  if (quality === "gap") return t("追踪事件缺口", "Missing trace events");
  if (quality === "partial" || quality === "conflict") return t("证据待核对", "Evidence needs review");
  return "";
}

export function Overview() {
  const { store, route, commit } = useDesk(),
    t = useWords();
  const { managers, runs } = store;
  const resources = store.resources.filter((r) =>
    managers.some((m) => m.id === r.managerId && sourceIdentity(m) === r.sourceKey),
  );
  const schedulable = resources.filter((r) => !isAttached(r.backend));

  const ids = new Set(resources.map((r) => r.id));
  const boxes = instancesFor(store);
  const ready = (r: (typeof resources)[number]) =>
    status(r, store.clock) === "ready" && !resourceGate(store, r);
  const [chartId, setChart] = useState(route.resource);
  const selected = resources.find((r) => r.id === (chartId || route.resource)) ?? resources[0];

  const { recentProject = "", attentionProject = "" } = route.params;
  const recentRuns = runs.filter((r) => !recentProject || r.request.project === recentProject);
  const waitingCalls = (store.queue ?? []).filter(
    (q) => q.state === "waiting" && (!recentProject || q.request.project === recentProject),
  );
  const issueGrants = store.projects.find((p) => p.id === attentionProject)?.managerIds ?? [];
  const setList = (v: Record<string, string>) => go("overview", "", { ...route.params, ...v });
  const issues = [
    ...resources
      .filter((r) => !ready(r) && (!attentionProject || issueGrants.includes(r.managerId)))
      .map((r) => ({
        id: r.id,
        name: r.name,
        owner: store.managers.find((m) => m.id === r.managerId)?.name ?? r.managerId,
        why: resourceGate(store, r)
          ? t("检查管理器与资源握手", "Check manager and resource handshake")
          : status(r, store.clock) === "stale"
            ? t("心跳过期", "Stale heartbeat")
            : status(r, store.clock) === "pending"
              ? t("等待首次握手", "Awaiting handshake")
              : t("暂停接单", "Admission paused"),
        go: () => go("managers", r.managerId, { tab: "nodes", node: r.id }),
      })),
    ...runs
      .filter(
        (r) => (!attentionProject || r.request.project === attentionProject) && Boolean(followUp(r, t)),
      )
      .map((r) => ({
        id: r.id,
        name: taskName(r.request.task, t),
        owner: store.projects.find((p) => p.id === r.request.project)?.name ?? r.request.project,
        why: followUp(r, t),
        go: () => go("traces", r.id, { project: r.request.project }),
      })),
    ...(store.queue ?? [])
      .filter(
        (q) =>
          (q.state === "blocked" || q.state === "timedOut") &&
          (!attentionProject || q.request.project === attentionProject),
      )
      .map((q) => ({
        id: q.id,
        name: taskName(q.request.task, t),
        owner: store.projects.find((p) => p.id === q.request.project)?.name ?? q.request.project,
        why:
          q.state === "timedOut"
            ? t("等待工作区超时", "Workspace wait timed out")
            : q.error
              ? reason(q.error, t)
              : t("等待受阻", "Queue blocked"),
        go: () => go("traces", q.id, { project: q.request.project }),
      })),
    ...(store.rejections ?? [])
      .filter((r) => !attentionProject || r.project === attentionProject)
      .map((r) => ({
        id: r.id,
        name: taskName(r.task, t),
        owner: store.projects.find((p) => p.id === r.project)?.name ?? r.project,
        why: t("未执行", "Not executed") + " · " + reason(r.reason, t),
        go: () => go("traces", r.id, { project: r.project }),
      })),
  ];
  return (
    <>
      <Title
        heading={t("运行总览", "Operations overview")}
        detail={t(
          "查看全平台的管理器健康、节点容量、在用沙箱和待核对的执行。",
          "Monitor managers, node capacity, active sandboxes and executions across the platform.",
        )}
      >
        <Action test="sample-all" onPress={() => commit((s) => heartbeat(s, undefined, ids))}>
          <RefreshCw size={15} />
          {t("模拟采样", "Sample metrics")}
        </Action>
        <Action primary onPress={() => go("managers")}>
          <Server size={15} />
          {t("查看管理器", "View managers")}
        </Action>
      </Title>
      <div className="sb-stats">
        {[
          [Server, t("已接入管理器", "Connected managers"), managers.length, "blue"],
          [CircleCheck, t("就绪节点", "Ready nodes"), resources.filter(ready).length, "green"],
          [
            Layers3,
            t("在用沙箱", "Active sandboxes"),
            boxes.filter((b) => b.phase !== "terminated").length,
            "violet",
          ],
          [
            Activity,
            t("未齐全追踪", "Incomplete traces"),
            runs.filter((r) => traceStatus(r) !== "complete").length,
            "amber",
          ],
        ].map(([icon, label, value, color]) => {
          const Icon = icon as typeof Server;
          return (
            <Panel key={String(color)} className="sb-stat">
              <span className={"sb-stat-icon " + color}>
                <Icon size={20} />
              </span>
              <div>
                <span>{String(label)}</span>
                <strong>{value as number}</strong>
              </div>
            </Panel>
          );
        })}
      </div>
      <div className="sb-overview-grid">
        {selected ? (
          <Trend resources={resources} selected={selected} select={setChart} clock={store.clock} />
        ) : (
          <Panel>
            <Empty
              action={
                <Action onPress={() => go("managers")}>{t("配置管理器", "Configure manager")}</Action>
              }
            >
              {t("管理器尚未报告节点", "No nodes have been reported")}
            </Empty>
          </Panel>
        )}
        <Panel className="sb-fleet">
          <div className="sb-cardhead">
            <h2>
              <Gauge size={18} />
              {t("管理器健康", "Manager health")}
            </h2>
            <small>{t("可调度 / 已接入", "Verified / configured")}</small>
          </div>
          {managerKinds.map((kind) => {
            const sub = managers.filter((m) => m.kind === kind),
              good = sub.filter((m) => verified(m)).length,
              Icon = icons[kind];
            return (
              <button
                className="sb-distribution"
                key={kind}
                onClick={() => {
                  if (sub.length === 1) go("managers", sub[0].id, { kind, tab: "nodes" });
                  else go("managers", "", { kind });
                }}
              >
                <Icon size={15} />
                <span>{managerNames[kind]}</span>
                <i>
                  <b style={{ width: (sub.length ? (100 * good) / sub.length : 0) + "%" }} />
                </i>
                <strong>
                  {good} <small>/ {sub.length}</small>
                </strong>
              </button>
            );
          })}
        </Panel>
      </div>
      <Panel className="cp-capacity">
        <div className="sb-cardhead">
          <h2>
            <Layers3 size={17} />
            {t("调度容量", "Scheduling capacity")}
          </h2>
          <small>
            {t("受管节点 · 已预留 / 报告容量", "Managed nodes · reserved / reported capacity")}
          </small>
        </div>
        <div className="cp-cap-meters">
          {metrics.map((m) => {
            const total = schedulable.reduce((n, r) => n + r.capacity[m], 0),
              used = schedulable.reduce((n, r) => n + allocated(store, r.id)[m], 0);
            const free = schedulable
              .filter(ready)
              .reduce((n, r) => n + Math.max(0, r.capacity[m] - allocated(store, r.id)[m]), 0);
            const unit = m === "cpu" ? "vCPU" : "GiB";
            return (
              <div key={m}>
                <div>
                  <strong>{metricName(m, t)}</strong>
                  <code>
                    {used} / {total} {unit}
                  </code>
                </div>
                <i>
                  <b style={{ width: (total ? (used / total) * 100 : 0) + "%" }} />
                </i>
                <small>
                  {t("就绪且接单节点的未预留量", "Unreserved on ready, admitted nodes")} · {free} {unit}
                </small>
              </div>
            );
          })}
        </div>
      </Panel>
      <div className="cp-two">
        <Panel>
          <div className="sb-cardhead">
            <h2>
              <CircleAlert size={17} />
              {t("需要处理", "Needs attention")} <em>{issues.length}</em>
            </h2>
          </div>
          <div className="cp-filterbar">
            <ProjectPicker
              test="attention-project"
              value={attentionProject}
              change={(attentionProject) => setList({ attentionProject })}
            />
          </div>
          {issues.slice(0, 6).map((i) => (
            <button className="cp-activity" key={i.id} onClick={i.go}>
              <span>
                <strong>{i.name}</strong>
                <small>
                  {i.owner} · {i.id}
                </small>
              </span>
              <Flag tone="warn">{i.why}</Flag>
            </button>
          ))}
          {!issues.length && <Empty>{t("当前范围没有待处理项", "Nothing needs attention")}</Empty>}
        </Panel>
        <Panel>
          <div className="sb-cardhead">
            <h2>
              <Workflow size={17} />
              {t("最近执行", "Recent executions")}
            </h2>
            <small>
              {recentRuns.filter(holdsLease).length} {t("项占用作业槽", "active job slots")}
              {waitingCalls.length > 0 && (
                <>
                  {" "}
                  · {waitingCalls.length} {t("项等待工作区", "waiting for workspace")}
                </>
              )}
            </small>
          </div>
          <div className="cp-filterbar">
            <ProjectPicker
              test="recent-project"
              value={recentProject}
              change={(recentProject) => setList({ recentProject })}
            />
          </div>
          {recentRuns.slice(0, 6).map((r) => (
            <button
              className="cp-activity"
              key={r.id}
              onClick={() => go("traces", r.id, { project: r.request.project })}
            >
              <span>
                <strong>{taskName(r.request.task, t)}</strong>
                <small>
                  {store.projects.find((p) => p.id === r.request.project)?.name ?? r.request.project} ·{" "}
                  {r.request.session} ·{" "}
                  {r.receipt?.placement === "unconfirmed"
                    ? t("等待后端位置", "Placement unconfirmed")
                    : r.resource.name}{" "}
                  · {time(r.created)}
                </small>
              </span>
              <RunBadge run={r} />
            </button>
          ))}
          {!recentRuns.length && (
            <Empty
              action={
                <Action small onPress={() => go("sdk", "", { project: recentProject })}>
                  {t("打开 SDK 接入", "Open SDK integration")}
                </Action>
              }
            >
              {t("还没有执行记录", "No executions yet")}
            </Empty>
          )}
        </Panel>
      </div>
    </>
  );
}
