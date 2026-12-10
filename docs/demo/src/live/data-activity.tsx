import { useState } from "react";
import { Action, Panel, duration, useWords } from "../ui";
import { Table, useDetail, ServerPagination, type Props } from "./shared";
import { stamp, projectPath, type LiveApi } from "./api";
import { Tags } from "../label-ui";
import { go } from "../context";
interface Access {
  labels?: { key: string; value: string }[];
  sdk?: string | null;
  method?: string;
  id: string;
  project: string;
  session: string;
  kind: string;
  path: string;
  port: number | null;
  terminal: string | null;
  status: number | null;
  started: string;
  ended: string | null;
  bytes_in: number;
  bytes_out: number;
  reason: string | null;
  trace: { trace_id: string; span_id: string };
  manager_id?: string;
}
export function DataActivity({
  api,
  params,
  session,
}: {
  api: LiveApi;
  params: Record<string, string>;
  session?: [string, string];
}) {
  const t = useWords(),
    [cursors, setCursors] = useState([""]),
    [page, setPage] = useState(0);
  const query = new URLSearchParams({
    ...params,
    limit: "25",
    cursor: cursors[page] || "",
  });
  const result = useDetail(
    () =>
      api.json<{ items: Access[]; next_cursor: string | null }>(
        session
          ? projectPath(session[0]) +
              "/sessions/" +
              encodeURIComponent(session[1]) +
              "/access?limit=25&cursor=" +
              encodeURIComponent(cursors[page] || "")
          : "/admin/data-access?" + query,
      ),
    [api, JSON.stringify(params), session?.join("/"), cursors[page]],
  );
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>{t("服务与终端数据通道", "Service & terminal data channels")}</h2>
      </div>
      <p className="sb-help live-pad">
        {t(
          "这里记录通道的归属、地址、时间、状态和字节数；载荷不进入命令回执，观测索引不阻塞传输。SDK 每次连接产生独立 span。",
          "Channel ownership, destination, duration, status and byte counts are recorded. Payloads stay outside command receipts; indexing does not block transfer. Each connection has its own span.",
        )}
      </p>
      {result.error && <p role="alert">{result.error}</p>}
      <ServerPagination.Provider value={null}>
        <Table
          pagedExternally
          headers={[
            t("操作 / 目标", "Operation / destination"),
            t("会话 ID", "Session ID"),
            t("项目", "Project"),
            t("调用标签", "Call labels"),
            "SDK",
            t("状态", "Status"),
            t("耗时", "Duration"),
            t("入 / 出字节", "Bytes in / out"),
            "Trace",
            t("开始时间", "Started"),
          ]}
          rows={(result.value?.items || []).map((v) => ({
            key: v.id,
            cells: [
              <>
                <strong>
                  {v.kind === "terminal"
                    ? t("终端观察", "Observe terminal")
                    : v.status === 101
                      ? "WebSocket"
                      : v.method || "HTTP"}
                </strong>
                <code>
                  {v.kind === "terminal" ? v.terminal : `:${v.port}${v.path}`}
                </code>
              </>,
              <button
                className="sb-link"
                onClick={() =>
                  go("traces", "", {
                    tab: "sessions",
                    session: v.session,
                    sessionProject: v.project,
                    project: v.project,
                  })
                }
              >
                {v.session}
              </button>,
              v.project,
              <Tags values={v.labels || []} />,
              v.sdk || "—",
              <span>
                {v.status == null
                  ? v.ended
                    ? t("已断开", "Disconnected")
                    : t("连接中", "Connecting")
                  : String(v.status)}
                {v.reason && v.reason !== "channel_closed" && (
                  <small className="cp-sub">{v.reason}</small>
                )}
              </span>,
              v.ended
                ? duration(
                    Math.max(0, Date.parse(v.ended) - Date.parse(v.started)),
                  )
                : t("进行中", "Active"),
              `${v.bytes_in} / ${v.bytes_out}`,
              <code title={v.trace.trace_id + " / " + v.trace.span_id}>
                {v.trace.trace_id.slice(0, 12)}
              </code>,
              stamp(v.started),
            ],
          }))}
        />
      </ServerPagination.Provider>
      <div className="sb-footer-actions">
        <Action
          small
          disabled={page === 0}
          onPress={() => setPage((v) => v - 1)}
        >
          {t("上一页", "Previous")}
        </Action>
        <span>{page + 1}</span>
        <Action
          small
          disabled={!result.value?.next_cursor}
          onPress={() => {
            setCursors((v) => [
              ...v.slice(0, page + 1),
              result.value!.next_cursor!,
            ]);
            setPage((v) => v + 1);
          }}
        >
          {t("下一页", "Next")}
        </Action>
      </div>
    </Panel>
  );
}
