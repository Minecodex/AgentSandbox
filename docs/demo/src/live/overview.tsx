import {
  Activity,
  CircleAlert,
  CircleCheck,
  Gauge,
  Layers3,
  RefreshCw,
  Server,
  Workflow,
} from "lucide-react";
import { Action, Panel, Title, useWords } from "../ui";
import { Empty } from "../controls";
import { go } from "../context";
import { Scope, type Props } from "./shared";
import {
  Kpis,
  StateFlag,
  drivers,
  holding,
  managerState,
  needsAttention,
  deliveryState,
  resultState,
  textTime,
} from "./presentation";
import { Capacity } from "./capacity";
import { Trends } from "./metrics";

export function Overview({ api, data, route, filter, refresh }: Props) {
  const t = useWords(),
    recent = route.params.recentProject || "",
    attention = route.params.attentionProject || "";
  const nodes = data.managers
    .filter((m) => managerState(m) === "verified")
    .flatMap((m) => (m.report.nodes || []).filter((n) => n.schedulable !== false));
  const recentOps = data.ops.filter((o) => !recent || o.project_id === recent);
  const issues = data.ops.filter((o) => (!attention || o.project_id === attention) && needsAttention(o));
  const rejected = data.rejections.filter((r) => !attention || r.project_id === attention);
  const unavailable = data.managers.filter(
    (m) =>
      managerState(m) !== "verified" &&
      (!attention || data.projects.find((p) => p.id === attention)?.config.manager_ids?.includes(m.id)),
  );
  const projectName = (id: string) => data.projects.find((p) => p.id === id)?.name || id;
  return (
    <>
      <Title
        heading={t("运行总览", "Operations overview")}
        detail={t(
          "查看全平台的管理器健康、节点容量、在用沙箱和待核对的执行。",
          "Monitor managers, node capacity, active sandboxes and executions across the platform.",
        )}
      >
        <Action onPress={refresh}>
          <RefreshCw size={15} />
          {t("刷新采样", "Refresh metrics")}
        </Action>
        <Action primary onPress={() => go("managers")}>
          <Server size={15} />
          {t("查看管理器", "View managers")}
        </Action>
      </Title>
      <Kpis
        icons
        items={[
          {
            icon: Server,
            label: t("已接入管理器", "Connected managers"),
            value: data.managers.length,
            tone: "blue",
          },
          {
            icon: CircleCheck,
            label: t("就绪节点", "Ready nodes"),
            value: new Set(nodes.map((n) => n.id)).size,
            tone: "green",
          },
          {
            icon: Layers3,
            label: t("在用沙箱", "Active sandboxes"),
            value: data.stats?.active_sandboxes ?? data.envs.filter((e) => holding(e.state)).length,
            tone: "violet",
          },
          {
            icon: Activity,
            label: t("待交付追踪", "Pending evidence delivery"),
            value: data.stats?.pending_evidence ?? data.ops.filter((o) => o.attempt_id && deliveryState(o) !== "complete").length,
            tone: "amber",
          },
        ]}
      />
      <div className="sb-overview-grid">
        <Trends api={api} managers={data.managers} />
        <Panel className="sb-fleet">
          <div className="sb-cardhead">
            <h2>
              <Gauge size={18} />
              {t("管理器健康", "Manager health")}
            </h2>
            <small>{t("可调度 / 已接入", "Verified / configured")}</small>
          </div>
          {Object.entries(drivers).map(([kind, [name, Icon]]) => {
            const rows = data.managers.filter((m) => m.kind === kind),
              good = rows.filter((m) => managerState(m) === "verified").length;
            return (
              <button
                className="sb-distribution"
                key={kind}
                onClick={() =>
                  go("managers", rows.length === 1 ? rows[0].id : "", {
                    kind,
                    tab: rows.length === 1 ? "nodes" : "",
                  })
                }
              >
                <Icon size={15} />
                <span>{name}</span>
                <i>
                  <b style={{ width: (rows.length ? (100 * good) / rows.length : 0) + "%" }} />
                </i>
                <strong>
                  {good} <small>/ {rows.length}</small>
                </strong>
              </button>
            );
          })}
        </Panel>
      </div>
      <Capacity data={data} />
      <div className="cp-two">
        {[true, false].map((alerts) => {
          const records = alerts ? issues : recentOps,
            label = alerts ? t("需要处理", "Needs attention") : t("最近执行", "Recent executions");
          return (
            <Panel key={label}>
              <div className="sb-cardhead">
                <h2>
                  {alerts ? <CircleAlert size={17} /> : <Workflow size={17} />} {label}{" "}
                  {alerts && <em>{issues.length + unavailable.length + rejected.length}</em>}
                </h2>
                {!alerts && (
                  <small>
                    {
                      recentOps.filter((r) => ["running", "provisioning", "unknown"].includes(resultState(r)))
                        .length
                    }{" "}
                    {t("项占用作业槽", "active job slots")}
                  </small>
                )}
              </div>
              <div className="cp-filterbar">
                <Scope
                  projects={data.projects}
                  value={alerts ? attention : recent}
                  set={(v) => filter({ [alerts ? "attentionProject" : "recentProject"]: v })}
                />
              </div>
              {alerts &&
                unavailable.slice(0, 6).map((m) => (
                  <button className="cp-activity" key={m.id} onClick={() => go("managers", m.id)}>
                    <span>
                      <strong>{m.name}</strong>
                      <small>{m.id}</small>
                    </span>
                    <StateFlag state={managerState(m)} />
                  </button>
                ))}
              {alerts &&
                rejected.slice(0, Math.max(0, 6 - unavailable.length)).map((r) => (
                  <button
                    key={r.request_id}
                    className="cp-activity"
                    onClick={() =>
                      go("traces", "", {
                        project: r.project_id,
                        session: r.session_id,
                        sessionProject: r.project_id,
                        tab: "sessions",
                      })
                    }
                  >
                    <span>
                      <strong>{r.operation_name}</strong>
                      <small>
                        {projectName(r.project_id)} · {r.request_id}
                      </small>
                    </span>
                    <StateFlag state="rejected" />
                  </button>
                ))}
              {records
                .slice(0, Math.max(0, 6 - (alerts ? unavailable.length + rejected.length : 0)))
                .map((o) => (
                  <button
                    className="cp-activity"
                    key={o.operation_id}
                    onClick={() => go("traces", o.operation_id, { project: o.project_id })}
                  >
                    <span>
                      <strong>{o.operation_name}</strong>
                      <small>
                        {projectName(o.project_id)} · {o.session_id} ·{" "}
                        {textTime(o.accepted_at || o.enqueued_at)}
                      </small>
                    </span>
                    <StateFlag
                      state={
                        alerts && deliveryState(o) !== "complete" && resultState(o) === "succeeded"
                          ? deliveryState(o)
                          : resultState(o)
                      }
                    />
                  </button>
                ))}
              {!records.length && !(alerts && (unavailable.length || rejected.length)) && (
                <Empty>
                  {alerts
                    ? t("当前范围没有待处理项", "Nothing needs attention")
                    : t("还没有执行记录", "No executions yet")}
                </Empty>
              )}
            </Panel>
          );
        })}
      </div>
    </>
  );
}
