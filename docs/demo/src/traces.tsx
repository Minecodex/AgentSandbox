import { isBackground } from "./request-types";
import { useId, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronLeft,
  Clock3,
  RefreshCw,
  Terminal,
  Waypoints,
} from "lucide-react";
import { go, href, useDesk } from "./context";
import { Definition, Empty, Flag, SearchField, reason, taskName, ViewTabs } from "./controls";
import { pageBounds, Pager } from "./pager";
import { ProjectPicker } from "./project-scope";
import { AdmissionReceipt } from "./admission-receipt";
import { SessionTimeline } from "./session-timeline";
import {
  backFromDetail,
  observations,
  openSession,
  queueName,
  rejectionName,
  sessionKey,
  waitLength,
  type Observation,
} from "./session-records";
import { readLabelFilter, matchLabels, sessionTitle, type Label } from "./labels";
import { TagFilter, Tags } from "./label-ui";
import {
  backendNames,
  commandFor,
  confirmExit,
  gaps,
  holdsLease,
  replay,
  resumeExport,
  traceStatus,
  waterline,
} from "./model";
import {
  Cancellation,
  EnvironmentReceipt,
  PlacementAlerts,
  PlacementReceipt,
  ReleaseAlert,
  SourceReceipts,
  TraceLineage,
  auditGapDescription,
  useReceiptAction,
} from "./trace-receipts";
import { ActionProof, evidenceName, evidenceSource } from "./trace-action-evidence";
import { ClientObservation, ExecutionLimit, SshReceiptChecks } from "./trace-supervision";
import { exitSummary, policyExit } from "./trace-outcome";
import { OperationOutputs, OutputBadge } from "./operation-outputs-ui";
import { MissingReceipt, RetentionNote } from "./session-retention-note";
import { WorkspaceSourceSummary } from "./workspace-source-fields";
import { ResidualProcessTree, RunBadge, ServiceCommandControls, ServiceDetail, ServiceProbeContext } from "./service-console";
import { SdkExecutionPreview } from "./sdk-execution-preview";
import { commandRecoveryParams } from "./sdk-command-recovery";
import { getShellSession } from "./shell-sessions";
import { serviceCommandArgs, serviceProbeArgs } from "./service-types";
import { probeDestination } from "./background-services";
import { networkPolicyLabel, runNetworkPolicy } from "./network-policy";
import type { Evidence, Run } from "./model";
import { Action, Badge, duration, Panel, Pick, stateName, time, Title, useWords } from "./ui";

function gapFor(run: Run, source: "workspace" | "egress") {
  return run.audit?.gaps.find((g) => g.source === source);
}

function BehaviorEvidence({ run }: { run: Run }) {
  const t = useWords();
  const [filter, setFilter] = useState("all"),
    [closed, setClosed] = useState<string[]>([]);
  const kinds = ["file", "output", "network"] as const;
  const groups = kinds.map((kind) => ({ kind, items: run.received.filter((e) => e.kind === kind) }));
  const fileGap = gapFor(run, "workspace");
  const networkGap = gapFor(run, "egress");
  const delivered = groups.reduce((sum, g) => sum + g.items.length, 0);
  const visible = groups.filter((g) => g.items.length && (filter === "all" || filter === g.kind));
  const render = (e: Evidence) => (
    <ActionProof
      key={e.id}
      e={e}
      run={run}
      open={!closed.includes(e.id)}
      toggle={() =>
        setClosed((ids) => (ids.includes(e.id) ? ids.filter((id) => id !== e.id) : [...ids, e.id]))
      }
    />
  );
  const emptySource = filter === "file" ? "workspace" : filter === "network" ? "egress" : null;
  const absent = emptySource && gapFor(run, emptySource);
  const settled = traceStatus(run) === "complete" || (run.published && traceStatus(run) === "partial");
  const uninstrumented =
    (filter === "file" && !run.resource.capture.workspaceDiff) ||
    (filter === "network" && !run.resource.capture.egress);
  return (
    <Panel className="behavior-evidence" test="action-evidence">
      <div className="sb-cardhead">
        <h2>
          <Activity size={18} />
          {t("操作与结果", "Actions and results")}
        </h2>
      </div>
      <ViewTabs
        label={t("行为证据类型", "Action evidence types")}
        test="evidence-filter"
        value={filter}
        change={(v) => {
          setFilter(v);
          setClosed([]);
        }}
        options={[
          { id: "all", label: t("全部行为", "All actions"), count: delivered },
          {
            id: "file",
            label: fileGap
              ? t("文件变化 · 缺少证据", "File changes · missing evidence")
              : t("文件变化", "File changes"),
            count: fileGap ? undefined : groups[0].items.length,
          },
          { id: "output", label: t("命令输出", "Command output"), count: groups[1].items.length },
          {
            id: "network",
            label: networkGap
              ? t("网络访问 · 缺少证据", "Network · missing evidence")
              : t("网络访问", "Network"),
            count: networkGap ? undefined : groups[2].items.length,
          },
        ]}
      >
        {visible.length > 0 ? (
          <div className={"behavior-proofs" + (visible.length > 1 ? " behavior-proofs-split" : "")}>
            <div>{visible[0].items.map(render)}</div>
            {visible.length > 1 && (
              <div>
                {visible
                  .slice(1)
                  .flatMap((g) => g.items)
                  .map(render)}
              </div>
            )}
          </div>
        ) : (
          <Empty>
            {absent
              ? auditGapDescription(absent.reason, t)
              : uninstrumented
                ? t(
                    "本次执行没有该来源的采集能力。",
                    "This capture source was unavailable to the operation.",
                  )
                : run.phase === "provisioning"
                  ? t("命令尚未派发。", "The command has not been dispatched.")
                  : run.receipt?.exportState === "offline"
                    ? t(
                        "审计投递离线，行为材料尚未交付。",
                        "Audit export is offline. Action evidence has not arrived.",
                      )
                    : policyExit(run)
                      ? t(
                          "SSH 原通道在核对截止前没有交付更多行为材料。",
                          "The original SSH channel provided no further action evidence before the check deadline.",
                        )
                      : run.manual
                        ? t(
                            "人工核对提供了终态，本次没有可展示的文件、网络或输出材料。",
                            "The operator confirmed the outcome. No matching file, network or output evidence is available.",
                          )
                        : isBackground(run.request) && (filter === "file" || filter === "all")
                          ? t(
                              "后台命令运行期间的文件写入可能跨越多个操作。这里仅展示已经采集的文件证据。",
                              "Background command writes can overlap multiple operations. This view shows the file evidence captured so far.",
                            )
                          : settled
                          ? t(
                              "本次已交付材料中没有匹配的行为记录。",
                              "The delivered evidence contains no matching actions.",
                            )
                          : t(
                              "等待本次操作的行为材料。",
                              "Awaiting action evidence for this operation.",
                            )}
          </Empty>
        )}
      </ViewTabs>
    </Panel>
  );
}

function Journal({ run }: { run: Run }) {
  const t = useWords();
  const limit = run.finalSeq ?? run.received.at(-1)?.seq ?? 0;
  const entries = new Map(run.received.map((e) => [e.seq, e]));
  return (
    <details className="behavior-journal">
      <summary>
        {t("原始事件序列", "Original event sequence")}{" "}
        <small>
          {run.received.length} / {run.finalSeq ?? "—"}
        </small>
      </summary>
      {limit ? (
        <ol>
          {Array.from({ length: limit }, (_, i) => {
            const e = entries.get(i + 1);
            return e ? (
              <li
                key={e.id}
                data-testid={
                  ["command", "fileRequest", "placement", "exit"].includes(e.kind)
                    ? "event-" + e.kind
                    : "journal-" + e.kind
                }
              >
                <span>
                  #{e.seq} · {evidenceName(e, run, t)} · {evidenceSource(e, run, t)}
                </span>
                <code>{e.value}</code>
                <small>
                  {time(e.time)} · {e.id}
                  {e.source && e.sourceSeq != null ? " · " + e.source + " #" + e.sourceSeq : ""}
                </small>
              </li>
            ) : (
              <li key={"missing-" + i}>
                {t("等候原事件", "Awaiting event")} #{i + 1}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="receipt-note">{t("尚无已交付的事件。", "No events have been delivered.")}</p>
      )}
    </details>
  );
}
function commandStart(run: Run) {
  if (run.receipt && run.receipt.placement !== "ready") return null;
  if (run.phase === "cancelled" && run.receipt && !run.receipt.commandId) return null;
  return run.started;
}
function Timing({ run }: { run: Run }) {
  const t = useWords();
  const started = commandStart(run);
  const native = run.receipt?.objectCreatedAt ?? null,
    guestReady = run.receipt?.readyAt ?? null;
  const separateGuest =
    !run.request.instance &&
    ["firecracker", "windows", "kata"].includes(run.request.backend) &&
    native !== null;
  const arrival = Math.max(run.lastArrival ?? 0, run.material?.verifiedAt ?? 0);
  const end = Math.max(
    run.created,
    run.confirmedAt ?? started ?? 0,
    arrival,
    run.receipt?.releasedAt ?? 0,
    native ?? 0,
    guestReady ?? 0,
  );
  const width = Math.max(1, end - run.created);
  const rows: Array<[string, number | null, number | null, string]> = [
    [
      separateGuest
        ? t("受理至对象创建", "Admission to native creation")
        : t("排队与预留", "Queue & reserve"),
      run.created,
      separateGuest ? native : started,
      "queue",
    ],
    [
      run.request.task === "write" ? t("文件写入", "File write") : t("命令执行", "Command"),
      started,
      run.ended,
      "exec",
    ],
    [
      t("终态后证据等待", "Post-exit evidence wait"),
      run.confirmedAt,
      run.confirmedAt !== null && traceStatus(run) === "complete"
        ? Math.max(run.confirmedAt, arrival)
        : null,
      "delivery",
    ],
  ];
  if (separateGuest) {
    rows.splice(1, 0, [
      t("对象创建至来宾就绪", "Native creation to guest ready"),
      native,
      guestReady,
      "guest",
    ]);
    if (guestReady !== null && started !== null && started > guestReady) {
      rows.splice(2, 0, [t("就绪至命令派发", "Ready to dispatch"), guestReady, started, "dispatch"]);
    }
  }
  if (run.receipt?.releaseRequestedAt != null) {
    rows.push([
      t("环境释放确认", "Environment release"),
      run.receipt.releaseRequestedAt,
      run.receipt.releasedAt,
      "release",
    ]);
  }
  return (
    <Panel className="sb-timing">
      <div className="sb-cardhead">
        <h2>
          <Clock3 size={17} />
          {t("执行时间线", "Execution timeline")}
        </h2>
        <small>{t("各段使用模拟时钟", "Simulation clock")}</small>
      </div>
      {rows.map(([label, from, to, kind]) => (
        <div className="sb-time-row" key={kind} data-testid={"timing-" + kind}>
          <span>{label}</span>
          <div>
            <i
              className={"time-" + kind}
              style={{
                left: from === null ? 0 : Math.max(0, ((from - run.created) / width) * 100) + "%",
                width: to === null || from === null ? 0 : Math.max(0, ((to - from) / width) * 100) + "%",
              }}
            />
          </div>
          <code>
            {to === null || from === null
              ? run.receipt?.placement === "guestPending" &&
                run.phase === "provisioning" &&
                kind === "guest"
                ? t("等待握手", "Awaiting handshake")
                : (run.manual || policyExit(run) || run.supervision?.terminalSource === "ssh_receipt") &&
                    kind === "exec"
                  ? t("未采集", "Unobserved")
                  : t("待确认", "Pending")
              : duration(to - from)}
          </code>
        </div>
      ))}
    </Panel>
  );
}
function TraceDetail({ run }: { run: Run }) {
  const { store, commit, notify, route } = useDesk(),
    t = useWords(),
    apply = useReceiptAction();
  const [diagnostics, setDiagnostics] = useState(false);
  const diagnosticsButton = useRef<HTMLButtonElement>(null),
    diagnosticsId = useId();
  const owner = run.request.project,
    project = store.projects.find((p) => p.id === owner);
  const queued = store.queue?.find((q) => q.id === run.id && q.request.project === owner);
  const workspace = run.request.instance
    ? store.instances.find((i) => i.id === run.request.instance && i.project === owner)
    : undefined;
  const active =
    workspace?.phase === "running" &&
    workspace.expires > store.clock &&
    Boolean(project?.enabled && project.managerIds.includes(workspace.managerId));
  const start = commandStart(run),
    state = traceStatus(run),
    missing = gaps(run);
  const pending = run.receipt?.placement === "unconfirmed",
    offline = run.receipt?.exportState === "offline";
  const auditGaps = run.audit?.gaps ?? [];
  const retryMaterial = run.material?.status === "unavailable";
  const offerReplay = !offline && (state === "gap" || retryMaterial);
  const mayReplay = !offline && run.material?.status !== "freezing" && (run.published || retryMaterial);
  const observed = run.received.find((e) => e.kind === "command" || e.kind === "fileRequest");
  const network = runNetworkPolicy(run);
  const shellId = run.request.shellSessionId;
  const openShell = active && shellId && getShellSession(store, owner, run.sandbox, shellId).value?.phase === "open";
  const serviceProbe = run.request.task === "probeService" ? probeDestination(store, run.request) : undefined;
  const requested = observed?.value ?? (run.request.task === "serve"
    ? serviceCommandArgs(run.request).join(" ")
    : serviceProbe
      ? serviceProbeArgs(run.request.backend, serviceProbe.port, serviceProbe.path).join(" ")
      : run.request.shellCommand ?? commandFor(run.request.backend, run.request.task));
  const fileApi = run.request.task === "write",
    title = sessionTitle(run.request.session, run.sessionLabels);
  const sessionTags = run.sessionLabels.filter((l) => l.key !== "title");
  const workspaceName =
    workspace?.name ??
    (run.resource.origin === "attached"
      ? (run.request.connection?.host ?? run.resource.name)
      : t("本次临时沙箱", "Temporary sandbox"));
  function refill() {
    let delta = 0;
    commit((s) => {
      const original = s.runs.find((r) => r.id === run.id);
      if (!original) return s;
      const known = new Set(original.received.map((e) => e.id)),
        next = replay(s, run.id);
      delta =
        next.runs.find((r) => r.id === run.id)?.received.filter((e) => !known.has(e.id)).length ?? 0;
      return next;
    });
    notify(t("重投原事件，新增 " + delta + " 条。", "Original events replayed. " + delta + " added."));
  }
  function resolve(outcome: "succeeded" | "failed") {
    apply((s) => confirmExit(s, run.id, outcome));
  }
  function inspect() {
    setDiagnostics(true);
    diagnosticsButton.current?.focus();
  }
  return (
    <div className="behavior-detail">
      <button className="sb-back" data-testid="trace-back" onClick={() => backFromDetail(route)}>
        <ChevronLeft size={16} />
        {route.params.tab === "timeline"
          ? t("会话时间线", "Session timeline")
          : t("执行列表", "Executions")}
      </button>
      <Title heading={taskName(run.request.task, t)}>
        {workspace && (
          <Action
            primary
            disabled={!active}
            test="continue-workspace"
            onPress={() =>
              go("sdk", "", {
                project: owner,
                instance: workspace.id,
                session: run.request.session,
              })
            }
          >
            <Terminal size={15} />
            {t("在此沙箱继续", "Continue in this sandbox")}
          </Action>
        )}
      </Title>
      <div className="behavior-context">
        <span>
          {t("项目", "Project")}{" "}
          <button
            className="sb-link"
            data-testid="trace-owner"
            onClick={() => go("projects", owner, { project: owner })}
          >
            {project?.name ?? owner}
          </button>
        </span>
        <span>
          {t("会话", "Session")}{" "}
          <button
            className="sb-link"
            data-testid="trace-session-operations"
            onClick={() => openSession(route, owner, run.request.session)}
          >
            {title}
          </button>
        </span>
        <span>
          {t("工作区", "Workspace")}{" "}
          <button
            className="sb-link"
            data-testid="trace-instance"
            disabled={pending}
            onClick={() => go("instances", run.sandbox, { project: owner })}
          >
            {workspaceName}
          </button>{" "}
          · {backendNames[run.request.backend]}
        </span>
        <span>
          {t("节点", "Node")}{" "}
          <button
            className="sb-link"
            data-testid="trace-resource"
            disabled={pending}
            onClick={() =>
              go("managers", run.resource.managerId, { tab: "nodes", node: run.resource.id })
            }
          >
            {pending ? t("待后端确认", "Unconfirmed") : run.resource.name}
          </button>
        </span>
        {(sessionTags.length > 0 || run.labels.length > 0) && (
          <details className="behavior-tags">
            <summary>{t("标签", "Labels")}</summary>
            <div>
              <span>
                {t("会话标签", "Session labels")} <Tags values={sessionTags} />
              </span>
              <span>
                {t("调用标签", "Call labels")} <Tags values={run.labels} />
              </span>
            </div>
          </details>
        )}
      </div>
      {queued && (
        <p className="timeline-wait-note" data-testid="trace-wait-duration">
          {t("派发前等待", "Wait before dispatch")} {duration(waitLength(queued, store.clock))}
        </p>
      )}
      <Panel className="behavior-summary" test="agent-behavior">
        <div className="behavior-strip">
          <div>
            <small>{t("执行结果", "Execution")}</small>
            <span data-testid="behavior-result">
              <Badge state={run.phase} />
            </span>
          </div>
          <div>
            <small>
              {policyExit(run)
                ? t("平台退出码", "Platform exit code")
                : fileApi
                  ? t("文件 API 结果", "File API result")
                  : t("退出码", "Exit code")}
            </small>
            <strong data-testid="behavior-exit">
              {fileApi
                ? run.phase === "succeeded"
                  ? "OK"
                  : run.phase === "failed"
                    ? "ERROR"
                    : "—"
                : (run.exitCode ?? "—")}
            </strong>
          </div>
          <div>
            <small>
              {run.manual
                ? t("终态确认耗时", "Time to confirmed outcome")
                : t("执行耗时", "Execution time")}
            </small>
            <strong data-testid="behavior-duration">
              {run.manual && run.confirmedAt !== null
                ? duration(run.confirmedAt - run.created)
                : run.ended !== null && start !== null
                  ? duration(run.ended - start)
                  : run.supervision?.ssh && run.confirmedAt !== null
                    ? t("远端未提供", "Unreported by host")
                    : "—"}
            </strong>
          </div>
          <div>
            <small>{t("行为证据", "Evidence")}</small>
            <span data-testid="behavior-coverage">
              <Badge state={state} trace />
            </span>
            {policyExit(run) && (
              <small>{t("结案时缺少远端退出回执", "Remote exit receipt missing at closure")}</small>
            )}
          </div>
        </div>
        {exitSummary(run, t) && (
          <div className="trace-run-limit" data-testid="trace-exit-source">
            <strong>{exitSummary(run, t)}</strong>
            {policyExit(run) && <span>{t("结案时远端退出未知", "Remote exit unknown at closure")}</span>}
          </div>
        )}
        <div className="behavior-command">
          <Terminal size={17} />
          <div>
            <small>
              {observed
                ? fileApi
                  ? t("已记录的文件操作", "Recorded file operation")
                  : t("已记录的命令", "Recorded command")
                : fileApi
                  ? t("请求的文件操作", "Requested file operation")
                  : t("请求的命令", "Requested command")}
            </small>
            <code data-testid="behavior-command">{requested}</code>
          </div>
        </div>
        {!fileApi && run.resource.collector === "runner" && run.receipt?.commandId && <div className="trace-run-limit">
          <strong>{t("命令 ID", "Command ID")}</strong>
          <code data-testid="trace-command-id">{run.receipt.commandId}</code>
          <a className="sb-link" data-testid="trace-recover-command" href={href("sdk", "", commandRecoveryParams(run))}>
            {t("查回原命令", "Recover original command")}
          </a>
        </div>}
        {shellId && <div className="trace-run-limit">
          <strong>{t("Shell 会话 ID", "Shell session ID")}</strong>
          <code data-testid="trace-shell-id">{shellId}</code>
          {openShell && <a className="sb-link" data-testid="trace-continue-shell" href={href("sdk", "", {
            project: owner, instance: run.sandbox, session: run.request.session,
            workflow: "persistent-shell", shell: shellId,
          })}>{t("在此 Shell 继续", "Continue in this Shell")}</a>}
        </div>}
        {!!Object.keys(run.sandboxMetadata ?? {}).length && <details className="trace-run-limit" data-testid="trace-sandbox-metadata">
          <summary>{t("执行时的沙箱 Metadata", "Sandbox metadata at execution")}</summary>
          <Definition items={Object.entries(run.sandboxMetadata!)} />
        </details>}
        {network && <div className="trace-run-limit" data-testid="trace-network-policy">
          <strong>{t("本次出站网络策略", "Egress policy for this operation")}</strong>
          <span>{networkPolicyLabel(network, t)}</span>
        </div>}
        {run.service ? <ServiceCommandControls run={run} /> : <Cancellation run={run} />}
        <ServiceProbeContext run={run} />
        {run.request.runTimeoutMs !== undefined && <ExecutionLimit run={run} />}
      </Panel>
      <SdkExecutionPreview run={run} />
      <ServiceDetail run={run} />
      <SshReceiptChecks run={run} />
      <OperationOutputs run={run} />
      {!run.deliveries?.length && (
        <RetentionNote project={run.request.project} session={run.request.session} />
      )}
      {run.workspaceSource && <WorkspaceSourceSummary source={run.workspaceSource} />}
      <div className="behavior-alerts">
        <ResidualProcessTree run={run} />
        <PlacementAlerts run={run} />
        {!run.service && run.phase === "unknown" &&
          run.resource.collector !== "ssh" &&
          run.receipt?.cancel !== "requested" && (
            <div className="behavior-attention">
              <div>
                <strong>{t("执行终态待核对", "Execution outcome unconfirmed")}</strong>
                <p>
                  {t(
                    "连接中断，可按原命令标识找回执行器回执。",
                    "The connection dropped. Look up the original executor command receipt.",
                  )}
                </p>
              </div>
              <Action small test="reconcile" onPress={() => resolve("succeeded")}>
                {t("恢复执行器回执", "Recover runner receipt")}
              </Action>
            </div>
          )}
        <ReleaseAlert run={run} />
        {offline && (
          <div className="behavior-attention" data-testid="export-attention">
            <div>
              <strong>{t("审计索引离线", "Audit export offline")}</strong>
              <p>
                {t(
                  "执行结果可独立查询。恢复投递会交付原操作已保留的材料。",
                  "The execution result remains available. Resume delivery to publish its retained events.",
                )}
              </p>
            </div>
            <Action
              small
              primary
              test="resume-export"
              onPress={() => commit((s) => resumeExport(s, run.id))}
            >
              <RefreshCw size={14} />
              {t("恢复审计投递", "Resume audit delivery")}
            </Action>
          </div>
        )}
        {offerReplay && (
          <div className="behavior-attention" data-testid="repairable-gap">
            <div>
              <strong>
                {retryMaterial
                  ? t("差异材料暂不可用", "Artifact verification unavailable")
                  : t("部分事件尚未送达", "Some events have not arrived")}
              </strong>
              <p>
                {retryMaterial
                  ? t(
                      "可以使用已暂存的版本重试冻结或校验。",
                      "Retry staging or verification with the retained versions.",
                    )
                  : t(
                      "原事件可重投，已有记录按事件身份去重。",
                      "Replay the original delivery. Previously received events are deduplicated.",
                    )}
              </p>
            </div>
            <Action small test="replay" disabled={!mayReplay} onPress={refill}>
              <RefreshCw size={14} />
              {retryMaterial
                ? t("重试材料核对", "Retry artifact verification")
                : t("补传原事件", "Replay missing events")}
            </Action>
          </div>
        )}
        {auditGaps.length > 0 && (
          <div className="behavior-attention behavior-coverage-note" data-testid="audit-coverage-gaps">
            <div>
              <strong>{t("本次行为的取证边界", "Evidence limits for this operation")}</strong>
              <ul>
                {auditGaps.map((g) => {
                  const required = run.audit?.required.includes(
                    g.source === "workspace" ? "workspace_diff" : "egress_destination",
                  );
                  return (
                    <li key={g.source} data-testid={"missing-" + g.source}>
                      <b>
                        {g.source === "workspace"
                          ? t("文件变化", "File changes")
                          : t("网络目的地", "Network destinations")}
                      </b>
                      {" · "}
                      {required
                        ? t("请求要求采集", "Required capture")
                        : t("可选来源", "Optional source")}{" "}
                      · {auditGapDescription(g.reason, t)}
                    </li>
                  );
                })}
              </ul>
              <p>
                {t(
                  "重投只能交付已生成的事件。这些缺失项不会补出当时的内容，执行结果单独显示。",
                  "Replay delivers existing events. It cannot reconstruct these missing observations. The execution outcome is shown separately.",
                )}
              </p>
            </div>
          </div>
        )}
        {state === "conflict" && (
          <div className="behavior-attention">
            <div>
              <strong>{t("证据校验有冲突", "Evidence integrity conflict")}</strong>
              <p>
                {t(
                  "请核对事件身份、来源序号及材料摘要。",
                  "Inspect event identities, source sequences and artifact digests.",
                )}
              </p>
            </div>
            <Action small test="inspect-conflict" onPress={inspect}>
              {t("查看诊断", "Inspect diagnostics")}
            </Action>
          </div>
        )}
      </div>
      <BehaviorEvidence run={run} />
      <Panel className="behavior-diagnostics">
        <button
          type="button"
          ref={diagnosticsButton}
          className="behavior-diagnostic-toggle"
          aria-expanded={diagnostics}
          aria-controls={diagnosticsId}
          data-testid="diagnostics-toggle"
          onClick={() => setDiagnostics(!diagnostics)}
        >
          <Waypoints size={19} />
          <span>
            <strong>{t("诊断详情", "Diagnostics")}</strong>
            <small>
              {t(
                "调度和回收回执、来源水位、阶段耗时与 Trace 关联",
                "Placement and release receipts, source watermarks, timing and trace lineage",
              )}
            </small>
          </span>
          <ChevronDown size={17} />
        </button>
      </Panel>
      <div id={diagnosticsId} hidden={!diagnostics} data-testid="diagnostics-content">
        {diagnostics && (
          <>
            <PlacementReceipt run={run} />
            <EnvironmentReceipt run={run} />
            <Panel className="receipt-panel behavior-delivery">
              <div className="sb-cardhead">
                <h2>
                  <Waypoints size={17} />
                  {t("事件交付与核对", "Event delivery and reconciliation")}
                </h2>
              </div>
              <div className="sb-timegrid">
                <div>
                  <small>{t("已收 / 应收", "Received / expected")}</small>
                  <b data-testid="event-count">
                    {run.received.length} / {run.finalSeq ?? "—"}
                  </b>
                </div>
                <div>
                  <small>{t("连续水位", "Watermark")}</small>
                  <b data-testid="watermark">{waterline(run)}</b>
                </div>
                <div>
                  <small>{t("操作级缺号", "Operation sequence gaps")}</small>
                  <b>{missing.length ? missing.join(", ") : "—"}</b>
                </div>
              </div>
              <div className="sb-resultfoot receipt-export-actions">
                <span data-testid="lease-state">
                  {holdsLease(run)
                    ? t("本次执行槽仍占用", "Execution slot held")
                    : t("本次执行槽已释放", "Execution slot released")}
                </span>
                {!offerReplay && !offline && (
                  <Action small test="replay" onPress={refill} disabled={!mayReplay}>
                    <RefreshCw size={13} />
                    {t("验证重复投递", "Replay retained events")}
                  </Action>
                )}
              </div>
              <SourceReceipts run={run} />
              <Journal run={run} />
            </Panel>
            <Timing run={run} />
            <TraceLineage run={run} />
          </>
        )}
      </div>
    </div>
  );
}
function groupSessions(calls: Observation[]) {
  const groups = new Map<string, Observation[]>();
  for (const e of calls) {
    if (!e.session) continue;
    const key = sessionKey(e.project, e.session),
      group = groups.get(key);
    if (group) group.push(e);
    else groups.set(key, [e]);
  }
  return groups;
}
export function Traces() {
  const { store, route } = useDesk(),
    t = useWords();
  const {
    project = "",
    q = "",
    session = "",
    manager = "",
    state = "",
    quality = "",
    language = "",
    tab = "operations",
  } = route.params;
  const mode = tab === "sessions" || tab === "attention" ? tab : "operations";
  const update = (values: Record<string, string>) =>
    go("traces", "", { ...route.params, page: "", ...values });
  const changeProject = (id: string) =>
    update({
      project: id,
      fromTimeline: "",
      session: "",
      title: "",
      sessionTags: "",
      callTags: "",
      manager: "",
      resource: "",
    });
  const records = observations(store, project || undefined);
  const own = records.flatMap((e) => (e.run ? [e.run] : []));
  if (route.id) {
    const e = records.find(
      (e) => e.id === route.id && (tab !== "timeline" || !session || e.session === session),
    );
    if (e)
      return (
        <>
          <ClientObservation key={"watch-" + e.id} entry={e} />
          {e.run ? <TraceDetail key={e.id} run={e.run} /> : <AdmissionReceipt entry={e} />}
        </>
      );
    return (
      <Panel>
        <Empty
          action={
            <Action test="trace-back" onPress={() => backFromDetail(route)}>
              {t("返回执行列表", "Back to executions")}
            </Action>
          }
        >
          <MissingReceipt scope="operation" />
        </Empty>
      </Panel>
    );
  }
  if (tab === "timeline" && (!project || !session))
    return (
      <Panel>
        <Empty
          action={
            <Action onPress={() => go("traces", "", { tab: "sessions", project })}>
              {t("查看会话列表", "View sessions")}
            </Action>
          }
        >
          {t(
            "请选择一个项目中的会话来查看时间线。",
            "Select a session in a specific project to view its timeline.",
          )}
        </Empty>
      </Panel>
    );
  if (tab === "timeline" && session && project)
    return (
      <SessionTimeline
        key={sessionKey(project, session)}
        entries={records.filter((e) => e.session === session)}
        project={project}
        session={session}
      />
    );
  const attention = (e: Observation) => {
    const r = e.run;
    if (!r)
      return Boolean(
        e.rejected || (e.queue && ["waiting", "timedOut", "blocked"].includes(e.queue.state)),
      );
    return (
      r.phase === "failed" ||
      r.phase === "unknown" ||
      r.receipt?.placement === "unconfirmed" ||
      r.receipt?.release === "pending" ||
      r.receipt?.cancel === "requested" ||
      r.receipt?.exportState === "offline" ||
      traceStatus(r) !== "complete"
    );
  };
  const sTags = readLabelFilter(route.params.sessionTags),
    callTags = readLabelFilter(route.params.callTags),
    title = route.params.title ?? "";
  const projects = new Map(store.projects.map((p) => [p.id, p.name]));
  const metadata = new Map<string, Label[]>();
  for (const e of records)
    if (!metadata.has(sessionKey(e.project, e.session)))
      metadata.set(sessionKey(e.project, e.session), e.sessionLabels);
  for (const s of store.sessions)
    if (!project || s.project === project) metadata.set(sessionKey(s.project, s.id), s.labels);
  const getSession = (e: Observation) => metadata.get(sessionKey(e.project, e.session)) ?? [];
  const managers = new Map(store.managers.map((m) => [m.id, m.name]));
  const filterTags = (key: string, values: Label[]) =>
    update({ [key]: values.length ? JSON.stringify(values) : "" });
  const filtered = records.filter((e) => {
    const r = e.run,
      status =
        r?.phase ??
        (e.rejected ? "rejected" : e.queue?.state === "cancelled" ? "queueCancelled" : e.queue?.state);
    return (
      sessionTitle(e.session, getSession(e)).toLowerCase().includes(title.trim().toLowerCase()) &&
      matchLabels(getSession(e), sTags) &&
      matchLabels(e.labels, callTags) &&
      (!manager || e.managerId === manager) &&
      (!route.resource ||
        (r && r.receipt?.placement !== "unconfirmed" && r.resource.id === route.resource)) &&
      (!session || e.session === session) &&
      (!state || status === state) &&
      (!quality || (r && traceStatus(r) === quality)) &&
      (!language || e.language === language) &&
      [
        e.id,
        r?.trace,
        e.sandbox,
        managers.get(e.managerId ?? ""),
        r?.resource.externalId,
        r?.receipt?.placement !== "unconfirmed" ? r?.resource.name : "",
        e.session,
        taskName(e.task, t),
        e.rejected && reason(e.rejected.reason, t),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase())
    );
  });
  const rows = filtered.filter((e) => (mode === "attention" ? attention(e) : Boolean(e.run)));
  const sessions = [...groupSessions(filtered)],
    sessionCount = groupSessions(records).size;
  const bounds = pageBounds(mode === "sessions" ? sessions.length : rows.length, route.params);
  const example =
    records.find((e) => e.project === "atlas-search" && e.session === "sess-7cf2a0") ??
    records.find((e) => e.run?.received.some((ev) => ev.kind === "file")) ??
    records.find((e) => e.session);
  const confirmed = own
    .flatMap((r) => (r.confirmedAt === null ? [] : [r.confirmedAt - r.created]))
    .sort((a, b) => a - b);
  return (
    <>
      <Title
        heading={t("执行观测", "Execution observability")}
        detail={t(
          "按会话核对执行、资源位置和异步证据。",
          "Inspect executions, placement and asynchronous evidence by session.",
        )}
      >
        {example && (
          <Action
            test="open-example-timeline"
            onPress={() => openSession(route, example.project, example.session)}
          >
            <Activity size={15} />
            {t("查看会话示例", "Explore a session")}
          </Action>
        )}
        <Action primary onPress={() => go("sdk", "", { project })}>
          <Waypoints size={16} />
          {t("发起模拟执行", "Simulate a run")}
        </Action>
      </Title>
      <div className="sb-stats cp-observe-stats">
        {[
          [t("逻辑操作", "Operations"), own.length],
          [t("会话", "Sessions"), sessionCount],
          [
            t("平台终态 P95", "Platform outcome P95"),
            confirmed.length ? duration(confirmed[Math.ceil(confirmed.length * 0.95) - 1]) : "—",
          ],
          [t("待齐追踪", "Incomplete traces"), own.filter((r) => traceStatus(r) !== "complete").length],
        ].map(([k, v]) => (
          <Panel key={k} className="sb-trace-kpi">
            <small>{k}</small>
            <strong>{v}</strong>
          </Panel>
        ))}
      </div>
      <Panel className="sb-listpanel">
        <ViewTabs
          label={t("观测视图", "Observation views")}
          test="observe-tab"
          value={mode}
          change={(v) =>
            update({
              tab: v,
              session: "",
              fromTimeline: "",
              state:
                v === "operations" &&
                ["waiting", "timedOut", "blocked", "rejected", "queueCancelled"].includes(state)
                  ? ""
                  : state,
            })
          }
          options={[
            { id: "operations", label: t("操作记录", "Operations"), count: own.length },
            {
              id: "sessions",
              label: t("按会话", "Sessions"),
              count: sessionCount,
            },
            {
              id: "attention",
              label: t("需关注", "Needs attention"),
              count: records.filter(attention).length,
            },
          ]}
        >
          <div className="cp-filterbar">
            <ProjectPicker value={project} change={changeProject} test="traces-project" />
            <SearchField
              label={t("搜索会话、命令或 ID", "Search session, task or ID")}
              value={q}
              onChange={(q) => update({ q })}
            />
            <SearchField
              test="filter-session-title"
              label={t("筛选会话标题", "Filter session title")}
              value={title}
              onChange={(title) => update({ title })}
            />
            <TagFilter
              scope="session"
              choices={[...metadata.values()].flat()}
              selected={sTags}
              change={(v) => filterTags("sessionTags", v)}
            />
            <TagFilter
              scope="call"
              choices={records.flatMap((e) => e.labels)}
              selected={callTags}
              change={(v) => filterTags("callTags", v)}
            />
            <Pick
              label={t("管理器筛选", "Filter manager")}
              test="trace-manager-filter"
              value={manager}
              change={(v) => update({ manager: v, resource: "" })}
              options={[
                ["", t("全部管理器", "All managers")],
                ...new Map(
                  records.flatMap((e) =>
                    e.managerId
                      ? [[e.managerId, managers.get(e.managerId) ?? e.managerId] as const]
                      : [],
                  ),
                ).entries(),
              ]}
            />
            <Pick
              label={t("节点筛选", "Filter node")}
              value={route.resource}
              change={(resource) => update({ resource })}
              options={[
                ["", t("全部节点", "All nodes")],
                ...new Map(
                  own
                    .filter(
                      (r) =>
                        r.receipt?.placement !== "unconfirmed" &&
                        (!manager || r.resource.managerId === manager),
                    )
                    .map((r) => [r.resource.id, r.resource.name]),
                ).entries(),
              ]}
            />
            <Pick
              label={t("执行状态", "Execution state")}
              value={state}
              change={(state) => update({ state })}
              options={[
                ["", t("全部执行状态", "All execution states")],
                ...(
                  ["provisioning", "running", "succeeded", "failed", "cancelled", "unknown"] as const
                ).map((s) => [s, stateName(s, t)] as [string, string]),
                ...(mode !== "operations"
                  ? ([
                      ["waiting", t("排队中", "Waiting")],
                      ["timedOut", t("排队已超时", "Wait timed out")],
                      ["blocked", t("未派发", "Blocked before dispatch")],
                      ["rejected", t("准入拒绝", "Admission rejected")],
                      ["queueCancelled", t("排队已取消", "Queue cancelled")],
                    ] as [string, string][])
                  : []),
              ]}
            />
            <Pick
              label={t("追踪状态", "Trace status")}
              value={quality}
              change={(quality) => update({ quality })}
              options={[
                ["", t("全部追踪状态", "All trace states")],
                ...(["complete", "pending", "gap", "conflict", "partial"] as const).map(
                  (s) => [s, stateName(s, t, true)] as [string, string],
                ),
              ]}
            />
            <Pick
              label={t("SDK 语言", "SDK language")}
              value={language}
              change={(language) => update({ language })}
              options={[
                ["", t("所有 SDK", "All SDKs")],
                ...["Python", "Go", "Rust", "Node.js"].map((l) => [l, l] as [string, string]),
              ]}
            />
            {session && project && (
              <Action
                small
                test="table-session-timeline"
                onPress={() => openSession(route, project, session)}
              >
                {t("查看会话时间线", "Session timeline")}
              </Action>
            )}
            {session && (
              <Action small onPress={() => update({ session: "", fromTimeline: "" })}>
                {session} ×
              </Action>
            )}
          </div>
          <div className="sb-table-scroll">
            <table className="sb-table">
              <thead>
                <tr>
                  {(mode === "sessions"
                    ? [
                        t("会话标题 / ID", "Session title / ID"),
                        t("归属项目", "Project"),
                        t("会话标签", "Session labels"),
                        t("执行记录 / 未执行请求", "Operation records / not executed"),
                        t("执行节点数", "Nodes"),
                        t("待齐追踪", "Incomplete traces"),
                        t("最近作业", "Last operation"),
                        t("最近提交", "Last submitted"),
                      ]
                    : [
                        t("操作名称", "Operation name"),
                        t("会话 ID", "Session ID"),
                        t("归属项目", "Project"),
                        t("调用标签", "Call labels"),
                        t("管理器 / 节点", "Manager / node"),
                        "SDK",
                        t("执行状态", "Execution"),
                        "Trace",
                        t("确认耗时", "Latency"),
                        t("提交时间", "Submitted"),
                      ]
                  ).map((l) => (
                    <th key={l}>{l}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {mode === "sessions"
                  ? sessions.slice(bounds.start, bounds.end).map(([key, group]) => {
                      const last = group[0],
                        owner = last.project,
                        id = last.session;
                      const labels = getSession(last),
                        displayTitle = sessionTitle(id, labels);
                      return (
                        <tr key={key} data-project={owner} data-session={id}>
                          <td>
                            <button
                              className="sb-link"
                              data-testid={"trace-session-" + owner + ":" + id}
                              onClick={() => openSession(route, owner, id)}
                            >
                              {displayTitle}
                            </button>
                            {displayTitle !== id && <code className="cp-sub">{id}</code>}
                          </td>
                          <td data-testid="trace-row-owner">{projects.get(owner) ?? owner}</td>
                          <td>
                            <Tags values={labels.filter((l) => l.key !== "title")} />
                          </td>
                          <td>
                            {group.filter((e) => e.run).length} / {group.filter((e) => !e.run).length}
                          </td>
                          <td>
                            {
                              new Set(
                                group.flatMap((e) =>
                                  e.run && e.run.receipt?.placement !== "unconfirmed"
                                    ? [e.run.resource.id]
                                    : [],
                                ),
                              ).size
                            }
                          </td>
                          <td>
                            {group.filter((e) => e.run && traceStatus(e.run) !== "complete").length}
                          </td>
                          <td>
                            {last.run ? (
                              <>
                                <RunBadge run={last.run} />
                                {policyExit(last.run) && (
                                  <small>{t("平台判定", "Platform decision")}</small>
                                )}
                                <OutputBadge run={last.run} />
                              </>
                            ) : (
                              <Flag tone="warn">
                                {last.rejected
                                  ? rejectionName(last.rejected, t)
                                  : queueName(last.queue!.state, t)}
                              </Flag>
                            )}
                          </td>
                          <td>{time(last.submitted)}</td>
                        </tr>
                      );
                    })
                  : rows.slice(bounds.start, bounds.end).map((e) => {
                      const r = e.run;
                      if (!r)
                        return (
                          <tr key={e.id} data-project={e.project} data-session={e.session}>
                            <td>
                              <button
                                className="sb-run-link"
                                data-testid={"trace-operation-" + e.id}
                                onClick={() => go("traces", e.id, route.params)}
                              >
                                <strong>{taskName(e.task, t)}</strong>
                              </button>
                            </td>
                            <td>
                              <code>
                                {e.session || t("未提供有效会话", "No valid session supplied")}
                              </code>
                            </td>
                            <td data-testid="trace-row-owner">{projects.get(e.project) ?? e.project}</td>
                            <td>
                              <Tags values={e.labels} />
                            </td>
                            <td>{managers.get(e.managerId ?? "") ?? "—"}</td>
                            <td>{e.language ?? "—"}</td>
                            <td>
                              <Flag tone="warn">
                                {e.rejected
                                  ? rejectionName(e.rejected, t)
                                  : queueName(e.queue!.state, t)}
                              </Flag>
                            </td>
                            <td>—</td>
                            <td>—</td>
                            <td className="sb-num">{time(e.submitted)}</td>
                          </tr>
                        );
                      return (
                        <tr key={r.id} data-project={r.request.project} data-session={r.request.session}>
                          <td>
                            <button
                              className="sb-run-link"
                              data-testid={"trace-operation-" + r.id}
                              onClick={() => go("traces", r.id, route.params)}
                            >
                              <strong>{taskName(r.request.task, t)}</strong>
                            </button>
                          </td>
                          <td>
                            <code>{r.request.session}</code>
                          </td>
                          <td data-testid="trace-row-owner">
                            {projects.get(r.request.project) ?? r.request.project}
                          </td>
                          <td>
                            <Tags values={r.labels} />
                          </td>
                          <td>
                            <button
                              className="sb-link"
                              onClick={() =>
                                go(
                                  "managers",
                                  r.resource.managerId,
                                  r.receipt?.placement === "unconfirmed"
                                    ? {}
                                    : {
                                        tab: "nodes",
                                        node: r.resource.id,
                                      },
                                )
                              }
                            >
                              {r.resource.managerName}
                            </button>
                            <small className="cp-sub">
                              {r.receipt?.placement === "unconfirmed"
                                ? t("实际节点待确认", "Actual node unconfirmed")
                                : r.resource.name}
                            </small>
                          </td>
                          <td>{r.request.language}</td>
                          <td>
                            <>
                              <RunBadge run={r} />
                              {policyExit(r) && <small>{t("平台判定", "Platform decision")}</small>}
                              <OutputBadge run={r} />
                            </>
                          </td>
                          <td>
                            <Badge state={traceStatus(r)} trace />
                          </td>
                          <td className="sb-num">
                            {r.confirmedAt === null ? "—" : duration(r.confirmedAt - r.created)}
                          </td>
                          <td className="sb-num">{time(r.created)}</td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
          <Pager bounds={bounds} change={update} />
          {!(mode === "sessions" ? sessions : rows).length && (
            <Empty>{t("没有匹配的执行记录", "No matching executions")}</Empty>
          )}
        </ViewTabs>
      </Panel>
    </>
  );
}
