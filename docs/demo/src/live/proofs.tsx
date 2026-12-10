import { useState } from "react";
import { Activity, ChevronDown, FileDiff, Network, Terminal } from "lucide-react";
import { Panel, useWords } from "../ui";
import { Empty, ViewTabs } from "../controls";
import type { Evidence } from "./api";
export function ProofBrowser({ events }: { events: Evidence[] }) {
  const t = useWords(),
    [tab, select] = useState("all");
  const files = events.filter((e) => e.kind === "file"),
    outputs = events.filter((e) => e.kind === "output"),
    net = events.filter((e) => e.kind === "network");
  const show = (items: Evidence[]) =>
    items.map((e) => <Proof key={e.source + "/" + e.source_seq} event={e} />);
  const split = !!files.length && !!(outputs.length || net.length) && tab === "all";
  const left = tab === "file" || tab === "all" ? files : [];
  const right = [
    ...(tab === "all" || tab === "output" ? outputs : []),
    ...(tab === "all" || tab === "network" ? net : []),
  ];
  return (
    <Panel className="behavior-evidence">
      <div className="sb-cardhead">
        <h2>
          <Activity size={17} />
          {t("操作与结果", "Actions and results")}
        </h2>
      </div>
      <ViewTabs
        test="proof-type"
        label={t("行为证据", "Evidence")}
        value={tab}
        change={select}
        options={[
          {
            id: "all",
            label: t("全部行为", "All activity"),
            count: files.length + outputs.length + net.length,
          },
          { id: "file", label: t("文件变化", "File changes"), count: files.length },
          { id: "output", label: t("命令输出", "Output"), count: outputs.length },
          { id: "network", label: t("网络访问", "Network"), count: net.length },
        ]}
      >
        <div className={"behavior-proofs " + (split ? "behavior-proofs-split" : "")}>
          {!!left.length && <div>{show(left)}</div>}
          {!!right.length && <div>{show(right)}</div>}
        </div>
        {!left.length && !right.length && (
          <Empty>{t("当前范围尚无已采集的行为证据", "No captured evidence in this view")}</Empty>
        )}
      </ViewTabs>
    </Panel>
  );
}
function Proof({ event: e }: { event: Evidence }) {
  const t = useWords(),
    [expanded, setExpanded] = useState(true),
    file = e.kind === "file",
    net = e.kind === "network";
  const Icon = file ? FileDiff : net ? Network : Terminal;
  return (
    <article className="behavior-proof-item">
      <button className="behavior-proof-head" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="sb-event-icon">
          <Icon size={16} />
        </span>
        <span>
          <small>
            {file
              ? t("工作区文件", "Workspace file")
              : net
                ? t("网络目的地", "Destination")
                : t("执行输出", "Command output")}
          </small>
          <strong>{file ? e.path : net ? e.summary : t("命令输出", "Output")}</strong>
        </span>
        <ChevronDown size={15} />
      </button>
      {expanded && (
        <div className="behavior-proof-body">
          {file ? (
            <>
              <div className="behavior-diff">
                <pre className="asb-before">{e.before ?? "∅"}</pre>
                <pre className="asb-after">{e.after ?? "∅"}</pre>
              </div>
              <p>
                {e.capture_method === "file_api"
                  ? t("文件 API 操作前后的变化", "Changes around a file API operation")
                  : t("命令执行期间的工作区净变化", "Net workspace changes during execution")}
              </p>
            </>
          ) : (
            <pre className="behavior-output">
              {e.summary || "—"}
              {e.stderr ? "\n" + e.stderr : ""}
            </pre>
          )}
        </div>
      )}
    </article>
  );
}
