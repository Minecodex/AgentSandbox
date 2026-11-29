import { isBackground } from "./request-types";
import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  CheckCheck,
  ChevronDown,
  Layers3,
  Network,
  RefreshCw,
  Server,
  Square,
} from "lucide-react";
import { go, useDesk } from "./context";
import { Flag, reason, taskName } from "./controls";
import {
  awaitsEvidenceStaging,
  confirmGuestReady,
  environmentReserved,
  holdsLease,
  inspectProviderObject,
  reconcileCancellation,
  reconcileRelease,
  recoverPlacement,
  requestCancellation,
  sourceProgress,
  type Run,
  type Store,
} from "./model";
import { Action, Panel, time, useWords, type T } from "./ui";
import { policyExit } from "./trace-outcome";
import { ConcurrentCommandSources } from "./service-console";
import "./trace-receipts.css";

function Fact({ name, children, test }: { name: string; children: ReactNode; test?: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd data-testid={test}>{children}</dd>
    </div>
  );
}

function moment(value: number | null | undefined, t: T) {
  return value == null ? t("未采集", "Not collected") : time(value);
}

export function useReceiptAction() {
  const { commit, notify } = useDesk(),
    t = useWords();
  return (action: (s: Store) => Store) => {
    let changed = false;
    commit((s) => {
      const next = action(s);
      changed = next !== s;
      return next;
    });
    if (!changed)
      notify(
        t(
          "尚无可确认的新回执，请检查管理器连接和原作业状态。",
          "No new receipt could be confirmed. Check the manager connection and original operation.",
        ),
      );
  };
}

export function PlacementReceipt({ run }: { run: Run }) {
  const t = useWords();
  const receipt = run.receipt,
    pending = receipt?.placement === "unconfirmed";
  const guestPending = receipt?.placement === "guestPending";
  const waiting = run.phase === "provisioning";
  const old = !receipt,
    where = run.resource;
  const missing = t("未采集", "Not collected"),
    wait = t("等待后端确认", "Unconfirmed");
  const nodeKnown = !pending && !!where.id;
  return (
    <Panel className="receipt-panel" test="placement-receipt">
      <div className="sb-cardhead">
        <h2>
          <Server size={17} />
          {t("调度与执行回执", "Admission and placement")}
        </h2>
        <Flag tone={pending || guestPending ? "warn" : old ? "neutral" : "good"}>
          {pending
            ? t("创建回执待核对", "Awaiting create receipt")
            : guestPending
              ? waiting
                ? t("已分配，等待来宾握手", "Allocated · awaiting guest")
                : t("来宾未就绪", "Guest readiness unconfirmed")
              : old
                ? t("历史记录", "Historical record")
                : t("就绪已确认", "Readiness confirmed")}
        </Flag>
      </div>
      <div className="receipt-two">
        <section>
          <h3>{t("控制面已受理", "Control plane admission")}</h3>
          <dl className="receipt-facts">
            <Fact name={t("受理时间", "Accepted at")} test="admitted-at">
              {time(run.created)}
            </Fact>
            <Fact name={t("原请求幂等键", "Original idempotency key")}>
              <span className="receipt-request-key">
                <code data-testid="receipt-key">{run.key || missing}</code>
                {run.key && (
                  <Action
                    small
                    test="trace-retry-request"
                    onPress={() => go("sdk", "", { project: run.request.project, replay: run.id })}
                  >
                    {t("载入原请求", "Load original request")} <ArrowRight size={13} />
                  </Action>
                )}
              </span>
            </Fact>
            <Fact name={t("操作号 / 尝试号", "Operation / attempt")}>
              <code>
                {run.id} · {run.attempt}
              </code>
            </Fact>
            <Fact name={t("管理器", "Manager")}>
              <button className="sb-link" onClick={() => go("managers", where.managerId)}>
                {where.managerName}
              </button>
              {" · v" + where.managerRevision}
            </Fact>
            <Fact name={t("环境来源", "Environment origin")}>
              {run.request.instance
                ? t("复用已有实例", "Existing sandbox reused")
                : where.origin === "attached"
                  ? t("接入用户环境", "Connected to a user environment")
                  : where.origin === "created"
                    ? t("按需创建", "On demand")
                    : missing}
            </Fact>
            {where.namespace && <Fact name={t("命名空间", "Namespace")}>{where.namespace}</Fact>}
            {where.warmPoolRef && (
              <Fact name={t("后端预热池", "Provider warm pool")}>{where.warmPoolRef}</Fact>
            )}
          </dl>
        </section>
        <section>
          <h3>{t("后端与执行器确认", "Provider and executor acknowledgement")}</h3>
          <dl className="receipt-facts">
            <Fact name={t("实际执行节点", "Confirmed node")} test="placement-node">
              {nodeKnown ? (
                <button
                  className="sb-link"
                  onClick={() => go("managers", where.managerId, { tab: "nodes", node: where.id })}
                >
                  {where.name}
                </button>
              ) : pending ? (
                wait
              ) : (
                missing
              )}
            </Fact>
            <Fact name={t("后端实例标识", "Provider instance ID")}>
              <code data-testid="trace-external-id">
                {pending ? wait : where.externalId || missing}
              </code>
            </Fact>
            <Fact name={t("后端对象创建时间", "Native object creation")} test="native-created-at">
              {pending ? wait : moment(receipt?.objectCreatedAt, t)}
            </Fact>
            <Fact name={t("就绪回执时间", "Ready acknowledgement")} test="provider-ready-at">
              {pending
                ? wait
                : guestPending && waiting
                  ? t("等待来宾执行器握手", "Awaiting guest handshake")
                  : moment(receipt?.readyAt, t)}
            </Fact>
            {receipt?.recoveredAt != null && (
              <Fact name={t("找回原回执", "Receipt recovered at")} test="recovered-at">
                {time(receipt.recoveredAt)}
              </Fact>
            )}
            {run.request.task !== "write" && <Fact name={t("后端命令 ID", "Backend command ID")} test="backend-command-id">
              <code>
                {receipt?.commandId ||
                  (where.collector === "ssh"
                    ? t("仅 SSH 通道，无持久命令 ID", "SSH channel only · no durable command ID")
                    : guestPending
                      ? t("尚未登记命令", "No command registered")
                      : pending
                        ? wait
                        : missing)}
              </code>
            </Fact>}
          </dl>
        </section>
      </div>
      {old && (
        <p className="receipt-note">
          {t(
            "此历史记录保留当时的位置，独立的就绪回执与后端命令标识未采集。",
            "This historical record preserves its placement. Separate readiness and backend command receipts were not collected.",
          )}
        </p>
      )}
    </Panel>
  );
}

export function PlacementAlerts({ run }: { run: Run }) {
  const t = useWords(),
    apply = useReceiptAction();
  const pending = run.receipt?.placement === "unconfirmed",
    guestPending = run.receipt?.placement === "guestPending",
    waiting = run.phase === "provisioning";
  if (run.receipt?.dispatchIssue)
    return (
      <div className="behavior-attention" data-testid="dispatch-stopped">
        <div>
          <strong>{t("派发前检查未通过", "Dispatch preflight failed")}</strong>
          <p>{reason(run.receipt.dispatchIssue, t)}</p>
        </div>
      </div>
    );
  if (!waiting || (!pending && !guestPending)) return null;
  return (
    <div className="behavior-placement-alert">
      {pending && (
        <div className="receipt-callout">
          <p>
            {t(
              "已接受原请求，创建回执尚未到达。按同一操作号查回模拟后端对象，再确认节点和启动命令。",
              "The original request was accepted. Look up its provider object by operation ID to recover placement and start the command.",
            )}
          </p>
          <Action
            primary
            small
            test="recover-placement"
            onPress={() => apply((s) => recoverPlacement(s, run.id, Date.now()))}
          >
            <RefreshCw size={14} />
            {t("核对原创建回执", "Recover placement")}
          </Action>
        </div>
      )}
      {guestPending && (
        <div className="receipt-callout">
          <p>
            {t(
              "后端已确认节点与原生实例标识。来宾执行器握手完成后，才向这个实例派发原命令。",
              "The provider has confirmed the node and native object ID. Command dispatch waits for the guest runner to handshake on this object.",
            )}
          </p>
          <Action
            primary
            small
            test="confirm-guest-ready"
            onPress={() => apply((s) => confirmGuestReady(s, run.id, Date.now()))}
          >
            <CheckCheck size={14} />
            {t("模拟来宾执行器握手", "Simulate guest handshake")}
          </Action>
        </div>
      )}
    </div>
  );
}

export function Cancellation({ run }: { run: Run }) {
  const apply = useReceiptAction(),
    t = useWords(),
    receipt = run.receipt;
  if (
    !receipt ||
    (receipt.cancel === "none" &&
      (!receipt.commandId ||
        run.request.task === "write" ||
        receipt.placement !== "ready" ||
        run.resource.collector === "ssh" ||
        run.phase !== "running"))
  )
    return null;
  const pending = receipt.cancel === "requested";
  return (
    <div className="receipt-command-controls">
      {pending ? (
        <>
          <span>
            {t(
              "取消请求已登记，等待执行器确认进程终态。",
              "Cancellation requested. Awaiting the executor’s process receipt.",
            )}
          </span>
          <Action
            small
            test="confirm-cancel"
            onPress={() => apply((s) => reconcileCancellation(s, run.id))}
          >
            <CheckCheck size={14} />
            {t("核对取消回执", "Confirm cancellation")}
          </Action>
        </>
      ) : receipt.cancel === "confirmed" ? (
        <span data-testid="cancel-confirmed">
          {receipt.commandId
            ? t("执行器已确认取消", "Cancellation acknowledged by executor")
            : t("命令登记前已撤销操作", "Operation cancelled before command registration")}
        </span>
      ) : (
        <Action
          small
          test="request-cancel"
          onPress={() => apply((s) => requestCancellation(s, run.id))}
        >
          <Square size={12} />
          {t("请求取消命令", "Request cancellation")}
        </Action>
      )}
    </div>
  );
}

function releaseText(run: Run, t: T) {
  switch (run.receipt?.release) {
    case "held":
      return t("环境租约持有中", "Environment lease held");
    case "pending":
      return t("环境释放回执待核对", "Release acknowledgement pending");
    case "released":
      return t("托管环境已回收", "Managed environment reclaimed");
    case "detached":
      return t("平台连接已断开", "Platform connection detached");
    case "retained":
      return t("常驻实例继续保留", "Persistent sandbox retained");
    default:
      return t("历史记录未采集", "Absent in historical record");
  }
}
function releaseTime(run: Run, field: "releaseRequestedAt" | "releasedAt", t: T): string {
  const receipt = run.receipt;
  if (!receipt) return t("未采集", "Not collected");
  if (receipt[field] !== null) return time(receipt[field]);
  if (receipt.release === "retained") return t("沿用实例租约", "Existing lease retained");
  if (field === "releaseRequestedAt" && receipt.release === "held")
    return t("尚未请求", "Not requested");
  if (field === "releasedAt" && receipt.release === "pending") return t("等待回执", "Awaiting receipt");
  if (field === "releasedAt" && receipt.release === "held") return t("尚未释放", "Not yet released");
  return t("未采集", "Not collected");
}
export function EnvironmentReceipt({ run }: { run: Run }) {
  const { store } = useDesk(),
    t = useWords();
  const receipt = run.receipt;
  const provider = receipt ? inspectProviderObject(store, run) : undefined;
  const commands = provider?.commands.filter(
    (c) => c.operationId === run.id && c.attemptId === run.attempt,
  );
  const markers = provider?.markers.filter((m) => m === run.id);
  const unknown = t("未采集", "Not collected");
  const state =
    provider?.state === "deleted"
      ? t("已删除，保留删除记录", "Deleted · tombstone retained")
      : provider?.state === "detached"
        ? t("已断开，保留连接记录", "Detached · receipt retained")
        : provider?.state === "ready"
          ? t("后端对象就绪", "Provider object ready")
          : provider?.state === "booting"
            ? t("后端已分配，来宾启动中", "Allocated · guest booting")
            : unknown;
  return (
    <Panel className="receipt-panel" test="environment-receipt">
      <div className="sb-cardhead">
        <h2>
          <Layers3 size={17} />
          {t("环境释放与后端核对", "Environment release and provider inspection")}
        </h2>
        <span data-testid="environment-release" data-release={receipt?.release ?? "unobserved"}>
          <Flag tone={receipt?.release === "pending" ? "warn" : "neutral"}>{releaseText(run, t)}</Flag>
        </span>
      </div>
      <div className="receipt-two">
        <section>
          <h3>{t("容量与所有权", "Capacity and ownership")}</h3>
          <dl className="receipt-facts">
            <Fact name={t("本次执行槽", "Execution slot")}>
              {holdsLease(run) ? t("已分配", "Reserved") : t("已归还", "Returned")}
            </Fact>
            <Fact name={t("环境容量", "Environment capacity")} test="environment-reservation">
              {!receipt
                ? unknown
                : run.request.instance
                  ? t("由原实例租约管理", "Owned by the existing sandbox lease")
                  : run.resource.origin === "attached"
                    ? t("按接入协议管理连接通道", "Connection channel managed by its adapter")
                    : environmentReserved(run)
                      ? t("仍计入预留", "Still reserved")
                      : t("已归还容量", "Capacity returned")}
            </Fact>
            <Fact name={t("释放请求", "Release requested")}>
              {releaseTime(run, "releaseRequestedAt", t)}
            </Fact>
            <Fact name={t("释放确认", "Release acknowledged")}>
              {releaseTime(run, "releasedAt", t)}
            </Fact>
          </dl>
        </section>
        <section data-testid="provider-inspection">
          <h3>{t("独立模拟后端记录", "Independent simulated provider record")}</h3>
          <dl className="receipt-facts">
            <Fact name={t("后端对象状态", "Provider object state")} test="provider-object-state">
              {state}
            </Fact>
            <Fact name={t("后端对象标识", "Native object ID")}>
              <code data-testid="provider-object-id">{provider?.externalId || unknown}</code>
            </Fact>
            {provider && (
              <Fact name={t("后端创建时间", "Provider creation time")} test="provider-created-at">
                {moment(provider.createdAt, t)}
              </Fact>
            )}
            {provider && ["firecracker", "windows", "kata"].includes(run.request.backend) && (
              <Fact
                name={t("后端登记来宾就绪时间", "Guest ready in provider record")}
                test="provider-guest-ready"
              >
                {provider.readyAt === null && provider.state === "booting"
                  ? t("尚无握手回执", "No handshake yet")
                  : moment(provider.readyAt, t)}
              </Fact>
            )}
            {provider?.releasedAt != null && (
              <Fact name={t("后端回收 / 断开时间", "Provider release time")}>
                {time(provider.releasedAt)}
              </Fact>
            )}
            <Fact
              name={t("本次尝试登记命令数", "Commands for this attempt")}
              test="provider-command-count"
            >
              {commands?.length ?? unknown}
            </Fact>
            {commands?.length ? (
              <Fact name={t("登记命令状态", "Registered command states")}>
                {commands.map((cmd, index) => (
                  <span className="receipt-token" key={cmd.id ?? index}>
                    <code>{cmd.id || t("通道回执", "Channel receipt")}</code>
                    {" · "}
                    {
                      {
                        running: t("进程运行中", "Process running"),
                        succeeded: t("进程成功退出", "Process exited successfully"),
                        failed: t("进程执行失败", "Process failed"),
                        cancelled: t("已确认取消", "Cancellation confirmed"),
                      }[cmd.state]
                    }
                  </span>
                ))}
              </Fact>
            ) : null}
            {run.request.task === "append" && (
              <>
                <Fact name={t("追加标记文件", "Append marker file")}>
                  <code>audit/operations.log</code>
                </Fact>
                <Fact
                  name={t("此操作号出现次数", "Occurrences of this operation ID")}
                  test="provider-marker-count"
                >
                  {markers?.length ?? unknown}
                </Fact>
              </>
            )}
          </dl>
        </section>
      </div>
    </Panel>
  );
}

export function ReleaseAlert({ run }: { run: Run }) {
  const t = useWords(),
    apply = useReceiptAction(),
    { store } = useDesk();
  if (run.receipt?.release !== "pending") return null;
  const provider = inspectProviderObject(store, run);
  const blocked = awaitsEvidenceStaging(run);
  const confirmed = provider?.state === "deleted" || provider?.state === "detached";
  const description = blocked
    ? t(
        "工作区材料尚未冻结，预留容量仍由原环境持有。",
        "Workspace evidence is still being staged. The original reservation stays held.",
      )
    : confirmed
      ? t(
          "后端已报告回收或断开，平台正等待核对该回执。",
          "The provider reports deletion or detachment. The platform is waiting to reconcile that receipt.",
        )
      : t(
          "作业槽已归还，环境预留会在后端确认释放后归还。",
          "The job slot was returned. The environment reservation will return after its provider acknowledges release.",
        );
  return (
    <div className="behavior-attention" data-testid="release-attention">
      <div>
        <strong>{t("环境释放待确认", "Environment release pending")}</strong>
        <p>{description}</p>
      </div>
      <Action
        small
        test="reconcile-release"
        disabled={blocked}
        onPress={() => apply((s) => reconcileRelease(s, run.id))}
      >
        <RefreshCw size={14} />
        {t("核对环境释放回执", "Reconcile environment release")}
      </Action>
    </div>
  );
}

export function auditGapDescription(reason: "unavailable" | "notInstrumented" | "captureLimit", t: T) {
  if (reason === "captureLimit")
    return t(
      "差异正文超过本次可选采集上限，文件路径已保留",
      "The diff exceeded this operation's optional capture limit. The path was retained",
    );
  return reason === "notInstrumented"
    ? t("此环境未安装对应采集器", "This environment has no collector for this source")
    : t(
        "采集或材料生成暂不可用，本次未取得该来源材料",
        "Capture or material preparation was unavailable for this operation",
      );
}

const sourceNames = (t: T) => ({
  manager: t("管理器", "Manager"),
  executor: t("执行器", "Executor"),
  workspace: t("工作区", "Workspace"),
  egress: t("出口", "Egress"),
});
export function SourceReceipts({ run }: { run: Run }) {
  const t = useWords(),
    names = sourceNames(t);
  const events = sourceProgress(run);
  const entries = new Map(events.map((x) => [x.source, x]));
  const fileNote =
    run.request.task === "write"
      ? t("文件 API 的前后版本", "Before/after versions from the file API")
      : run.resource.capture.workspaceDiff
        ? isBackground(run.request) || run.concurrentCommandIds?.length
          ? t("后台命令并行期间检查点间的净变化", "Net changes between checkpoints during background commands")
          : t("工作区检查点间的净变化", "Net changes between workspace checkpoints")
        : t("文件内容未采集", "File contents not collected");
  const coverage = {
    manager: t("接单与调度事件", "Admission and placement events"),
    executor: policyExit(run)
      ? t(
          "原 SSH 通道在结案前未提供远端退出回执",
          "Original SSH channel supplied no remote exit receipt before closure",
        )
      : run.manual
        ? t("SSH 人工核对终态", "SSH outcome confirmed by an operator")
        : run.resource.collector === "ssh"
          ? t("SSH 通道回执，无持久命令 ID", "SSH channel receipts, no durable command ID")
          : t("执行器的操作与结果回执", "Operation and result receipts from the runner"),
    workspace: <>{fileNote}<ConcurrentCommandSources run={run} /></>,
    egress: run.resource.capture.egress
      ? t(
          "目的主机与策略决策。HTTP 路径和正文未采集。",
          "Destination and policy decision. HTTP path and content are not collected.",
        )
      : t("出口流量未采集", "Egress traffic not collected"),
  };
  return (
    <div className="receipt-streams">
      <h3>{t("来源水位与采集范围", "Source watermarks and coverage")}</h3>
      {!run.sourceTails && (
        <p className="receipt-note">
          {t(
            "历史记录仅保留操作级序号，分来源尾标和水位未采集。",
            "Historical records contain operation-level sequence numbers. Source watermarks and end markers were not collected.",
          )}
        </p>
      )}
      <div className="sb-table-scroll">
        <table className="sb-table" data-testid="source-watermarks">
          <thead>
            <tr>
              {[
                t("来源", "Source"),
                t("已收", "Received"),
                t("连续水位", "Watermark"),
                t("尾序号", "End sequence"),
                t("缺号", "Missing"),
                t("采集范围", "Capture scope"),
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(["manager", "executor", "workspace", "egress"] as const).map((source) => {
              const stream = entries.get(source);
              const gap = run.audit?.gaps.find((g) => g.source === source);
              return (
                <tr key={source} data-testid={"source-" + source}>
                  <td>{names[source]}</td>
                  <td>{stream?.received ?? "—"}</td>
                  <td>{stream?.watermark ?? "—"}</td>
                  <td>{stream ? (stream.final ?? t("待尾标", "Awaiting marker")) : "—"}</td>
                  <td>
                    {stream
                      ? stream.missing.length
                        ? stream.missing.join(", ")
                        : stream.final === null
                          ? t("尚无已知缺号", "No known gaps")
                          : "0"
                      : "—"}
                  </td>
                  <td>
                    {gap
                      ? auditGapDescription(gap.reason, t)
                      : !stream && run.sourceTails
                        ? t("本次未纳入该来源", "Not collected for this operation")
                        : coverage[source]}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function TraceLineage({ run }: { run: Run }) {
  const { store, route } = useDesk(),
    t = useWords(),
    [open, setOpen] = useState(false);
  const related = store.runs.filter(
    (r) =>
      !!run.trace &&
      r.request.project === run.request.project &&
      r.trace === run.trace &&
      r.id !== run.id,
  );
  const missing = t("未采集", "Not collected");
  return (
    <Panel className="receipt-panel receipt-lineage" test="trace-context">
      <div className="sb-cardhead">
        <h2>
          <Network size={17} />
          {t("调用链关联", "Trace lineage")}
        </h2>
        <small>
          {store.projects.find((p) => p.id === run.request.project)?.name ?? run.request.project}
        </small>
      </div>
      <dl className="receipt-context-fields">
        <Fact name="Trace ID">
          <code data-testid="lineage-trace">{run.trace || missing}</code>
        </Fact>
        <Fact name={t("上游 Span ID", "Parent span ID")} test="lineage-parent">
          <code>{run.parentSpan || (run.receipt ? t("未传入", "Not supplied") : missing)}</code>
        </Fact>
        <Fact name={t("本操作 Span ID", "Operation span ID")}>
          <code data-testid="lineage-span">{run.span || missing}</code>
        </Fact>
        <Fact name="Trace flags">
          <code>{run.traceFlags ?? missing}</code>
        </Fact>
      </dl>
      {related.length > 0 ? (
        <div className="receipt-related">
          <h3>{t("同一项目和 Trace 的其他调用", "Other operations in this project and trace")}</h3>
          {related.map((r) => (
            <button
              className="cp-activity"
              key={r.id}
              data-testid={"related-operation-" + r.id}
              onClick={() => go("traces", r.id, route.params)}
            >
              <span>
                <strong>{taskName(r.request.task, t)}</strong>
                <small>
                  {r.id} · {r.request.session} · {time(r.created)}
                </small>
              </span>
              <span>
                {r.parentSpan === run.span
                  ? t("直接下游", "Direct child")
                  : run.parentSpan === r.span
                    ? t("直接上游", "Direct parent")
                    : r.parentSpan && r.parentSpan === run.parentSpan
                      ? t("同一上游", "Shared parent")
                      : t("关联调用", "Related call")}{" "}
                <ArrowRight size={14} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="receipt-note">
          {t(
            "当前项目中仅记录了这一项关联调用。",
            "Only this operation is recorded for this project and trace.",
          )}
        </p>
      )}
      <button
        type="button"
        className="receipt-expand"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <span>{t("归属与关联 ID", "Identity and correlation")}</span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <dl className="receipt-context-fields">
          {Object.entries({
            project_id: run.request.project,
            session_id: run.request.session,
            operation_id: run.id,
            attempt_id: run.attempt,
            sandbox_id: run.sandbox,
            node_id:
              run.receipt?.placement === "unconfirmed"
                ? t("等待后端确认", "Awaiting provider acknowledgement")
                : run.resource.id || missing,
            manager_id: run.resource.managerId,
            manager_revision: run.resource.managerRevision,
            cluster_id: run.resource.clusterId,
            backend_instance_id:
              run.receipt?.placement === "unconfirmed"
                ? t("等待后端确认", "Awaiting provider acknowledgement")
                : run.resource.externalId || missing,
          }).map(([key, value]) => (
            <Fact key={key} name={key}>
              <code>{value}</code>
            </Fact>
          ))}
        </dl>
      )}
    </Panel>
  );
}
