import { useWords } from "../ui";
import { stamp, type Evidence } from "./api";
export function EvidenceCard({ event: e }: { event: Evidence }) {
  const t = useWords();
  return (
    <article className="live-event">
      <small>
        {e.source} · {stamp(e.occurred_at)}
      </small>
      <strong>{e.path || e.kind}</strong>
      {e.kind === "file" && (
        <small>
          {e.capture_method === "file_api"
            ? t(
                "文件 API 操作前后的变化",
                "Changes around a file API operation",
              )
            : e.capture_method === "workspace_snapshot"
              ? t(
                  "命令执行期间的工作区净变化",
                  "Net workspace changes during execution",
                )
              : t(
                  "文件变化，采集方式未知",
                  "File changes, capture method unknown",
                )}
        </small>
      )}
      {e.kind === "file" ? (
        <div className="live-diff">
          <pre>{e.before ?? "∅"}</pre>
          <pre>{e.after ?? "∅"}</pre>
        </div>
      ) : (
        <pre>
          {e.summary || "—"}
          {e.stderr ? "\n" + e.stderr : ""}
        </pre>
      )}
    </article>
  );
}
