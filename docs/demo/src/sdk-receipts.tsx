import { useState } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import { recoverByKey, recoveryCandidates } from "./admission";
import { go, useDesk } from "./context";
import { Empty, Flag, reason, taskName } from "./controls";
import { ProjectPicker } from "./project-scope";
import { observations, type Observation } from "./request-history";
import { queueName, rejectionName } from "./session-records";
import { Action, Field, Panel, Pick, time, useWords, type T } from "./ui";
import { RunBadge } from "./service-console";
import "./sdk-receipts.css";
import { OutputBadge } from "./operation-outputs-ui";
import { policyExit } from "./trace-outcome";
import { MissingReceipt, RetentionDrill } from "./session-retention-note";

function outcome(e: Observation, t: T) {
  if (e.run)
    return policyExit(e.run)
      ? t("已受理 · 平台判定退出 1", "Accepted · platform exit 1")
      : t("已受理", "Accepted");
  if (e.rejected) return t("未执行", "Not started") + " · " + rejectionName(e.rejected, t);
  const queue = e.queue!;
  if (queue.state === "waiting") return t("已排队", "Queued");
  if (queue.state === "dispatched") return t("已派发", "Dispatched");
  return t("未执行", "Not started") + " · " + queueName(queue.state, t);
}

function RecoveryLookup() {
  const { store, route } = useDesk(),
    t = useWords();
  const explicit = store.projects.find((p) => p.id === route.params.recoverProject);
  const [project, setProject] = useState(explicit?.id ?? "");
  const [credential, setCredential] = useState(explicit?.keys.find((k) => k.active)?.id ?? "");
  const [mode, setMode] = useState(
    route.params.recoverSession && !route.params.recoverKey ? "session" : "key",
  );
  const [keyValue, setKeyValue] = useState(route.params.recoverKey ?? "");
  const [session, setSession] = useState(route.params.recoverSession ?? "");
  const [searched, setSearched] = useState(false);
  const owner = store.projects.find((p) => p.id === project);
  const enabled = !!owner && !!credential && !!(mode === "key" ? keyValue : session.trim());
  const exact =
    searched && mode === "key" ? recoverByKey(store, project, keyValue, credential) : undefined;
  const candidates =
    searched && mode === "session" ? recoveryCandidates(store, project, session, credential) : undefined;
  const error = exact?.error ?? candidates?.error;
  const ids = candidates?.items.map((x) => x.id) ?? [
    ...(exact?.run ? [exact.run.id] : []),
    ...(exact?.queued ? [exact.queued.id] : []),
    ...(exact?.rejections.map((x) => x.id) ?? []),
  ];
  const records =
    searched && !error && ids.length
      ? new Map(observations(store, project).map((e) => [e.id, e]))
      : undefined;
  return (
    <Panel className="sdk-lookup">
      <div className="sb-cardhead">
        <h2>
          <Search size={17} />
          {t("高级回执诊断", "Advanced receipt diagnostics")}
        </h2>
      </div>
      <div className="sdk-lookup-body">
        {(route.params.waitEnded === "timeout" || route.params.waitEnded === "stopped") &&
          route.params.recoverProject === project &&
          route.params.recoverKey === keyValue &&
          mode === "key" && (
            <p className="sb-note" data-testid="client-wait-ended">
              {route.params.waitEnded === "timeout"
                ? t(
                    "客户端等待已到期。原操作仍由平台处理，可按下方步骤键查回。",
                    "The client wait expired. The platform continues processing the original call. Use its step key below.",
                  )
                : t(
                    "已停止本次客户端等待。可按下方步骤键查回原操作。",
                    "This client stopped waiting. Look up the original call with its step key below.",
                  )}
            </p>
          )}
        <p className="sb-help">
          {t(
            "按稳定步骤键检查平台准入、排队和执行记录。按业务会话可列出候选操作。",
            "Inspect platform admission, queue and execution records by stable step key. A business session ID lists candidate operations.",
          )}
        </p>
        <div className="sdk-lookup-fields">
          <Field title={t("查询项目", "Lookup project")}>
            <ProjectPicker
              purpose="target"
              test="recover-project"
              value={project}
              label={t("查询项目", "Lookup project")}
              change={(id) => {
                setProject(id);
                setCredential(
                  store.projects.find((p) => p.id === id)?.keys.find((k) => k.active)?.id ?? "",
                );
                setKeyValue("");
                setSession("");
                setSearched(false);
              }}
            />
          </Field>
          <Field title={t("查询凭据", "Lookup credential")}>
            <Pick
              test="recover-credential"
              label={t("查询凭据", "Lookup credential")}
              value={credential}
              change={(id) => {
                setCredential(id);
                setSearched(false);
              }}
              options={[
                ...(!credential
                  ? [["", t("选择项目凭据", "Select a project credential")] as [string, string]]
                  : []),
                ...(owner?.keys ?? []).map(
                  (k) =>
                    [
                      k.id,
                      k.label + " · " + (k.active ? t("有效", "Active") : t("已吊销", "Revoked")),
                    ] as [string, string],
                ),
              ]}
            />
          </Field>
          <Field title={t("查询方式", "Find by")}>
            <Pick
              label={t("查询方式", "Find by")}
              test="recover-mode"
              value={mode}
              change={(x) => {
                setMode(x);
                setSearched(false);
              }}
              options={[
                ["key", t("稳定步骤键（幂等键）", "Stable step key (idempotency key)")],
                ["session", t("会话 ID · 候选列表", "Session ID · candidates")],
              ]}
            />
          </Field>
          <Field
            title={mode === "key" ? t("稳定步骤键", "Stable step key") : t("会话 ID", "Session ID")}
          >
            <input
              data-testid={mode === "key" ? "recover-key" : "recover-session"}
              autoComplete="off"
              spellCheck={false}
              value={mode === "key" ? keyValue : session}
              placeholder={mode === "key" ? "workflow-824/step-4" : "review-day"}
              onChange={(e) => {
                if (mode === "key") setKeyValue(e.target.value);
                else setSession(e.target.value);
                setSearched(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && enabled) setSearched(true);
              }}
            />
          </Field>
        </div>
        <div className="sb-actions sb-wrap">
          <Action
            primary
            small
            test="recover-search"
            disabled={!enabled}
            onPress={() => setSearched(true)}
          >
            <Search size={14} />
            {t("只读查询", "Look up receipt")}
          </Action>
        </div>
        {searched && (
          <div className="sdk-lookup-result" aria-live="polite" data-testid="recover-result">
            {error ? (
              <p className="sb-error">{reason(error, t)}</p>
            ) : !ids.length ? (
              <MissingReceipt scope={mode === "session" ? "session" : "key"} />
            ) : (
              <>
                <strong>
                  {mode === "key"
                    ? t("此步骤键的回执", "Receipts for this step key")
                    : t("会话候选 · 请核对具体步骤", "Session candidates · verify the intended step")}
                </strong>
                {ids.map((id) => {
                  const e = records?.get(id);
                  return e ? (
                    <button
                      type="button"
                      key={id}
                      className="sdk-lookup-hit"
                      data-testid={"recover-hit-" + id}
                      onClick={() => go("traces", id, { project })}
                    >
                      <span>
                        <b>{outcome(e, t)}</b>
                        <small>
                          {taskName(e.task, t)} · {e.session} · {time(e.submitted)} · {id}
                        </small>
                      </span>
                      <span>
                        {e.run ? (
                          <>
                            <RunBadge run={e.run} />
                            <OutputBadge run={e.run} />
                          </>
                        ) : e.rejected ? (
                          reason(e.rejected.reason, t)
                        ) : null}
                        <ArrowUpRight size={15} />
                      </span>
                    </button>
                  ) : null;
                })}
              </>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

export function SdkReceipts() {
  const { store, route } = useDesk(),
    t = useWords();
  const project = route.params.receiptProject ?? "";
  const entries = observations(store, project);
  return (
    <div className="sdk-receipts">
      <RecoveryLookup
        key={JSON.stringify([
          route.params.recoverProject,
          route.params.recoverKey,
          route.params.recoverSession,
        ])}
      />
      <RetentionDrill />
      <Panel>
        <div className="cp-filterbar">
          <ProjectPicker
            test="receipts-project"
            value={project}
            change={(id) =>
              go("sdk", route.id, { ...route.params, tab: "receipts", receiptProject: id })
            }
          />
          <small>
            {t("匹配", "Matching")} {entries.length}
          </small>
        </div>
        {entries.map((e) => (
          <div key={e.id} className="sdk-history-row">
            <button className="cp-activity" onClick={() => go("traces", e.id, { project: e.project })}>
              <span>
                <strong>
                  {taskName(e.task, t)} · {e.language}
                </strong>
                <small>
                  {store.projects.find((p) => p.id === e.project)?.name ?? e.project} ·{" "}
                  {e.session || "—"} · {e.id}
                  {e.run
                    ? " · " + e.run.resource.managerName + " · " + e.run.resource.externalId
                    : " · " + time(e.submitted)}
                </small>
              </span>
              {e.run ? (
                <>
                  <RunBadge run={e.run} />
                  {policyExit(e.run) && <small>{t("平台判定", "Platform decision")}</small>}
                  <OutputBadge run={e.run} />
                </>
              ) : (
                <Flag tone={e.queue?.state === "waiting" ? "warn" : "neutral"}>{outcome(e, t)}</Flag>
              )}
            </button>
            {e.run && (
              <Action
                small
                test={"sdk-retry-" + e.id}
                onPress={() => go("sdk", "", { project: e.project, replay: e.id })}
              >
                {t("重试原请求", "Retry original request")}
              </Action>
            )}
          </div>
        ))}
        {!entries.length && <Empty>{t("暂无 SDK 回执", "No SDK receipts yet")}</Empty>}
      </Panel>
    </div>
  );
}
