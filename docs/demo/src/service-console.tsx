import { isBackground } from "./request-types";
import { Activity } from "lucide-react";
import { getService, reconcileServiceStop } from "./background-services";
import { interruptCommand } from "./command-api";
import { Definition, taskName, useChange } from "./controls";
import { go, href, useDesk } from "./context";
import type { Run } from "./model";
import { commandForAttempt, inspectProviderObject } from "./provider-ledger";
import { Action, Badge, Panel, deadline, useWords, type T } from "./ui";
import "./service-console.css";

type Service = NonNullable<Run["service"]>;

function serviceFailure(reason: Service["reason"], t: T) {
  switch (reason) {
    case "startup_failed":
      return t("原执行器报告服务启动失败。", "The original runner reported a startup failure.");
    case "readiness_timeout":
      return t("就绪探测在截止时间前未成功。", "The readiness probe did not succeed before its deadline.");
    case "port_in_use":
      return t("本工作区内该端口已被占用。", "The port is already in use in this workspace.");
    case "process_exit":
      return t("原执行器已确认服务进程树退出。", "The original runner confirmed service process tree exit.");
    default:
      return "";
  }
}

export function RunBadge({ run }: { run: Run }) {
  return <Badge state={run.phase} />;
}

function openProbe(run: Run, service: Service) {
  go("sdk", "", {
    project: run.request.project,
    instance: run.sandbox,
    session: run.request.session,
    task: "probeService",
    port: String(service.port),
    path: service.readyPath,
  });
}

export function ServiceDetail({ run }: { run: Run }) {
  const { store } = useDesk(),
    t = useWords();
  const service = run.service;
  if (!service) return null;
  const project = run.request.project,
    workspace = store.instances.find((i) => i.project === project && i.id === run.sandbox);
  const commandId = run.receipt?.commandId;
  const canProbe = Boolean(commandId && run.phase === "running" &&
    workspace?.phase === "running" && workspace.expires > store.clock);
  const health = service.state === "ready" ? "healthy"
    : service.reason === "readiness_timeout" && run.phase === "running" ? "unhealthy"
      : run.phase === "running" || run.phase === "provisioning" ? "pending" : "unavailable";
  const healthText = {
    healthy: t("健康", "Healthy"),
    unhealthy: t("探测超时", "Probe timed out"),
    pending: t("待探测", "Pending probe"),
    unavailable: t("不可用", "Unavailable"),
  }[health];
  const stamp = (at?: number | null) => at == null ? "—" : deadline(at, store.clock);
  const diagnostic = serviceFailure(service.reason, t);
  return (
    <Panel className="sb-service-detail" test="service-detail">
      <div className="sb-cardhead">
        <h2><Activity size={17} />{t("HTTP 应用探测", "HTTP application probe")}</h2>
        <span data-testid="application-health" data-state={health} role="status"
          className={`sb-badge sb-application-health sb-${health === "healthy" ? "ready" : health === "unhealthy" ? "failed" : "pending"}`}>
          <i aria-hidden="true" />{healthText}
        </span>
      </div>
      <div className="cp-padded">
        <Definition items={[
          [t("应用名称", "Application name"), service.name],
          [t("工作区内地址", "Workspace-local endpoint"),
            <code data-testid="service-local-endpoint">http://localhost:{service.port}{service.readyPath}</code>],
          [t("探测截止时间", "Probe deadline"), stamp(service.readyDeadlineAt)],
          [t("最近确认健康", "Last confirmed healthy"), stamp(service.readyAt)],
        ]} />
        {diagnostic && <p className="sb-help" data-testid="service-diagnostic">{diagnostic}</p>}
        {canProbe && <Action small test="service-run-probe" onPress={() => openProbe(run, service)}>
          {t("在此工作区运行探测", "Run probe in this workspace")}
        </Action>}
      </div>
    </Panel>
  );
}

export function ServiceCommandControls({ run }: { run: Run }) {
  const { commit } = useDesk();
  const t = useWords();
  const apply = useChange();
  const service = run.service;
  const commandId = run.receipt?.commandId;
  if (!service || !commandId || !["running", "unknown"].includes(run.phase)) return null;
  const project = run.request.project;
  const awaiting = service.state === "stopping" ||
    (service.state === "unknown" && service.stopRequestedAt != null);
  return (
    <div className="trace-run-limit">
      {awaiting ? (
        <>
          <span data-testid="command-interruption-pending">
            {t("已请求中断。项目槽保留，等待原执行器确认整个进程树退出。", "Interruption requested. The project slot is held until the original runner confirms process tree exit.")}
          </span>
          <Action small test="service-confirm-stop" onPress={() => commit((s) => reconcileServiceStop(s, project, service.id))}>
            {t("核对原退出回执", "Check original exit receipt")}
          </Action>
        </>
      ) : (
        <>
          <span>{t("后台命令占用一个项目执行槽。此工作区可接收独立命令。", "The background command holds one project execution slot. The workspace can run independent commands.")}</span>
          <Action small test="service-stop" onPress={() => apply((s) => interruptCommand(s, project, run.sandbox, commandId))}>
            {t("请求中断原命令", "Interrupt original command")}
          </Action>
        </>
      )}
    </div>
  );
}

export function ServicesList({ runs }: { runs: Run[] }) {
  const t = useWords();
  const services = runs.filter((run) => isBackground(run.request));
  if (!services.length) return null;
  return (
    <Panel className="sb-service-detail" test="workspace-services">
      <div className="sb-cardhead">
        <h2><Activity size={17} />{t("后台命令", "Background commands")} <em>{services.length}</em></h2>
      </div>
      <div className="cp-padded sb-service-list">
        {services.map((run) => <div key={run.id} className="sb-service-row">
          <div>
            <button type="button" className="sb-link" onClick={() => go("traces", run.id, { project: run.request.project })}>
              {run.service?.name ?? taskName(run.request.task, t)}
            </button>
            <small className="cp-sub">
              {run.service ? `localhost:${run.service.port} · ` : ""}{run.receipt?.commandId ?? "—"}
            </small>
          </div>
          <RunBadge run={run} />
        </div>)}
      </div>
    </Panel>
  );
}

export function ConcurrentCommandSources({ run }: { run: Run }) {
  const { store } = useDesk();
  const t = useWords();
  if (run.request.task === "write" || !run.concurrentCommandIds?.length) return null;
  const project = run.request.project;
  const handles = new Set(run.concurrentCommandIds);
  const sharedDirectory = handles.delete("shared-directory");
  const sources = [...handles].flatMap((id) => {
    const operation = store.runs.find((candidate) =>
      candidate.request.project === project && candidate.receipt?.commandId === id);
    return operation ? [{ id: operation.id, name: operation.service?.name ?? taskName(operation.request.task, t) }] : [];
  });
  return (
    <ul className="sb-concurrent-services" aria-label={t("并行后台命令", "Concurrent background commands")}>
      {sources.map((source) => (
        <li key={source.id}>
          <a className="sb-link" href={href("traces", source.id, { project })}>{source.name}</a>
        </li>
      ))}
      {sharedDirectory && <li>{t("共享目录中的后台命令", "Background command in a shared directory")}</li>}
      {sources.length < handles.size && <li>{t("后台命令回执不可用", "Background command receipt unavailable")}</li>}
    </ul>
  );
}

export function ServiceProbeContext({ run }: { run: Run }) {
  const { store } = useDesk(),
    t = useWords();
  if (run.request.task !== "probeService" || !run.request.serviceId) return null;
  const serviceRun = getService(store, run.request.project, run.request.serviceId);
  if (!serviceRun || serviceRun.sandbox !== run.sandbox) return null;
  return (
    <p className="sb-help" data-testid="service-probe-origin">
      {t("所探测的服务", "Probed service")}{" "}
      <button type="button" className="sb-link" onClick={() => go("traces", serviceRun.id, { project: run.request.project })}>
        {serviceRun.service?.name}
      </button>{" "}
      <RunBadge run={serviceRun} />
    </p>
  );
}

export function ResidualProcessTree({ run }: { run: Run }) {
  const { store } = useDesk(),
    t = useWords();
  if (run.service || run.phase !== "running") return null;
  const tree = commandForAttempt(inspectProviderObject(store, run), run)?.tree;
  if (!tree || tree.parentExitedAt == null || tree.exitedAt != null) return null;
  return (
    <div className="behavior-attention" data-testid="residual-process-tree">
      <div>
        <strong>{t("命令进程树仍有活动进程", "The command process tree is still active")}</strong>
        <p>{isBackground(run.request) ? t(
          "父 Shell 已退出。原执行器仍在等待受管后代进程退出，后台命令继续占用一个执行槽。",
          "The parent shell exited. The runner is waiting for managed descendants, and the background command still holds one execution slot.",
        ) : t(
          "父 Shell 已退出。原执行器仍在等待受管后代进程退出，作业槽与工作区锁仍在占用。",
          "The parent shell exited. The original runner is waiting for managed descendants. The job slot and workspace lock are still held.",
        )}</p>
      </div>
    </div>
  );
}
