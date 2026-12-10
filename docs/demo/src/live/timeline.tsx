import { useState } from "react";
import { Activity, FileText, GitBranch } from "lucide-react";
import { Empty } from "../controls";
import {go} from "../context";
import { Action, Panel, duration, useWords } from "../ui";
import { useDetail, Badge } from "./shared";
import {InitializationTimeline} from "./workspace-runtime";
import {DataActivity} from "./data-activity";
import { EvidenceCard } from "./evidence";
import { projectPath, stamp, type LiveApi, type Operation, type Evidence } from "./api";
interface Receipt extends Partial<Operation> {
  request_id?: string;
  reason_code?: string;
  received_at?: string;
}
interface Timeline {
  summary: {
    data_channels?:number;
    created_sandboxes?:number;
    executed_operations: number;
    rejected_requests: number;
    waiting_calls: number;
    elapsed_ms: number;
    peak_concurrency: number;
    requests: number;
    failed_operations: number;
    changed_files: { sandbox_id: string; path: string; operation_id?:string }[];
    changed_files_truncated?:boolean;
    workspaces: number;
    observed_files: number;
  };
  retention: { expires_at: string };
  next_cursor:string|null;
  items: Array<{ kind: string; receipt: Receipt }>;
  events: Array<{
    kind: string;
    record_id?: string;
    occurred_at?: string;
    event?: Evidence & {
      operation_id: string;
      sandbox_id?: string;
      event_id: string;
    };
  }>;
}
export function SessionTimeline({
  api,
  session,
  query,
  label,
  open,
  projectLabel,
}: {
  api: LiveApi;
  session: string;
  query: string;
  label: string;
  projectLabel?:string;
  open: (v: Operation) => void;
}) {
  const t = useWords(),
    [filter, setFilter] = useState("all"),
    [cursors,setCursors]=useState([""]),[pageIndex,setPageIndex]=useState(0),
    [p, id] = session.split("/");
  const { value, error } = useDetail(
    () => api.json<Timeline>(projectPath(p) + "/sessions/" + encodeURIComponent(id) + "/timeline?limit=25&cursor="+encodeURIComponent(cursors[pageIndex]||"")),
    [api, p, id, cursors[pageIndex]],
  );
  if (error)
    return (
      <p role="alert" className="sb-error">
        {error}
      </p>
    );
  if (!value) return <p role="status">{t("正在读取会话行为", "Loading session activity")}</p>;
  const receipts = new Map(
    value.items.map((v) => [v.receipt.operation_id || v.receipt.request_id, v.receipt]),
  );
  const matches = (r: Receipt) =>
    (!query ||
      [
        r.operation_name,
        r.session_id,
        r.operation_id,
        r.request_id,
        r.session_labels?.find((v) => v.key === "title")?.value,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase())) &&
    (!label ||
      [...(r.labels || []), ...(r.session_labels || [])].some((v) =>
        (v.key + "=" + v.value).includes(label),
      ));
  const events = value.events.filter((v) => {
    const r = receipts.get(v.record_id || v.event?.operation_id);
    return (
      r &&
      matches(r) &&
      (filter === "all" ||
        (filter === "commands"
          ? v.event?.kind !== "file" && v.event?.kind !== "network"
          : v.event?.kind === filter))
    );
  });
  const names: Record<string, string> = {
    admitted: t("调用已受理", "Call accepted"),
    queued: t("进入队列", "Queued"),
    outcomeConfirmed: t("执行结果已确认", "Outcome confirmed"),
    rejected: t("调用被拒绝", "Call rejected"),
  };
  const spans = value.items.flatMap(({ receipt: r }) => {
    const start = Date.parse(r.execution?.started_at || "");
    const end = Date.parse(r.execution?.ended_at || r.execution?.confirmed_at || "");
    return Number.isFinite(start) && r.operation_id
      ? [{ r, start, end: Number.isFinite(end) ? Math.max(end, start) : Date.now() }]
      : [];
  });
  const first = spans.reduce((n, v) => Math.min(n, v.start), Infinity),
    last = spans.reduce((n, v) => Math.max(n, v.end), 0),
    span = Math.max(1, last - first);
  return (
    <section className="session-timeline live-session-summary">
      <div className="behavior-context">
        <span>
          {t("项目", "Project")} <b title={p}>{projectLabel||p}</b>
        </span>
        <span>
          {t("会话", "Session")} <code>{id}</code>
        </span>
        <span>
          {t("工作区", "Workspaces")} <b>{value.summary.workspaces}</b>
        </span>
      </div>
      <p className="sb-help">
        {t("记录保留至", "Retained until")} {stamp(value.retention.expires_at)}
      </p>
      <Panel className="timeline-metrics">
        {[
          [
            t("请求 / 已确认启动", "Requests / confirmed starts"),
            value.summary.requests + " / " + value.summary.executed_operations,
          ],
          [t("创建环境","Created sandboxes"),value.summary.created_sandboxes??0],
          [t("数据通道","Data channels"),value.summary.data_channels??0],
          [t("执行失败", "Failed executions"), value.summary.failed_operations],
          [t("准入拒绝", "Admission refusals"), value.summary.rejected_requests],
          [t("会话经过时间", "Elapsed session time"), duration(value.summary.elapsed_ms)],
        ].map(([label, n]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{n}</strong>
          </div>
        ))}
      </Panel>
      <InitializationTimeline api={api} project={p} session={id}/>
      <DataActivity api={api} params={{}} session={[p,id]}/>
      <Panel className="timeline-panel timeline-files">
        <div className="sb-cardhead">
          <h2>
            <FileText size={17} />
            {t("已观察到变化的文件", "Observed file changes")}
          </h2>
          <button className="sb-link" onClick={() => setFilter("file")}>
            {value.summary.observed_files} {t("个文件", "files")}
          </button>
        </div>
        {value.summary.changed_files?.length ? (
          <div className="timeline-file-paths">
            {value.summary.changed_files.map((f) => (
              <button
                key={f.sandbox_id + f.path}
                onClick={() => {
                  if(f.operation_id){go("traces",f.operation_id,{project:p});return;}
                  setFilter("file");
                  document.getElementById("session-behavior")?.scrollIntoView();
                }}
              >
                <code>{f.path}</code>
                <small>{f.sandbox_id}</small>
              </button>
            ))}
          </div>
        ) : (
          <Empty>{t("尚无已观察到的文件变化", "No observed file changes")}</Empty>
        )}
      </Panel>
      {!!spans.length && (
        <Panel className="timeline-panel">
          <div className="sb-cardhead">
            <h2>
              <GitBranch size={17} />
              {t("执行区间（当前页）", "Execution intervals (this page)")}
            </h2>
            <span className="timeline-peak">
              {t("已知峰值并行", "Observed peak concurrency")} {value.summary.peak_concurrency}
            </span>
          </div>
          <div className="timeline-ranges">
            {spans.map(({ r, start, end }) => (
              <button className="timeline-lane" key={r.operation_id} onClick={() => open(r as Operation)}>
                <span>
                  <b>{r.operation_name}</b>
                  <small>{r.sandbox_id}</small>
                </span>
                <span className="timeline-lane-track" aria-hidden="true">
                  <i
                    className={r.execution?.state === "failed" ? "is-failed" : ""}
                    style={{
                      left: ((start - first) / span) * 100 + "%",
                      width: (Math.max(end - start, 0) / span) * 100 + "%",
                    }}
                  />
                </span>
                <small>{duration(end - start)}</small>
              </button>
            ))}
          </div>
        </Panel>
      )}
      <Panel className="timeline-panel">
        <div className="sb-cardhead" id="session-behavior">
          <h2>
            <Activity size={17} />
            {t("会话行为时间线", "Session activity timeline")}
          </h2>
          <small>{t("按发生时间", "In time order")}</small>
        </div>
        <div className="cp-filterbar">
          {[
            ["all", t("全部", "All")],
            ["commands", t("执行", "Execution")],
            ["file", t("文件", "Files")],
            ["output", t("输出", "Output")],
            ["network", t("网络", "Network")],
          ].map(([key, n]) => (
            <button
              type="button"
              className={"sb-link " + (filter === key ? "asb-selected" : "")}
              aria-pressed={filter === key}
              key={key}
              onClick={() => setFilter(key)}
            >
              {n}
            </button>
          ))}
        </div>
        <ol className="live-timeline">
          {events.map((v, i) => {
            const r = receipts.get(v.record_id || v.event?.operation_id)!;
            return (
              <li
                key={v.event?.event_id || v.kind + "/" + v.record_id + "/" + i}
                data-event-kind={v.event?.kind || v.kind}
              >
                <div className="live-between">
                  <time>{stamp(v.occurred_at || v.event?.occurred_at)}</time>
                  <span>
                    {r.operation_name} · {r.sandbox_id || "—"}
                  </span>
                  {r.operation_id && (
                    <Action small onPress={() => open(r as Operation)}>
                      {t("查看操作", "View operation")}
                    </Action>
                  )}
                </div>
                {v.event ? (
                  <EvidenceCard event={v.event} />
                ) : (
                  <article className="live-event">
                    <strong>{names[v.kind] || v.kind}</strong>
                    {v.kind === "outcomeConfirmed" && r.execution && (
                      <span>
                        <Badge state={r.execution.state} /> · {t("退出码", "Exit code")}{" "}
                        {r.execution.exit_code ?? "—"}
                      </span>
                    )}
                    {r.reason_code && <p>{r.reason_code}</p>}
                  </article>
                )}
                {v.event?.kind === "file" && !!r.concurrent_command_ids?.length && (
                  <p className="sb-help" role="note">
                    {t("该观察区间有重叠命令", "This observation interval includes overlapping commands")} ·{" "}
                    {r.concurrent_command_ids.join(", ")}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {!events.length && (
          <p className="live-empty">{t("当前筛选没有行为记录", "No activity matches these filters")}</p>
        )}
        {value.items.some((v) => v.receipt.evidence?.state === "pending") && (
          <p role="status">
            {t(
              "行为材料仍在投递，时间线会自动更新",
              "Evidence delivery is pending. This timeline updates automatically",
            )}
          </p>
        )}
      </Panel>
      <div className="cp-pager"><small>{t("当前页请求", "Requests on this page")} {value.items.length} / {value.summary.requests}</small><Action small disabled={pageIndex===0} onPress={()=>setPageIndex(pageIndex-1)}>{t("上一页","Previous")}</Action><Action small disabled={!value.next_cursor} onPress={()=>{setCursors([...cursors.slice(0,pageIndex+1),value.next_cursor!]);setPageIndex(pageIndex+1)}}>{t("下一页","Next")}</Action></div>
    </section>
  );
}
