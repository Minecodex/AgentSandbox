import { Activity, ChevronLeft, Waypoints } from "lucide-react";
import { Action, Panel, Pick, Title, duration, useWords } from "../ui";
import { Empty, SearchField, ViewTabs } from "../controls";
import { TagFilter, Tags } from "../label-ui";
import { matchLabels, readLabelFilter, sessionTitle } from "../labels";
import { go } from "../context";
import { Scope, Table, type Props } from "./shared";
import {DataActivity} from "./data-activity";
import { SessionTimeline } from "./timeline";
import { TraceDialog } from "./observations";
import {
  CellLink,
  Kpis,
  StateFlag,
  matchesText,
  needsAttention,
  deliveryState,
  EvidenceState,
  resultState,
  sortedChoices,
  textTime,
} from "./presentation";
import { phase, title, type Operation } from "./api";

function confirmedTime(o: Operation) {
  if (!o.accepted_at || !o.execution?.confirmed_at) return null;
  return Math.max(0, Date.parse(o.execution.confirmed_at) - Date.parse(o.accepted_at));
}
export function Traces(props: Props) {
  const { data, scope, route, filter, api, notify } = props,
    t = useWords();
  const {
    q = "",
    title: searchTitle = "",
    tab = "operations",
    manager = "",
    node = "",
    state = "",
    evidence = "",
    sdk = "",
    session: id = "",
    detailTab = "activity",
  } = route.params;
  const stags = readLabelFilter(route.params.sessionTags),
    ctags = readLabelFilter(route.params.callTags);
  const scoped = data.ops.filter((r) => !scope || r.project_id === scope);
  const sessions = data.sessions.filter((r) => !scope || r.project === scope);
  const times = scoped
    .map(confirmedTime)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const activeFilters = !!(manager || node || state || evidence || sdk || ctags.length);
  const filtered = data.page ? scoped : scoped.filter(
    (r) =>
      matchesText(q, r.operation_name, r.session_id, title(r), r.operation_id) &&
      matchesText(searchTitle, title(r)) &&
      matchLabels(r.session_labels || [], stags) &&
      matchLabels(r.labels || [], ctags) &&
      (!state || resultState(r) === state) &&
      (!manager || r.placement?.manager_id === manager) &&
      (!node || r.placement?.node_id === node) &&
      (!sdk || (r.sdk || "unknown") === sdk) &&
      (!evidence || (evidence === "partial" ? r.evidence?.coverage_state === "limited" : deliveryState(r) === evidence)),
  );
  const bySession = new Set(filtered.map((r) => r.project_id + "/" + r.session_id));
  const rejected = data.rejections.filter((r) => !scope || scope === r.project_id);
  const rejectedMatches = rejected.filter(
    (r) =>
      !manager &&
      !node &&
      (!sdk || sdk === "unknown") &&
      !evidence &&
      (!state || state === "rejected") &&
      matchesText(
        q,
        r.operation_name,
        r.session_id,
        r.request_id,
        sessionTitle(r.session_id, r.session_labels || []),
      ) &&
      matchesText(searchTitle, sessionTitle(r.session_id, r.session_labels || [])) &&
      matchLabels(r.labels || [], ctags) &&
      matchLabels(r.session_labels || [], stags),
  );
  rejectedMatches.forEach((r) => bySession.add(r.project_id + "/" + r.session_id));
  const visibleSessions = data.page && tab==="sessions" ? sessions : sessions.filter(
    (s) =>
      bySession.has(s.project + "/" + s.id) ||
      (!activeFilters &&
        matchesText(q, s.id, sessionTitle(s.id, s.labels)) &&
        matchesText(searchTitle, sessionTitle(s.id, s.labels)) &&
        matchLabels(s.labels, stags)),
  );
  const projectName = (p: string) => data.projects.find((v) => v.id === p)?.name || p;
  const managerName = (m: string | undefined) => data.managers.find((v) => v.id === m)?.name || m || "—";
  const open = (o: Operation) => go("traces", o.operation_id, { ...route.params, project: o.project_id });
  const openSession = (project: string, id: string) =>
    go("traces", "", {
      ...route.params,
      tab: "sessions",
      session: id,
      sessionProject: project,
      detailTab: "",
    });
  const list = () => go("traces", "", { ...route.params, session: "", sessionProject: "", detailTab: "" });
  const selected = data.ops.find((r) => r.operation_id === route.id);
  const sessionProject = route.params.sessionProject || scope;
  const session = sessions.find((s) => s.id === id && s.project === sessionProject);
  const name = (op: Operation) => (
    <button className="sb-run-link asb-operation-name" onClick={() => open(op)}>
      <strong title={op.operation_name}>{op.operation_name}</strong>
    </button>
  );
  const table = (rows: Operation[], withRejections = false) => (
    <Table
      alwaysPage
      routePage={route.params}
      onPage={filter}
      headers={[
        t("操作名称", "Operation"),
        t("会话 ID", "Session ID"),
        t("归属项目", "Project"),
        t("调用标签", "Call labels"),
        t("管理器 / 节点", "Manager / node"),
        "SDK",
        t("执行状态", "Execution"),
        "Trace",
        t("确认耗时", "Time to outcome"),
        t("提交时间", "Submitted"),
      ]}
      rows={rows
        .map((o) => ({
          key: o.operation_id,
          cells: [
            name(o),
            <CellLink open={() => openSession(o.project_id, o.session_id)}>
              <code className="asb-id" title={o.session_id}>
                {o.session_id}
              </code>
            </CellLink>,
            projectName(o.project_id),
            <Tags values={o.labels || []} />,
            <CellLink
              open={() => o.placement?.manager_id && go("managers", o.placement.manager_id, { tab: "nodes" })}
            >
              {managerName(o.placement?.manager_id)}
              <small className="cp-sub">{o.placement?.node_id || "—"}</small>
            </CellLink>,
            o.sdk || "—",
            <StateFlag state={resultState(o)} />,
            <EvidenceState operation={o} />,
            confirmedTime(o) == null ? "—" : duration(confirmedTime(o)!),
            textTime(o.accepted_at || o.enqueued_at),
          ],
        }))
        .concat(
          withRejections
            ? rejectedMatches.map((r) => ({
                key: r.request_id,
                cells: [
                  <span title={r.reason_code}>
                    {r.operation_name}
                    <small className="cp-sub">{r.reason_code}</small>
                  </span>,
                  <CellLink open={() => openSession(r.project_id, r.session_id)}>{r.session_id}</CellLink>,
                  projectName(r.project_id),
                  <Tags values={r.labels} />,
                  "—",
                  "—",
                  <StateFlag state="rejected" />,
                  "—",
                  "—",
                  textTime(r.received_at),
                ],
              }))
            : [],
        )}
    />
  );
  if (route.id && !selected)
    return (
      <Empty action={<Action onPress={list}>{t("返回执行观测", "Back to observability")}</Action>}>
        {t("当前项目中没有此操作或记录已到期", "Operation not found or expired")}
      </Empty>
    );
  if (id && !session && !selected)
    return (
      <Empty action={<Action onPress={list}>{t("返回会话列表", "Back to sessions")}</Action>}>
        {t("当前项目中没有此会话或记录已到期", "Session not found or expired")}
      </Empty>
    );
  if (route.id && selected)
    return (
      <TraceDialog
        asPage
        api={api}
        item={selected}
        close={() => go("traces", "", route.params)}
        notify={notify}
      />
    );
  if (id && session)
    return (
      <>
        <button className="sb-back" onClick={list}>
          <ChevronLeft size={15} />
          {t("返回会话列表", "Back to sessions")}
        </button>
        <Title
          heading={sessionTitle(id, session.labels)}
          detail={t("会话行为时间线", "Session activity timeline")}
        >
          <Action
            test={detailTab === "operations" ? "timeline-tab-activity" : "timeline-tab-operations"}
            onPress={() => filter({ detailTab: detailTab === "operations" ? "activity" : "operations" })}
          >
            {detailTab === "operations"
              ? t("查看行为时间线", "View activity")
              : t("查看操作表", "View operations")}
          </Action>
        </Title>
        {detailTab === "operations" ? (
          <Panel className="sb-listpanel">
            {table(filtered.filter((o) => o.session_id === id && o.project_id === session.project))}
          </Panel>
        ) : (
          <SessionTimeline key={session.project + "/" + id} projectLabel={projectName(session.project)} api={api} session={session.project + "/" + id} query="" label="" open={open} />
        )}
      </>
    );
  const sample = sessions[0];
  return (
    <>
      <Title
        heading={t("执行观测", "Execution observability")}
        detail={t(
          "按会话核对执行、资源位置和异步证据。",
          "Inspect executions, placement and asynchronous evidence by session.",
        )}
      >
        {sample && (
          <Action onPress={() => openSession(sample.project, sample.id)}>
            <Activity size={15} />
            {t("查看最近会话", "Open latest session")}
          </Action>
        )}
        <Action primary onPress={() => go("sdk", "", { project: scope })}>
          <Waypoints size={16} />
          {t("发起执行", "Run via SDK")}
        </Action>
      </Title>
      <Kpis
        items={[
          { label: t("逻辑操作", "Operations"), value: data.stats?.operations ?? scoped.length },
          { label: t("会话", "Sessions"), value: data.stats?.sessions ?? sessions.length },
          {
            label: t("平台终态 P95", "Platform outcome P95"),
            value: data.stats?.p95_ms != null ? duration(data.stats.p95_ms) : times.length ? duration(times[Math.ceil(times.length * 0.95) - 1]) : "—",
          },
          {
            label: t("待交付追踪", "Pending evidence delivery"),
            value: data.stats?.pending_evidence ?? scoped.filter((o) => o.attempt_id && deliveryState(o) !== "complete").length,
          },
        ]}
      />
      <Panel className="sb-listpanel">
        <ViewTabs
          test="observe-tab"
          label={t("观测视图", "Observation views")}
          value={tab}
          change={(tab) => filter({ tab, session: "" })}
          options={[
            { id: "operations", label: t("操作记录", "Operations"), count: data.stats?.operations ?? scoped.length },
            {id:"services",label:t("服务与终端通道","Service & terminal channels")},
            { id: "sessions", label: t("按会话", "Sessions"), count: data.stats?.sessions ?? sessions.length },
            {
              id: "attention",
              label: t("需关注", "Needs attention"),
              count: (data.stats?.attention_operations ?? scoped.filter(needsAttention).length) + (data.stats?.rejections ?? rejected.length),
            },
          ]}
        >
          <div className="cp-filterbar">
            <Scope projects={data.projects} value={scope} set={(project) => filter({ project })} />
            <SearchField
              label={t("搜索会话、命令或 ID", "Search session, command or ID")}
              value={q}
              onChange={(q) => filter({ q })}
            />
            <SearchField
              label={t("筛选会话标题", "Filter session title")}
              value={searchTitle}
              onChange={(title) => filter({ title })}
            />
            <TagFilter
              scope="session"
              choices={sessions.flatMap((s) => s.labels)}
              selected={stags}
              change={(v) => filter({ sessionTags: v.length ? JSON.stringify(v) : "" })}
            />
            <TagFilter
              scope="call"
              choices={tab==="services"?(data.data_labels||[]):scoped.flatMap((o) => o.labels || [])}
              selected={ctags}
              change={(v) => filter({ callTags: v.length ? JSON.stringify(v) : "" })}
            />
            <Pick
              label={t("管理器筛选", "Filter manager")}
              value={manager}
              change={(manager) => filter({ manager, node: "" })}
              options={[
                ["", t("全部管理器", "All managers")],
                ...data.managers.map((m): [string, string] => [m.id, m.name]),
              ]}
            />
            <Pick
              label={t("节点筛选", "Filter node")}
              value={node}
              change={(node) => filter({ node })}
              options={[
                ["", t("全部节点", "All nodes")],
                ...sortedChoices(
                  scoped
                    .filter((o) => !manager || o.placement?.manager_id === manager)
                    .map((o) => o.placement?.node_id || ""),
                ).map((v): [string, string] => [v, v]),
              ]}
            />
            <Pick
              label={t("执行状态", "Execution state")}
              value={state}
              change={(state) => filter({ state })}
              options={[
                ["", t("全部执行状态", "All execution states")],
                ...sortedChoices([
                  ...scoped.map(resultState),
                  ...(tab === "attention" && rejected.length ? ["rejected"] : []),
                ]).map((v): [string, string] => [v, v==="partial"?t("采集范围有限","Limited coverage"):phase(v, t)]),
              ]}
            />
            <Pick
              label={t("追踪状态", "Trace status")}
              value={evidence}
              change={(evidence) => filter({ evidence })}
              options={[
                ["", t("全部追踪状态", "All trace states")],
                ...["complete", "pending", "gap", "conflict", "partial"].map((v): [string, string] => [
                  v,
                  phase(v, t),
                ]),
              ]}
            />
            <Pick
              label="SDK"
              value={sdk}
              change={(sdk) => filter({ sdk })}
              options={[
                ["", t("所有 SDK", "All SDKs")],
                ...["Python", "Go", "Rust", "Node.js", "Console"].map((v): [string, string] => [v, v]),
                ["unknown", t("未上报", "Unreported")],
              ]}
            />
          </div>
          {tab==="services"?<DataActivity key={JSON.stringify(route.params)} api={api} params={{...route.params,project:scope}}/>:tab === "sessions" ? (
            <Table
              alwaysPage
              routePage={route.params}
              onPage={filter}
              headers={[
                t("会话标题", "Session title"),
                t("会话 ID", "Session ID"),
                t("归属项目", "Project"),
                t("会话标签", "Session labels"),
                t("操作数", "Operations"),
                t("最近活动", "Last activity"),
              ]}
              rows={visibleSessions.map((s) => ({
                key: s.project + "/" + s.id,
                cells: [
                  <button className="sb-run-link" onClick={() => openSession(s.project, s.id)}>
                    <strong>{sessionTitle(s.id, s.labels)}</strong>
                  </button>,
                  <code>{s.id}</code>,
                  projectName(s.project),
                  <Tags values={s.labels} />,
                  s.operation_count ?? scoped.filter((r) => r.session_id === s.id && r.project_id === s.project).length,
                  textTime(s.touched),
                ],
              }))}
            />
          ) : (
            table(tab === "attention" ? filtered.filter(needsAttention) : filtered, tab === "attention")
          )}
        </ViewTabs>
      </Panel>
    </>
  );
}
