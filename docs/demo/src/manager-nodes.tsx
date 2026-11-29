import { ProjectPicker } from "./project-scope";
import { Activity, ChevronLeft, Cpu, Gauge, HardDrive, RefreshCw, Server } from "lucide-react";
import { useDesk, go } from "./context";
import { Definition, Empty, Flag, reason, useChange } from "./controls";
import { instancesFor } from "./control";
import {
  discoverNodes,
  resourceGate,
  sourceIdentity,
  verified,
  isAttached,
  type Manager,
} from "./infrastructure";
import {
  allocated,
  backendNames,
  freshFor,
  heartbeat,
  metrics,
  status,
  type Metric,
  type Resource,
  type Store,
} from "./model";
import { Trend } from "./chart";
import { Action, age, Badge, metricName, Panel, Pick, time, useWords, type T } from "./ui";

export function reportedNodes(s: Store, manager: Manager) {
  const key = sourceIdentity(manager);
  return s.resources.filter((node) => node.managerId === manager.id && node.sourceKey === key);
}

function remaining(cap: number, used: number) {
  return Math.max(0, cap - used);
}

export function fleetCapacity(store: Store, nodes: Resource[]) {
  const capacity = { cpu: 0, memory: 0, disk: 0 };
  const reserved = { ...capacity };
  const free = { ...capacity };
  let ready = 0,
    metered = 0;
  for (const node of nodes) {
    const used = allocated(store, node.id);
    const admitted = !resourceGate(store, node) && status(node, store.clock) === "ready";
    if (admitted) ready++;
    if (isAttached(node.backend)) continue;
    metered++;
    for (const m of metrics) {
      capacity[m] += node.capacity[m];
      reserved[m] += used[m];
      if (admitted) free[m] += remaining(node.capacity[m], used[m]);
    }
  }
  return { capacity, reserved, free, ready, metered };
}

const unit = (m: Metric) => (m === "cpu" ? "vCPU" : "GiB");

function sourceLabel(m: Manager, node: Resource, t: T) {
  if (m.kind === "ssh")
    return node.collector === "ssh"
      ? t("SSH 连接通道", "SSH connector channel")
      : t("SSH 执行器节点", "SSH runner node");
  return {
    local: t("工作站执行器", "Workstation runner"),
    docker: t("Docker 节点", "Docker node"),
    kubernetes: t("Kubernetes 节点", "Kubernetes node"),
    firecracker: t("KVM 宿主节点", "KVM host node"),
    windows: t("虚拟化节点", "Hypervisor node"),
  }[m.kind];
}

function sampledValue(node: Resource, m: Metric, pct: number | undefined) {
  if (pct === undefined || !node.measuredCapacity) return "—";
  const limit = node.measuredCapacity[m];
  if (m === "cpu") return pct + "%";
  return ((limit * pct) / 100).toFixed(1) + " / " + limit + " GiB";
}

function NodeState({ node }: { node: Resource }) {
  const { store } = useDesk(),
    t = useWords();
  const gate = resourceGate(store, node);
  if (gate)
    return (
      <Flag tone="warn">
        {gate === "resourceRecheck" ? t("待重新上报", "Report required") : reason(gate, t)}
      </Flag>
    );
  return <Badge state={status(node, store.clock)} />;
}

function Capacity({ data }: { data: ReturnType<typeof fleetCapacity> }) {
  const t = useWords();
  return (
    <Panel className="cp-capacity" test="manager-capacity">
      <div className="sb-cardhead">
        <h2>
          <Gauge size={17} />
          {t("节点调度容量", "Node scheduling capacity")}
        </h2>
        <small>{t("已预留 / 上报预算", "Reserved / reported budget")}</small>
      </div>
      {!data.metered ? (
        <p className="cp-inset-note">
          {t(
            "当前没有上报可预留容量的托管节点。本机与 SSH 作业按并发计量。",
            "No managed capacity is reported here. Workstation and SSH jobs use project concurrency.",
          )}
        </p>
      ) : (
        <div className="cp-cap-meters">
          {metrics.map((m) => {
            const total = data.capacity[m],
              used = data.reserved[m];
            return (
              <div key={m} data-testid={"manager-capacity-" + m}>
                <div>
                  <strong>{metricName(m, t)}</strong>
                  <code>
                    {used} / {total} {unit(m)}
                  </code>
                </div>
                <i>
                  <b style={{ width: (total ? Math.min(100, (100 * used) / total) : 0) + "%" }} />
                </i>
                <small>
                  {t("就绪节点可用", "Available on ready nodes")} {data.free[m]} {unit(m)}
                </small>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

function NodeDetail({
  node,
  manager,
  choices,
  select,
}: {
  node: Resource;
  manager: Manager;
  choices: Resource[];
  select: (id: string) => void;
}) {
  const { store, route } = useDesk(),
    t = useWords();
  const ownerScope = route.params.nodeActivityProject ?? "";
  const managed = !isAttached(node.backend),
    boxes = instancesFor(store).filter(
      (i) => i.resourceId === node.id && i.run?.receipt?.placement !== "unconfirmed",
    ),
    runs = store.runs.filter((r) => r.resource.id === node.id && r.receipt?.placement !== "unconfirmed");
  const owners = store.projects
    .map((p) => ({
      p,
      boxes: boxes.filter((i) => i.project === p.id).length,
      runs: runs.filter((r) => r.request.project === p.id).length,
    }))
    .filter((row) => row.boxes || row.runs);
  const currentSource = node.sourceKey === sourceIdentity(manager);
  const latest = node.samples.at(-1);
  const free = fleetCapacity(store, [node]).free;
  const used = allocated(store, node.id);
  const canSample = Boolean(node.measuredCapacity && latest);
  const recent = canSample ? node.samples.slice(-8).reverse() : [];
  const profileNames = node.profiles.map((b) => backendNames[b]).join(" · ") || "—";
  return (
    <div className="manager-node-detail" data-testid="manager-node-detail">
      <button className="sb-back" data-testid="manager-nodes-back" onClick={() => select("")}>
        <ChevronLeft size={16} />
        {t("节点清单", "Node inventory")}
      </button>
      <div className="cp-two">
        <Panel>
          <div className="sb-cardhead">
            <h2>
              <Server size={17} />
              {node.name}
            </h2>
            <NodeState node={node} />
          </div>
          <div className="cp-padded">
            <Definition
              items={[
                [t("节点 ID", "Node ID"), node.id],
                [t("上报位置", "Reported endpoint"), node.address],
                [t("计量范围", "Measurement scope"), sourceLabel(manager, node, t)],
                [
                  t("管理器代次", "Manager revision"),
                  "v" +
                    node.managerRevision +
                    (currentSource ? "" : " · " + t("历史端点", "Previous endpoint")),
                ],
                [t("节点运行类型", "Reported runtimes"), profileNames],
                [
                  t("工作区文件传输", "Workspace file transfer"),
                  node.collector === "runner"
                    ? t("可导入源码副本、暂存并下载产物", "Source import and output delivery available")
                    : t(
                        "仅命令通道，可使用原目标目录",
                        "Existing directory access through the command channel",
                      ),
                ],
                [
                  t("命令运行时限", "Command runtime limit"),
                  node.collector === "runner"
                    ? t("由执行器核对停止回执", "Stop acknowledged by the runner")
                    : t("此通道无法确认远端进程停止", "This channel cannot confirm a remote stop"),
                ],
                [
                  t("最近心跳", "Last heartbeat"),
                  node.seen === null ? "—" : time(node.seen) + " · " + age(store.clock, node.seen, t),
                ],
                [
                  t("最新样本", "Latest sample"),
                  canSample && latest
                    ? time(latest.at) + " · " + age(store.clock, latest.at, t)
                    : t("未知", "Unknown"),
                ],
                [
                  t("证据范围", "Evidence coverage"),
                  [
                    t("命令回执", "Command receipt"),
                    node.capture.workspaceDiff ? t("工作区差异", "Workspace diffs") : "",
                    node.capture.egress ? t("出口连接", "Egress connections") : "",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ],
              ]}
            />
          </div>
        </Panel>
        {canSample ? (
          <div className="manager-trend" data-testid="manager-node-trend">
            <Trend
              key={node.id}
              selected={node}
              resources={choices}
              select={select}
              clock={store.clock}
            />
          </div>
        ) : (
          <Panel>
            <div className="sb-cardhead">
              <h2>
                <Activity size={17} />
                {t("节点利用率", "Node utilization")}
              </h2>
            </div>
            <Empty>
              {manager.kind === "ssh"
                ? t(
                    "连接器上报调度通道。目标主机的 CPU、内存和磁盘尚无采集样本。",
                    "The connector reports scheduling channels. CPU, memory and disk samples for the target host are unavailable.",
                  )
                : t("当前没有可核对的利用率样本。", "Utilization samples are unavailable.")}
            </Empty>
          </Panel>
        )}
      </div>
      <Panel className="sb-listpanel">
        <div className="sb-cardhead">
          <h2>
            <Cpu size={17} />
            {t("实测与调度预算", "Measured usage and reservations")}
          </h2>
          {latest && store.clock - latest.at > freshFor && (
            <Flag tone="warn">{t("历史样本", "Stale sample")}</Flag>
          )}
        </div>
        <div className="sb-table-scroll">
          <table className="sb-table" data-testid="manager-node-budget">
            <thead>
              <tr>
                {[
                  t("指标", "Metric"),
                  t("最近实测", "Last measured"),
                  t("采样分母", "Sample basis"),
                  t("节点预算", "Node budget"),
                  t("已预留", "Reserved"),
                  t("可再分配", "Available"),
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metrics.map((m) => (
                <tr key={m}>
                  <td>{metricName(m, t)}</td>
                  <td>{sampledValue(node, m, latest?.[m])}</td>
                  <td>{node.measuredCapacity ? node.measuredCapacity[m] + " " + unit(m) : "—"}</td>
                  <td>{managed ? node.capacity[m] + " " + unit(m) : "—"}</td>
                  <td>{managed ? used[m] + " " + unit(m) : "—"}</td>
                  <td>{managed ? free[m] + " " + unit(m) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {owners.length > 0 && (
        <Panel className="sb-listpanel">
          <div className="sb-cardhead">
            <h2>
              <Activity size={17} />
              {t("此节点上的项目", "Projects on this node")}
            </h2>
          </div>
          <div className="cp-filterbar">
            <ProjectPicker
              test="node-activity-project"
              value={ownerScope}
              change={(nodeActivityProject) =>
                go("managers", manager.id, { ...route.params, nodeActivityProject })
              }
            />
          </div>
          <div className="sb-table-scroll">
            <table className="sb-table">
              <thead>
                <tr>
                  <th>{t("项目", "Project")}</th>
                  <th>{t("沙箱实例", "Sandbox instances")}</th>
                  <th>{t("操作记录", "Operations")}</th>
                </tr>
              </thead>
              <tbody>
                {owners
                  .filter((row) => !ownerScope || row.p.id === ownerScope)
                  .map(({ p, boxes, runs }) => (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.name}</strong>
                      </td>
                      <td>
                        <button
                          className="sb-link"
                          onClick={() =>
                            go("instances", "", {
                              project: p.id,
                              manager: manager.id,
                              resource: node.id,
                            })
                          }
                        >
                          {boxes}
                        </button>
                      </td>
                      <td>
                        <button
                          className="sb-link"
                          data-testid={"node-runs-" + p.id}
                          onClick={() =>
                            go("traces", "", { project: p.id, manager: manager.id, resource: node.id })
                          }
                        >
                          {runs}
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {ownerScope && !owners.some((row) => row.p.id === ownerScope) && (
            <Empty>
              {t("该项目在此节点上暂无记录。", "This project has no activity on this node.")}
            </Empty>
          )}
        </Panel>
      )}
      {recent.length > 0 && (
        <Panel className="sb-listpanel">
          <div className="sb-cardhead">
            <h2>
              <Activity size={17} />
              {t("最近采样", "Recent samples")}
            </h2>
            <small>{sourceLabel(manager, node, t)}</small>
          </div>
          <div className="sb-table-scroll">
            <table className="sb-table" data-testid="manager-node-samples">
              <thead>
                <tr>
                  <th>{t("采样时间", "Sample time")}</th>
                  {metrics.map((m) => (
                    <th key={m}>{metricName(m, t)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recent.map((v) => (
                  <tr key={v.at}>
                    <td>{time(v.at)}</td>
                    {metrics.map((m) => (
                      <td key={m}>{sampledValue(node, m, v[m])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

export function ManagerNodes({ manager, nodes }: { manager: Manager; nodes: Resource[] }) {
  const { route, store, commit, notify } = useDesk(),
    t = useWords(),
    apply = useChange();
  const key = sourceIdentity(manager);
  const current = nodes.filter((r) => r.sourceKey === key),
    past = nodes.filter((r) => r.sourceKey !== key);
  const historical = route.params.reports === "history";
  const usedBy = route.params.nodeProject ?? "";
  const usedNodes = usedBy ? new Set(instancesFor(store, usedBy).map((i) => i.resourceId)) : undefined;
  const selected = nodes.find((r) => r.id === route.params.node);
  const selectable = selected
    ? nodes.filter((r) => r.sourceKey === selected.sourceKey)
    : historical
      ? past
      : current;
  const rows = usedNodes ? selectable.filter((n) => usedNodes.has(n.id)) : selectable;
  const update = (params: Record<string, string>) =>
    go("managers", manager.id, {
      ...route.params,
      tab: "nodes",
      ...params,
    });
  const select = (id: string) => update({ node: id, nodeActivityProject: "" });
  const sampleTargets = (selected ? [selected] : selectable).filter(
    (r) =>
      r.collector === "runner" &&
      !resourceGate(store, r) &&
      r.seen !== null &&
      status(r, store.clock) !== "stale",
  );
  return (
    <>
      <div className="manager-tools">
        <strong>
          {manager.kind === "ssh"
            ? t("连接器上报通道", "Connector-reported channels")
            : t("管理器自动上报", "Provider-reported inventory")}
        </strong>
        <div className="sb-actions sb-wrap">
          <Action
            small
            test="manager-sync"
            disabled={!verified(manager)}
            onPress={() => {
              if (apply((s) => discoverNodes(s, manager.id)))
                notify(t("节点报告已同步", "Node inventory synchronized"));
            }}
          >
            <RefreshCw size={15} />
            {t("同步节点", "Sync nodes")}
          </Action>
          <Action
            small
            test="manager-sample"
            disabled={!sampleTargets.length}
            onPress={() => {
              const ids = new Set(sampleTargets.map((r) => r.id));
              commit((s) => heartbeat(s, undefined, ids));
              notify(t("已更新节点采样", "Node samples updated"));
            }}
          >
            <Activity size={15} />
            {t("模拟采样", "Sample metrics")}
          </Action>
        </div>
      </div>
      {route.params.node ? (
        selected ? (
          <NodeDetail node={selected} manager={manager} choices={selectable} select={select} />
        ) : (
          <Panel>
            <Empty
              action={
                <Action onPress={() => select("")}>{t("查看节点清单", "View node inventory")}</Action>
              }
            >
              {t("此管理器没有该节点的上报记录。", "This manager has no report for that node.")}
            </Empty>
          </Panel>
        )
      ) : (
        <>
          <Capacity data={fleetCapacity(store, selectable)} />
          <Panel className="sb-listpanel">
            <div className="sb-cardhead">
              <h2>
                <HardDrive size={17} />
                {historical
                  ? t("历史节点报告", "Past node reports")
                  : t("节点清单", "Node inventory")}{" "}
                <em>{rows.length}</em>
              </h2>
              <ProjectPicker
                test="nodes-project"
                label={t("按项目使用记录筛选节点", "Filter nodes by project activity")}
                allLabel={t("全部使用项目", "All usage projects")}
                value={usedBy}
                change={(nodeProject) => update({ nodeProject })}
              />
              {(past.length > 0 || historical) && (
                <Pick
                  test="manager-report-scope"
                  label={t("上报范围", "Report scope")}
                  value={historical ? "history" : "current"}
                  options={[
                    ["current", t("当前端点", "Current endpoint")],
                    ["history", t("历史端点", "Previous endpoints")],
                  ]}
                  change={(v) => update({ reports: v === "history" ? v : "" })}
                />
              )}
            </div>
            <div className="sb-table-scroll">
              <table className="sb-table manager-table">
                <thead>
                  <tr>
                    {[
                      t("节点 / 上报位置", "Node / endpoint"),
                      t("准入状态", "Admission"),
                      t("运行类型", "Runtimes"),
                      "CPU",
                      t("内存", "Memory"),
                      t("磁盘", "Disk"),
                      t("采样时间", "Sample time"),
                    ].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((node) => {
                    const sample = node.samples.at(-1),
                      used = allocated(store, node.id);
                    return (
                      <tr key={node.id}>
                        <td>
                          <button
                            className="sb-node"
                            data-testid={"manager-node-" + node.id}
                            onClick={() => select(node.id)}
                          >
                            <span className="sb-node-icon">
                              <Server size={17} />
                            </span>
                            <span>
                              <strong>{node.name}</strong>
                              <small>{node.address}</small>
                            </span>
                          </button>
                        </td>
                        <td>
                          <NodeState node={node} />
                          <small className="cp-sub">{sourceLabel(manager, node, t)}</small>
                        </td>
                        <td>
                          <span className="fabric-tags">
                            {node.profiles.map((b) => (
                              <code key={b}>{backendNames[b]}</code>
                            ))}
                          </span>
                        </td>
                        {metrics.map((m) => (
                          <td key={m}>
                            {sampledValue(node, m, sample?.[m])}
                            <small className="cp-sub">
                              {!isAttached(node.backend)
                                ? t("预留", "Reserved") +
                                  " " +
                                  used[m] +
                                  " / " +
                                  node.capacity[m] +
                                  " " +
                                  unit(m)
                                : t("按作业并发计量", "Job concurrency only")}
                            </small>
                          </td>
                        ))}
                        <td>
                          {sample ? (
                            <>
                              {time(sample.at)}
                              <small className="cp-sub">{age(store.clock, sample.at, t)}</small>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <Empty>
                {usedBy
                  ? t(
                      "此项目在当前节点范围中没有使用记录。",
                      "This project has no activity on these nodes.",
                    )
                  : historical
                    ? t("暂无历史节点报告。", "No previous node reports.")
                    : verified(manager)
                      ? t(
                          "等待管理器上报节点，可同步最新清单。",
                          "Awaiting a node report. Sync to request the current inventory.",
                        )
                      : t(
                          "验证管理器连接后，将自动获取节点与容量。",
                          "Verify the connection to discover nodes and their capacity.",
                        )}
              </Empty>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
