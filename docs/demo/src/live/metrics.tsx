import { useState } from "react";
import { Trend, type TrendResource } from "../chart";
import { useWords } from "../ui";
import { useDetail } from "./shared";
import { type LiveApi, type Manager } from "./api";
type Sample = { sampled_at: string; metrics: NonNullable<Manager["report"]["nodes"]>[number]["metrics"] };
function percent(used?: number | null, total?: number | null) {
  return used != null && total && total > 0 ? Math.min(100, Math.max(0, (used * 100) / total)) : null;
}
export function Trends({ api, managers }: { api: LiveApi; managers: Manager[] }) {
  const t = useWords(),
    [chosen, select] = useState("");
  const nodes = managers.flatMap((m) =>
    (m.report.nodes || []).map((n) => ({
      id: JSON.stringify([m.id, n.id]),
      name: n.name || n.id,
      manager: m.id,
      node: n.id,
      sources:n.metrics.sources,
      measured:
        n.metrics.cpu_percent != null || n.metrics.memory_used_bytes != null || n.metrics.disk != null,
    })),
  );
  const node = nodes.find((n) => n.id === chosen) || nodes.find((n) => n.measured) || nodes[0];
  const { value, error } = useDetail(
    () =>
      node
        ? api.list<Sample>(
            "/admin/managers/" +
              encodeURIComponent(node.manager) +
              "/nodes/" +
              encodeURIComponent(node.node) +
              "/metrics?minutes=240",
          )
        : Promise.resolve([]),
    [api, node?.id],
  );
  const samples: TrendResource["samples"] = (value || []).map(({ sampled_at, metrics: m }) => ({
    at: Date.parse(sampled_at),
    cpu: m.cpu_percent ?? null,
    memory: percent(m.memory_used_bytes, m.memory_total_bytes),
    disk: percent(m.disk?.used_bytes, m.disk?.total_bytes),
  }));
  const selected = { id: node?.id || "", name: node?.name || "—", samples };
  const measured = samples.some((v) => v.cpu != null || v.memory != null || v.disk != null);
  return (
    <div className="asb-trend-wrap">
      <Trend
        resources={nodes.length ? nodes : [selected]}
        selected={selected}
        select={select}
        clock={Date.now()}
        windows={[30, 15, 60, 240]}
      />
      {(error || (samples.length > 0 && !measured)) && (
        <div className="asb-sample-note" role="status">
          {error || t("节点尚未上报利用率样本", "Utilization measurements have not been reported")}
        </div>
      )}
      {node?.sources?.disk && !measured && <p className="sb-help">{node.sources.disk==="node_stats_proxy_disabled"?t("Kubernetes 节点指标可从 Resource Metrics API 或启用的 kubelet summary 读取；节点磁盘需要 kubelet summary 权限。","Kubernetes utilization uses Resource Metrics API or enabled kubelet summary. Node disk metrics require kubelet summary access."):t("指标源或只读节点代理权限暂不可用，缺失值保留为空。","The metrics source or read-only node proxy permission is unavailable; missing values remain empty.")}</p>}
    </div>
  );
}
