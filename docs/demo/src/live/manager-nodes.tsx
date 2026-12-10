import { Cpu, RefreshCw, Server } from "lucide-react";
import { Action, Panel, useWords } from "../ui";
import { Flag } from "../controls";
import { go } from "../context";
import { Table, type Props } from "./shared";
import { Capacity } from "./capacity";
import { Trends } from "./metrics";
import { CellName, managerState, runtimeName, textTime } from "./presentation";
import { gib, type Manager } from "./api";

export function ReportedNodes({ manager: m, ...props }: Props & { manager: Manager }) {
  const t = useWords(),
    nodes = m.report.nodes || [],
    selected = nodes.find((n) => n.id === props.route.params.node);
  if (selected)
    return (
      <>
        <button className="sb-back" onClick={() => props.filter({ node: "" })}>
          {t("返回节点清单", "Back to nodes")}
        </button>
        <div className="cp-two">
          <Panel>
            <div className="sb-cardhead">
              <h2>
                <Server size={17} />
                {selected.name || selected.id}
              </h2>
            </div>
            <div className="cp-padded">
              <dl className="live-def">
                {[
                  [t("节点 ID", "Node ID"), selected.id],
                  [t("测量范围", "Metric scope"), selected.scope],
                  [
                    t("内存", "Memory"),
                    gib(selected.metrics.memory_used_bytes) +
                      " / " +
                      gib(selected.metrics.memory_total_bytes),
                  ],
                  [t("采样时间", "Sampled"), textTime(selected.sampled_at)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </Panel>
          <Trends api={props.api} managers={[{ ...m, report: { ...m.report, nodes: [selected] } }]} />
        </div>
        <Panel>
          <div className="sb-cardhead">
            <h2>{t("该节点关联的沙箱", "Sandboxes on this node")}</h2>
          </div>
          {props.data.envs
            .filter((e) => e.manager_id === m.id && e.node_id === selected.id)
            .map((e) => (
              <button
                key={e.sandbox_id}
                className="cp-activity"
                onClick={() => go("instances", e.sandbox_id, { project: e.project_id })}
              >
                <span>
                  <strong>{e.name}</strong>
                  <small>{e.sandbox_id}</small>
                </span>
              </button>
            ))}
        </Panel>
      </>
    );
  return (
    <>
      <div className="manager-tools">
        <strong>{t("管理器自动上报", "Manager reports")}</strong>
        <div className="sb-actions">
          <Action small onPress={props.refresh}>
            <RefreshCw size={14} />
            {t("刷新报告", "Refresh report")}
          </Action>
        </div>
      </div>
      <Capacity data={{ ...props.data, managers: [m] }} />
      <Panel className="sb-listpanel">
        <div className="sb-cardhead">
          <h2>
            <Cpu size={17} />
            {t("节点清单", "Nodes")} <em>{nodes.length}</em>
          </h2>
        </div>
        <Table
          headers={[
            t("节点 / 上报位置", "Node / reported placement"),
            t("准入状态", "Admission"),
            t("运行类型", "Verified runtimes"),
            "CPU",
            t("内存", "Memory"),
            t("磁盘", "Disk"),
            t("采样时间", "Sampled"),
          ]}
          rows={nodes.map((n) => ({
            key: n.id,
            cells: [
              <CellName
                icon={Server}
                name={n.name || n.id}
                detail={n.id}
                open={() => props.filter({ node: n.id })}
              />,
              <>
                <Flag tone={managerState(m) === "verified" && n.schedulable !== false ? "good" : "neutral"}>
                  {managerState(m) === "verified" && n.schedulable !== false
                    ? t("就绪", "Ready")
                    : t("仅报告", "Report only")}
                </Flag>
                <small className="cp-sub">{n.scope}</small>
              </>,
              <span className="fabric-tags">
                {(n.verified_runtimes || m.report.runtimes || []).map((r) => (
                  <code key={r}>{runtimeName(r)}</code>
                ))}
              </span>,
              n.metrics.cpu_percent == null ? "—" : n.metrics.cpu_percent.toFixed(1) + "%",
              gib(n.metrics.memory_used_bytes) + " / " + gib(n.metrics.memory_total_bytes),
              gib(n.metrics.disk?.used_bytes) + " / " + gib(n.metrics.disk?.total_bytes),
              textTime(n.sampled_at),
            ],
          }))}
        />
      </Panel>
    </>
  );
}
