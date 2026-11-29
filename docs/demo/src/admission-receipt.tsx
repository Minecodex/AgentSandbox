import { ArrowUpRight, ChevronLeft, Hourglass } from "lucide-react";
import { go, href, useDesk } from "./context";
import { Definition, Flag, reason, taskName } from "./controls";
import { sessionTitle } from "./labels";
import {
  backFromDetail,
  openSession,
  queueName,
  rejectionName,
  waitLength,
  workspaceName,
  type Observation,
} from "./session-records";
import { cancelWaiting } from "./workspace-queue";
import { Action, duration, Panel, time, Title, useWords } from "./ui";
import { RetentionNote } from "./session-retention-note";

export function AdmissionReceipt({ entry: e }: { entry: Observation }) {
  const { store, route, commit, notify } = useDesk(),
    t = useWords();
  const q = e.queue,
    r = e.rejected,
    owner = store.projects.find((p) => p.id === e.project);
  const labels =
    store.sessions.find((s) => s.project === e.project && s.id === e.session)?.labels ??
    e.sessionLabels;
  const why = r?.reason ?? q?.error;
  const blocked = r?.blockedBy ?? q?.blockedBy,
    blocker =
      blocked &&
      (store.runs.find((x) => x.request.project === e.project && x.id === blocked) ??
        store.queue?.find((x) => x.request.project === e.project && x.id === blocked));
  const waiting = q?.state === "waiting";
  const state = r ? rejectionName(r, t) : q ? queueName(q.state, t) : "—";
  return (
    <div className="behavior-detail session-inbox" data-testid="admission-receipt">
      <button className="sb-back" data-testid="trace-back" onClick={() => backFromDetail(route)}>
        <ChevronLeft size={16} />
        {route.params.tab === "timeline"
          ? t("会话时间线", "Session timeline")
          : t("执行观测", "Executions")}
      </button>
      <Title heading={taskName(e.task, t)}>
        <span data-testid="admission-state">
          <Flag
            tone={
              waiting
                ? "warn"
                : r || q?.state === "blocked" || q?.state === "timedOut"
                  ? "bad"
                  : "neutral"
            }
          >
            {state}
          </Flag>
        </span>
      </Title>
      <div className="behavior-context">
        <span>
          {t("项目", "Project")}{" "}
          <button
            className="sb-link"
            data-testid="trace-owner"
            onClick={() => go("projects", e.project, { project: e.project })}
          >
            {owner?.name ?? e.project}
          </button>
        </span>
        <span>
          {t("会话", "Session")}{" "}
          {e.session ? (
            <button
              className="sb-link"
              data-testid="trace-session-operations"
              onClick={() => openSession(route, e.project, e.session)}
            >
              {sessionTitle(e.session, labels)}
            </button>
          ) : (
            t("未提供有效会话", "No valid session supplied")
          )}
        </span>
        {e.sandbox && (
          <span>
            {t("请求的工作区", "Requested workspace")} <b>{workspaceName(store, e, t)}</b>
          </span>
        )}
      </div>
      <Panel className="session-receipt-card">
        <h2>
          <Hourglass size={18} />
          {waiting
            ? t("等待工作区可用", "Waiting for the workspace")
            : t("请求回执", "Request receipt")}
        </h2>
        <p data-testid="admission-outcome">
          {r?.intent === "check"
            ? t(
                "这次请求仅核对运行条件。服务端检查未通过，未派发命令。",
                "This request checked execution eligibility. The server declined it and no command was dispatched.",
              )
            : r
              ? t(
                  "服务端在准入检查中拒绝了请求。命令没有启动。",
                  "The server rejected the request during admission. No command started.",
                )
              : waiting
                ? t(
                    "请求已进入此工作区的等待队列。轮到它时，服务端会重新检查执行条件。",
                    "The request is waiting for this workspace. The server checks admission again before dispatch.",
                  )
                : q?.state === "timedOut"
                  ? t(
                      "已到队列等待截止时间，命令没有启动。",
                      "The wait deadline passed before command dispatch.",
                    )
                  : q?.state === "cancelled"
                    ? t(
                        "用户已取消等待，命令没有启动。",
                        "Waiting was cancelled before command dispatch.",
                      )
                    : q?.state === "dispatched"
                      ? t(
                          "队列已派发，等待对应执行回执。",
                          "The request was dispatched. Its execution receipt has not arrived.",
                        )
                      : t("此请求没有派发，等待已结束。", "The wait ended without dispatch.")}
        </p>
        <RetentionNote project={e.project} session={e.session} rejectedAt={r?.at} />
        {why && (
          <p className="session-receipt-reason" data-testid="admission-reason">
            {reason(why, t)}
          </p>
        )}
        {why === "workspaceUncertain" && (
          <p>
            {t(
              "先核对原操作的终态。确认后可显式发起新调用。",
              "Reconcile the original operation first. A new call can be submitted after its outcome is confirmed.",
            )}
          </p>
        )}
        <Definition
          items={[
            [
              r ? t("请求号", "Request ID") : t("操作号", "Operation ID"),
              <code key="id" data-testid="admission-id">
                {e.id}
              </code>,
            ],
            [t("提交时间", "Submitted"), time(e.submitted)],
            ...(q
              ? ([
                  [
                    t("等待耗时", "Time waiting"),
                    <span key="wait" data-testid="queue-duration">
                      {duration(waitLength(q, store.clock))}
                    </span>,
                  ],
                  [t("等待截止", "Wait deadline"), time(q.deadline)],
                ] as [string, React.ReactNode][])
              : []),
            ...(e.managerId
              ? ([
                  [
                    t("请求的管理器", "Requested manager"),
                    store.managers.find((m) => m.id === e.managerId)?.name ?? e.managerId,
                  ],
                ] as [string, string][])
              : []),
          ]}
        />
        <div className="sb-actions sb-wrap">
          {why === "storageFull" && (
            <Action
              small
              test="admission-storage-settings"
              onPress={() => go("projects", e.project, { project: e.project, tab: "storage" })}
            >
              {t("查看项目产物存储", "View project output storage")}
            </Action>
          )}
          {waiting && (
            <Action
              test="cancel-waiting"
              onPress={() => {
                let cancelled = false;
                commit((s) => {
                  const next = cancelWaiting(s, e.id, e.project);
                  cancelled = next !== s;
                  return next;
                });
                if (!cancelled)
                  notify(
                    t(
                      "请求状态已变化，请查看最新回执。",
                      "The request changed. Check its latest receipt.",
                    ),
                  );
              }}
            >
              {t("取消排队", "Cancel wait")}
            </Action>
          )}
          {blocker && (
            <Action
              test="admission-blocker"
              onPress={() =>
                go("traces", blocker.id, {
                  project: e.project,
                  detailFrom: href("traces", route.id, route.params),
                })
              }
            >
              {t("查看阻塞操作", "View blocking operation")} <ArrowUpRight size={14} />
            </Action>
          )}
        </div>
        <details className="receipt-inspect session-request-identifiers">
          <summary>{t("业务步骤键", "Workflow step key")}</summary>
          <Definition
            items={[
              [t("幂等键", "Idempotency key"), <code key="key">{(r?.key ?? q?.key) || "—"}</code>],
            ]}
          />
        </details>
      </Panel>
    </div>
  );
}
