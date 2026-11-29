import { isBackground } from "./request-types";
import { useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, Clock3, FileText, GitBranch, List, Terminal } from "lucide-react";
import { go, href, useDesk } from "./context";
import { Empty, Flag, reason, taskName, ViewTabs } from "./controls";
import { sessionTitle } from "./labels";
import { pageBounds, Pager } from "./pager";
import { type Evidence, type Run } from "./model";
import { ActionProof, evidenceName } from "./trace-action-evidence";
import { exitSummary, policyExit } from "./trace-outcome";
import { OutputBadge } from "./operation-outputs-ui";
import { MissingReceipt, RetentionNote, RetentionDrill } from "./session-retention-note";
import {
  queueName,
  rejectionName,
  returnFromSession,
  waitLength,
  workspaceName,
  type Observation,
} from "./session-records";
import { Action, duration, Panel, time, Title, useWords, type T } from "./ui";
import { RunBadge } from "./service-console";

type ItemKind =
  | "accepted"
  | "queued"
  | "queueEnd"
  | "rejected"
  | "command"
  | "fileRequest"
  | "file"
  | "output"
  | "network"
  | "service"
  | "supervision"
  | "exit";
interface TimelineItem {
  id: string;
  entry: Observation;
  kind: ItemKind;
  at: number;
  seq: number;
  event?: Evidence;
  control?:
    | "sshLost"
    | "sshTimedOut"
    | "sshFound"
    | "sshChecking"
    | "late"
    | "runTimeout"
    | "cancelRequested"
    | "cancelConfirmed";
  round?: number;
  milestone?: "ready" | "stopRequested" | "stopped";
}
function itemsOf(e: Observation) {
  const items: TimelineItem[] = [];
  const add = (kind: ItemKind, at: number, seq: number, event?: Evidence) =>
    items.push({ id: JSON.stringify([e.id, kind, event?.id ?? ""]), entry: e, kind, at, seq, event });
  if (e.queue) {
    add("queued", e.queue.created, -3);
    if (e.queue.finishedAt !== null && !e.run) add("queueEnd", e.queue.finishedAt, -1);
  }
  if (e.rejected) add("rejected", e.submitted, 0);
  if (e.run) {
    const r = e.run;
    add("accepted", e.queue?.finishedAt ?? (r.queuedAt !== undefined ? r.started : r.created), -1);
    for (const ev of r.received) {
      if (ev.kind !== "placement") add(ev.kind, ev.time, ev.seq, ev);
    }
    if (r.service) {
      const milestones = [
        ["ready", r.service.readyAt],
        ["stopRequested", r.service.stopRequestedAt],
        ["stopped", r.service.stoppedAt],
      ] as const;
      for (const [milestone, at] of milestones) {
        if (at != null)
          items.push({
            id: JSON.stringify([e.id, "service", milestone]),
            entry: e,
            kind: "service",
            milestone,
            at,
            seq: Number.MAX_SAFE_INTEGER - 2,
          });
      }
    }
    const sv = r.supervision;
    const extra = (
      at: number | null | undefined,
      control: NonNullable<TimelineItem["control"]>,
      round?: number,
    ) => {
      if (at != null)
        items.push({
          id: JSON.stringify([e.id, control, round ?? ""]),
          entry: e,
          kind: "supervision",
          at,
          seq: Number.MAX_SAFE_INTEGER - 1,
          control,
          round,
        });
    };
    if (sv) {
      extra(sv.deadlineReachedAt, "runTimeout");
      extra(sv.cancelRequestedAt, "cancelRequested");
      extra(sv.cancelConfirmedAt, "cancelConfirmed");
      if (sv.ssh) {
        extra(sv.ssh.lostAt, "sshLost");
        for (const round of sv.ssh.attempts) {
          extra(round.startedAt, "sshChecking", round.number);
          if (round.outcome !== "checking")
            extra(
              round.finishedAt,
              round.outcome === "found" ? "sshFound" : "sshTimedOut",
              round.number,
            );
        }
        extra(sv.ssh.lateReceipt?.observedAt, "late");
      }
    }
    if (r.confirmedAt !== null && !r.received.some((ev) => ev.kind === "exit"))
      add("exit", r.confirmedAt, Number.MAX_SAFE_INTEGER);
  }
  return items;
}

function rangeOf(r: Run, now: number) {
  if (
    r.phase === "provisioning" ||
    (r.receipt && r.receipt.placement !== "ready") ||
    (r.phase === "cancelled" && r.receipt && !r.receipt.commandId)
  )
    return null;
  if (
    !r.receipt?.commandId &&
    !r.manual &&
    !r.received.some((ev) => ev.kind === "command" || ev.kind === "fileRequest" || ev.kind === "exit")
  )
    return null;
  // A manual confirmation sets an upper bound on the unknown exit time, not a measured runtime.
  let end = r.ended;
  if (r.manual || (r.supervision?.ssh && end === null) || (r.phase === "unknown" && end === null))
    end = Math.max(r.started, ...r.received.filter((ev) => ev.kind !== "exit").map((ev) => ev.time));
  return {
    start: r.started,
    end: Math.max(r.started, end ?? now),
    open:
      r.phase === "running" ||
      r.phase === "unknown" ||
      r.manual ||
      Boolean(r.supervision?.ssh && r.ended === null),
  };
}
function peakOf(ranges: { start: number; end: number }[]) {
  const marks = ranges
    .filter((r) => r.end > r.start)
    .flatMap((r) => [
      [r.start, 1],
      [r.end, -1],
    ])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0,
    peak = 0;
  for (const [, change] of marks) {
    active += change;
    peak = Math.max(peak, active);
  }
  return peak;
}
function activityText(i: TimelineItem, t: T) {
  const e = i.entry,
    q = e.queue,
    run = e.run;
  if (i.kind === "queued") return t("进入工作区队列", "Entered the workspace queue");
  if (i.kind === "queueEnd" && q) return queueName(q.state, t);
  if (i.kind === "rejected" && e.rejected)
    return rejectionName(e.rejected, t) + " · " + t("未执行", "Not executed");
  if (i.kind === "accepted")
    return q
      ? t("等待结束，操作已受理", "Wait ended · operation admitted")
      : t("操作已受理", "Operation admitted");
  if (i.kind === "service" && i.milestone)
    return {
      ready: t("执行器确认 HTTP 应用健康", "Runner confirmed HTTP application health"),
      stopRequested: t("已请求中断后台命令", "Background command interruption requested"),
      stopped: t("执行器确认后台命令进程树退出", "Runner confirmed background process tree exit"),
    }[i.milestone];
  if (i.kind === "supervision" && i.control) {
    const label = {
      sshLost: t("SSH 通道断开", "SSH channel disconnected"),
      sshChecking: t("开始查原 SSH 通道回执", "Original SSH channel check started"),
      sshTimedOut: t("本轮截止前未收到回执", "No receipt by this check deadline"),
      sshFound: t("收到原 SSH 通道回执", "Original SSH channel receipt received"),
      late: t("结案后收到原 SSH 回执", "Original SSH receipt received after closure"),
      runTimeout: t("到达命令运行上限", "Command runtime deadline reached"),
      cancelRequested: t("已向原命令请求取消", "Cancellation requested for the original command"),
      cancelConfirmed: t("执行器确认取消", "Executor acknowledged cancellation"),
    }[i.control];
    return i.round ? t("第 " + i.round + " 次", "Check " + i.round) + " · " + label : label;
  }
  if (i.kind === "exit" && run && exitSummary(run, t)) return exitSummary(run, t);
  if (i.kind === "exit" && !i.event)
    return t("控制面确认终态", "Outcome confirmed by the control plane");
  return i.event && run ? evidenceName(i.event, run, t) : "—";
}

export function SessionTimeline({
  entries,
  project,
  session,
}: {
  entries: Observation[];
  project: string;
  session: string;
}) {
  const { store, route } = useDesk(),
    t = useWords();
  const filter = ["command", "file", "output", "network", "request"].includes(route.params.activity)
    ? route.params.activity
    : "all";
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const activityHeading = useRef<HTMLHeadingElement>(null);
  const owner = store.projects.find((p) => p.id === project),
    meta = store.sessions.find((s) => s.project === project && s.id === session);
  const title = sessionTitle(session, meta?.labels ?? entries[0]?.sessionLabels ?? []);
  const items = entries
    .flatMap(itemsOf)
    .sort(
      (a, b) =>
        a.at - b.at ||
        (a.entry.id === b.entry.id ? a.seq - b.seq : a.entry.id.localeCompare(b.entry.id)) ||
        a.id.localeCompare(b.id),
    );
  const runs = entries.filter((e) => e.run);
  const spans = runs
    .flatMap((e) => {
      const r = rangeOf(e.run!, store.clock);
      return r ? [{ ...r, e }] : [];
    })
    .sort((a, b) => a.start - b.start || a.e.id.localeCompare(b.e.id));
  const first = items[0]?.at ?? 0;
  const active = entries.some(
    (e) =>
      e.queue?.state === "waiting" ||
      (e.run && ["running", "provisioning", "unknown"].includes(e.run.phase)),
  );
  const last = Math.max(
    first,
    items.at(-1)?.at ?? first,
    ...runs.map((e) => e.run!.confirmedAt ?? 0),
    active ? store.clock : 0,
  );
  const span = Math.max(1, last - first),
    peak = peakOf(spans);
  const admission = (i: TimelineItem) => ["accepted", "queued", "queueEnd", "rejected"].includes(i.kind);
  const filePath = filter === "file" ? route.params.filePath : "",
    fileWorkspace = filter === "file" ? route.params.fileWorkspace : "";
  const files = new Map<string, { path: string; entry: Observation }>();
  for (const i of items)
    if (i.kind === "file" && i.entry.sandbox && i.event) {
      files.set(JSON.stringify([i.entry.sandbox, i.event.value]), {
        path: i.event.value,
        entry: i.entry,
      });
    }
  const gaps = runs.filter((e) => e.run?.audit?.gaps.some((g) => g.source === "workspace")).length;
  const display = items.filter(
    (i) =>
      (!filePath || i.event?.value === filePath) &&
      (!fileWorkspace || i.entry.sandbox === fileWorkspace) &&
      (filter === "all" ||
        i.kind === filter ||
        (filter === "request" && admission(i)) ||
        (filter === "command" &&
          (i.kind === "fileRequest" || i.kind === "exit" || i.kind === "supervision" || i.kind === "service"))),
  );
  const pagination = pageBounds(display.length, {
    page: route.params.activityPage ?? "1",
    size: route.params.activitySize ?? "25",
  });
  const sameName = new Map<string, Set<string>>();
  for (const e of entries)
    if (e.sandbox) {
      const name = workspaceName(store, e, t),
        ids = sameName.get(name) ?? new Set();
      ids.add(e.sandbox);
      sameName.set(name, ids);
    }
  const workspace = (e: Observation) => {
    const name = workspaceName(store, e, t);
    return e.sandbox && (sameName.get(name)?.size ?? 0) > 1 ? name + " · " + e.sandbox : name;
  };
  const detail = (e: Observation) => go("traces", e.id, route.params);
  const selectedWorkspace = entries.find((e) => e.sandbox === fileWorkspace);
  function selectActivity(v: string, path = "", workspace = "") {
    go("traces", "", {
      ...route.params,
      activity: v === "all" ? "" : v,
      activityPage: "",
      filePath: path,
      fileWorkspace: workspace,
    });
  }
  function inspectFile(path = "", sandbox = "") {
    selectActivity("file", path, sandbox);
    activityHeading.current?.focus({ preventScroll: true });
    activityHeading.current?.scrollIntoView({ block: "start" });
  }
  const toggle = (id: string) =>
    setCollapsed((old) => (old.includes(id) ? old.filter((k) => k !== id) : [...old, id]));
  return (
    <div className="session-timeline" data-testid="session-timeline">
      <button
        type="button"
        className="sb-back"
        data-testid="timeline-back"
        onClick={() => returnFromSession(route)}
      >
        <ChevronLeft size={16} />
        {t("返回来源页面", "Back to previous view")}
      </button>
      <Title heading={title} detail={t("会话行为时间线", "Session activity timeline")}>
        <Action
          test="timeline-operations"
          onPress={() =>
            go("traces", "", {
              tab: "operations",
              project,
              session,
              fromTimeline: href("traces", "", route.params),
            })
          }
        >
          <List size={15} />
          {t("查看操作表", "View operations")}
        </Action>
      </Title>
      <div className="behavior-context">
        <span>
          {t("项目", "Project")} <b data-testid="timeline-project">{owner?.name ?? project}</b>
        </span>
        {title !== session && (
          <span>
            {t("会话", "Session")} <code>{session}</code>
          </span>
        )}
        <span>
          {t("工作区", "Workspaces")}{" "}
          <b>
            {
              new Set(
                entries
                  .filter((e) => e.run?.receipt?.placement !== "unconfirmed" && e.run?.sandbox)
                  .map((e) => e.sandbox),
              ).size
            }
          </b>
        </span>
      </div>
      <RetentionNote project={project} session={session} />
      {entries.length > 0 && <RetentionDrill />}
      {!entries.length ? (
        <Panel>
          <Empty>
            <MissingReceipt scope="session" />
          </Empty>
        </Panel>
      ) : (
        <>
          <Panel className="timeline-metrics">
            <div>
              <small>{t("请求 / 已确认启动", "Requests / confirmed starts")}</small>
              <strong data-testid="timeline-operation-count">
                {entries.length} / {spans.length}
              </strong>
            </div>
            <div>
              <small>{t("执行失败", "Failed executions")}</small>
              <strong data-testid="timeline-failed">
                {runs.filter((e) => e.run?.phase === "failed" && !policyExit(e.run)).length}
              </strong>
            </div>
            {runs.some((e) => e.run && policyExit(e.run)) && (
              <div>
                <small>
                  {t("平台判定失败 · 远端退出未知", "Platform failure · remote exit unknown")}
                </small>
                <strong data-testid="timeline-policy-failed">
                  {runs.filter((e) => e.run && policyExit(e.run)).length}
                </strong>
              </div>
            )}
            <div>
              <small>{t("准入拒绝", "Admission refusals")}</small>
              <strong data-testid="timeline-rejected">{entries.filter((e) => e.rejected).length}</strong>
            </div>
            <div>
              <small>{t("会话经过时间", "Elapsed session time")}</small>
              <strong data-testid="timeline-duration" data-ms={last - first}>
                {duration(last - first)}
              </strong>
            </div>
          </Panel>
          <Panel className="timeline-panel timeline-files" test="session-files">
            <div className="sb-cardhead">
              <h2>
                <FileText size={17} />
                {t("已观察到变化的文件", "Observed file changes")}
              </h2>
              <button
                className="sb-link"
                data-testid="timeline-file-count"
                data-count={files.size}
                onClick={() => inspectFile()}
              >
                {t(files.size + " 个文件", "Files · " + files.size)}
              </button>
            </div>
            {files.size > 0 && (
              <div className="timeline-file-paths">
                {[...files.values()].slice(0, 4).map(({ path, entry: e }) => (
                  <button
                    key={JSON.stringify([e.sandbox, path])}
                    data-workspace={e.sandbox}
                    data-path={path}
                    onClick={() => inspectFile(path, e.sandbox)}
                  >
                    <code>{path}</code>
                    <small>{workspace(e)}</small>
                  </button>
                ))}
                {files.size > 4 && (
                  <button className="sb-link" onClick={() => inspectFile()}>
                    {t("查看全部文件", "See all files")}
                  </button>
                )}
              </div>
            )}
            {gaps > 0 && (
              <p data-testid="timeline-workspace-gaps">
                {t(
                  gaps + " 次操作缺少文件采集，汇总仅包含已观察到的变化。",
                  gaps + " operation(s) lack file capture. Only observed changes are counted.",
                )}
              </p>
            )}
          </Panel>
          {spans.length > 0 && (
            <Panel className="timeline-panel">
              <div className="sb-cardhead">
                <h2>
                  <GitBranch size={17} />
                  {t("执行区间", "Execution intervals")}
                </h2>
                <span className="timeline-peak" data-testid="timeline-peak" data-peak={peak}>
                  {t("已知峰值并行 " + peak, "Observed peak concurrency " + peak)}
                </span>
              </div>
              <div className="timeline-ranges">
                {spans.map(({ e, start, end, open }) => {
                  const left = Math.min(100, Math.max(0, ((start - first) * 100) / span)),
                    width = Math.max(0, Math.min(100 - left, ((end - start) * 100) / span));
                  return (
                    <button
                      key={e.id}
                      className="timeline-lane"
                      data-testid={"timeline-operation-" + e.id}
                      onClick={() => detail(e)}
                    >
                      <span>
                        <b>{taskName(e.task, t)}</b>
                        <small>{workspace(e)}</small>
                        {e.run && isBackground(e.run.request) && <RunBadge run={e.run} />}
                      </span>
                      <span className="timeline-lane-track" aria-hidden="true">
                        <i
                          className={e.run?.phase === "failed" ? "is-failed" : ""}
                          style={{ left: left + "%", width: width + "%" }}
                        />
                      </span>
                      <small>
                        {open ? t("已知区间", "Observed") : t("执行耗时", "Runtime")}{" "}
                        {duration(end - start)}
                      </small>
                    </button>
                  );
                })}
              </div>
            </Panel>
          )}
          <Panel className="timeline-panel">
            <div className="sb-cardhead">
              <h2 ref={activityHeading} tabIndex={-1} className="timeline-activity-title">
                <Clock3 size={17} />
                {t("行为记录", "Activity")}
              </h2>
              <small>{t("按发生时间", "Occurrence order")}</small>
            </div>
            <ViewTabs
              label={t("会话行为筛选", "Session activity filter")}
              test="timeline-filter"
              value={filter}
              change={(v) => selectActivity(v)}
              options={[
                { id: "all", label: t("全部", "All"), count: items.length },
                { id: "command", label: t("执行", "Execution") },
                { id: "file", label: t("文件", "Files") },
                { id: "output", label: t("输出", "Output") },
                { id: "network", label: t("网络", "Network") },
                { id: "request", label: t("请求", "Requests") },
              ]}
            >
              {filePath && (
                <div className="timeline-file-selection">
                  <code>{filePath}</code>
                  {selectedWorkspace && <span>{workspace(selectedWorkspace)}</span>}
                  <button className="sb-link" onClick={() => selectActivity("file")}>
                    {t("显示全部文件", "Show all files")}
                  </button>
                </div>
              )}
              <ol className="timeline-items" data-testid="timeline-events">
                {display.slice(pagination.start, pagination.end).map((i) => {
                  const e = i.entry,
                    r = e.run,
                    proof = i.event && ["file", "network", "output"].includes(i.kind);
                  const why = e.rejected?.reason ?? (i.kind === "queueEnd" ? e.queue?.error : undefined);
                  return (
                    <li
                      key={i.id}
                      data-operation={e.id}
                      data-workspace={e.sandbox ?? ""}
                      data-at={i.at}
                      data-kind={i.kind}
                      data-service-milestone={i.milestone}
                    >
                      <time
                        dateTime={new Date(i.at).toISOString()}
                        title={new Date(i.at).toLocaleString()}
                      >
                        {time(i.at)}
                        <small>+{duration(Math.max(0, i.at - first))}</small>
                      </time>
                      <div className="timeline-event-content">
                        <div className="timeline-entry-head">
                          <span className="timeline-workspace">{workspace(e)}</span>
                          <button
                            className="sb-link"
                            onClick={() => detail(e)}
                            aria-label={t("查看回执", "View receipt") + " · " + taskName(e.task, t)}
                          >
                            {taskName(e.task, t)}
                            <ArrowUpRight size={13} />
                          </button>
                        </div>
                        {proof && i.event && r ? (
                          <ActionProof
                            e={i.event}
                            run={r}
                            open={!collapsed.includes(i.id)}
                            toggle={() => toggle(i.id)}
                          />
                        ) : (
                          <>
                            <strong>{activityText(i, t)}</strong>
                            {(i.kind === "command" || i.kind === "fileRequest") && i.event && (
                              <code className="timeline-command">
                                <Terminal size={13} />
                                {i.event.value}
                              </code>
                            )}
                            {why && <p>{reason(why, t)}</p>}
                            {i.kind === "queued" && e.queue && (
                              <p data-testid={"timeline-wait-" + e.id}>
                                {t("等待耗时", "Time waiting")}{" "}
                                {duration(waitLength(e.queue, store.clock))}
                              </p>
                            )}
                            {i.kind === "accepted" && r?.phase === "provisioning" && (
                              <Flag tone="warn">{t("等待后端就绪", "Awaiting provider readiness")}</Flag>
                            )}
                            {i.kind === "exit" && r && (
                              <span className="timeline-outcome">
                                <RunBadge run={r} />
                                {r.exitCode !== null && (
                                  <small>
                                    {policyExit(r)
                                      ? t("平台退出码", "Platform exit code")
                                      : t("退出码", "Exit code")}{" "}
                                    {r.exitCode}
                                  </small>
                                )}
                                <OutputBadge run={r} />
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
              {display.length > 5 && (
                <Pager
                  bounds={pagination}
                  change={(v) =>
                    go("traces", "", {
                      ...route.params,
                      activityPage: v.page ?? "",
                      activitySize: v.size ?? String(pagination.perPage),
                    })
                  }
                />
              )}
              {!display.length && (
                <Empty>
                  {t(
                    "这个会话尚无此类已交付的行为记录。",
                    "No delivered activity of this kind in this session.",
                  )}
                </Empty>
              )}
            </ViewTabs>
          </Panel>
        </>
      )}
    </div>
  );
}
