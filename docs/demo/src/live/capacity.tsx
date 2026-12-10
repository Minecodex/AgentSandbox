import { Layers3 } from "lucide-react";
import { Panel, useWords } from "../ui";
import { holding, managerState } from "./presentation";
import type { Inventory, Manager } from "./api";
const units = ["cpu", "memory_gib", "disk_gib"] as const;
export function capacity(envs: Inventory["envs"], managers: Manager[], reservations?:Inventory["reservations"]) {
  const groups = new Map<
    string,
    { capacity: Record<string, number>; ready: boolean; held: Record<string, number> }
  >();
  for (const manager of managers) {
    if (!manager.report.capacity) continue;
    const id = manager.report.capacity_key || manager.id;
    const group = groups.get(id) ?? { capacity: manager.report.capacity, ready: false, held: {} };
    group.capacity = Object.fromEntries(
      units.map((k) => [k, Math.min(group.capacity[k] || 0, manager.report.capacity?.[k] || 0)]),
    );
    group.ready ||= managerState(manager) === "verified";
    if(reservations){for(const k of units)group.held[k]=(group.held[k]||0)+(reservations[manager.id]?.[k]||0);}
    else for (const env of envs.filter(
      (e) => e.manager_id === manager.id && e.origin === "created" && holding(e.state),
    ))
      for (const k of units) group.held[k] = (group.held[k] || 0) + (env.resources?.[k] || 0);
    groups.set(id, group);
  }
  return units.map((k) =>
    [...groups.values()].reduce(
      (a, g) => ({
        total: a.total + g.capacity[k],
        used: a.used + (g.held[k] || 0),
        free: a.free + (g.ready ? Math.max(0, g.capacity[k] - (g.held[k] || 0)) : 0),
      }),
      { total: 0, used: 0, free: 0 },
    ),
  );
}
export function Capacity({ data }: { data: Inventory }) {
  const t = useWords(),
    labels = ["CPU", t("内存", "Memory"), t("磁盘", "Disk")];
  return (
    <Panel className="cp-capacity">
      <div className="sb-cardhead">
        <h2>
          <Layers3 size={17} />
          {t("调度容量", "Scheduling capacity")}
        </h2>
        <small>{t("受管节点 · 已预留 / 报告容量", "Managed nodes · reserved / reported capacity")}</small>
      </div>
      <div className="cp-cap-meters">
        {capacity(data.envs, data.managers, data.reservations).map(({ total, used, free }, i) => {
          const unit = i === 0 ? "vCPU" : "GiB";
          return (
            <div key={unit + i}>
              <div>
                <strong>{labels[i]}</strong>
                <code>
                  {used.toLocaleString()} / {total.toLocaleString()} {unit}
                </code>
              </div>
              <i>
                <b style={{ width: (total ? Math.min(100, (100 * used) / total) : 0) + "%" }} />
              </i>
              <small>
                {t("就绪且接单节点的未预留量", "Unreserved on ready, admitted nodes")} ·{" "}
                {free.toLocaleString()} {unit}
              </small>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
