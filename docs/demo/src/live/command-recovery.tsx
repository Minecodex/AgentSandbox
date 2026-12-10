import { useEffect, useState } from "react";
import { Action, useWords } from "../ui";
import { Input, Badge } from "./shared";
import { projectPath, stamp, type LiveApi } from "./api";
interface Status {
  running: boolean;
  exit_code: number | null;
  started_at?: string | null;
  finished_at?: string | null;
}
export function CommandRecovery({
  api,
  project,
  box,
  original,
  expanded,
  targetFields,
  notify,
}: {
  api: LiveApi;
  project: string;
  box: string;
  original: string;
  expanded?: boolean;
  targetFields?: React.ReactNode;
  notify: (s: string) => void;
}) {
  const t = useWords(),
    [id, setId] = useState(original),
    [status, setStatus] = useState<Status | null>(null);
  const [cursor, setCursor] = useState(0),
    [logs, setLogs] = useState(""),
    [busy, setBusy] = useState(false),
    [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    setId(original);
    setStatus(null);
    setCursor(0);
    setLogs("");
  }, [original, box]);
  const path =
    projectPath(project) + "/environments/" + encodeURIComponent(box) + "/commands/" + encodeURIComponent(id);
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  };
  const contents = (
    <>
      <div className={expanded ? "sdk-lookup-fields" : "live-form"}>
        {targetFields}
        <Input
          label={t("原生命令 ID", "Native command ID")}
          value={id}
          disabled={busy}
          set={(v) => {
            setId(v);
            setStatus(null);
            setLogs("");
            setCursor(0);
          }}
        />
        {expanded && (
          <Input
            label={t("后台日志字节位置", "Log byte cursor")}
            type="number"
            value={String(cursor)}
            set={(v) => {
              setCursor(Math.max(0, Math.floor(Number(v) || 0)));
              setLogs("");
            }}
          />
        )}
      </div>
      <div className="live-form">
        <div className="live-toolbar">
          <Action
            small
            disabled={busy || !box || !id || !api.token}
            onPress={() =>
              act(async () => {
                setStatus(await api.json<Status>(path + "/status"));
                setChecked(new Date().toISOString());
              })
            }
          >
            {t("查询原命令", "Query original command")}
          </Action>
          <Action
            small
            disabled={busy || !box || !id || !api.token}
            onPress={() =>
              act(async () => {
                const r = await api.raw(path + "/logs?cursor=" + cursor);
                const raw = r.headers.get("execd-commands-tail-cursor");
                const next = Number(raw);
                if (raw === null || !Number.isSafeInteger(next) || next < cursor)
                  throw Error(t("日志游标无效", "Invalid log cursor"));
                const text = await r.text();
                setLogs((old) => old + text);
                setCursor(next);
              })
            }
          >
            {t("读取新增日志", "Read new log bytes")}
          </Action>
          <Action
            small
            disabled={busy || !box || !id || !api.token}
            onPress={() =>
              act(async () => {
                await api.json(path + "/interrupt", "POST", {});
                notify(
                  t(
                    "中断已受理，请查询原命令确认退出",
                    "Interrupt accepted. Query the original command to confirm exit",
                  ),
                );
              })
            }
          >
            {t("中断原命令", "Interrupt original command")}
          </Action>
        </div>
        {status && (
          <p role="status">
            <Badge
              state={
                status.running
                  ? "running"
                  : status.exit_code === 0
                    ? "succeeded"
                    : status.exit_code === null
                      ? "cancelled"
                      : "failed"
              }
            />{" "}
            · {t("退出码", "Exit code")} {status.exit_code ?? "—"} · {stamp(checked)}
          </p>
        )}
        {logs && <pre className="live-code">{logs}</pre>}
        <small>
          {t("UTF-8 字节游标", "UTF-8 byte cursor")} {cursor}
        </small>
      </div>
    </>
  );
  return expanded ? (
    contents
  ) : (
    <details>
      <summary>{t("按原命令 ID 查回", "Recover by original command ID")}</summary>
      {contents}
    </details>
  );
}
