import { isBackground } from "./request-types";
import { useState } from "react";
import { ArrowUpRight, Terminal } from "lucide-react";
import { getBackgroundCommandLogs, getCommandStatus, interruptCommand } from "./command-api";
import { href, useDesk } from "./context";
import { Definition, reason, useChange } from "./controls";
import { ProjectPicker } from "./project-scope";
import { Action, Badge, Field, Panel, time, useWords } from "./ui";
import type { Exclusion, Run } from "./model";
import "./sdk-receipts.css";

export function commandRecoveryParams(run: Run): Record<string, string> {
  return {
    project: run.request.project,
    tab: "recovery",
    workflow: "command-recovery",
    sandboxId: run.sandbox,
    commandId: run.receipt?.commandId ?? "",
  };
}

export function SdkCommandRecovery({ owner }: { owner: string }) {
  const { store, route } = useDesk();
  const t = useWords();
  const apply = useChange();
  const [project, setProject] = useState(owner);
  const [sandboxId, setSandboxId] = useState(route.params.sandboxId ?? "");
  const [commandId, setCommandId] = useState(route.params.commandId ?? "");
  const [cursor, setCursor] = useState(route.params.cursor ?? "0");
  const [connected, setConnected] = useState(false);
  const [log, setLog] = useState<{ content: string; hasMore: boolean }>();
  const [logError, setLogError] = useState<Exclusion>();
  const authorized = store.projects.some((p) => p.id === project && p.keys.some((key) => key.active));
  const status = connected && authorized ? getCommandStatus(store, project, sandboxId.trim(), commandId.trim()) : undefined;
  const operation = status?.value && store.runs.find((run) =>
    run.id === status.value?.operationId && run.request.project === project);
  const retainedOperation = status?.error === "commandUnavailable" && store.runs.find((run) =>
    run.request.project === project && run.sandbox === sandboxId.trim() && run.receipt?.commandId === commandId.trim());
  const nativeStatus = status?.value;
  const nativePhase = nativeStatus?.running ? "running" : nativeStatus?.error === "interrupted"
    ? "cancelled" : nativeStatus?.exitCode == null ? "unknown" : nativeStatus.exitCode === 0 ? "succeeded" : "failed";
  const background = operation && isBackground(operation.request);
  const waitEnded = route.params.waitEnded;
  function clearLog() {
    setLog(undefined);
    setLogError(undefined);
  }
  function clearTarget() {
    setConnected(false);
    setCursor("0");
    clearLog();
  }
  function readLogs() {
    const result = getBackgroundCommandLogs(store, project, sandboxId.trim(), commandId.trim(),
      /^\d+$/.test(cursor) ? Number(cursor) : -1);
    if (!result.value) {
      setLogError(result.error);
      return;
    }
    const { content, cursor: next, hasMore } = result.value;
    setLog((old) => ({ content: (old?.content ?? "") + content, hasMore }));
    setLogError(undefined);
    setCursor(String(next));
  }
  return (
    <Panel className="sdk-lookup" test="command-recovery">
      <div className="sb-cardhead"><h2><Terminal size={17} />{t("查回原命令", "Recover the original command")}</h2></div>
      <div className="sdk-lookup-body">
        {waitEnded && <p className="sb-note" data-testid="client-wait-ended">{!route.params.commandId
          ? t("本次等待已结束，尚未收到命令 ID。可在原操作查看启动回执。", "This wait ended before a command ID arrived. Check the original operation for its startup receipt.")
          : waitEnded === "timeout"
          ? t("客户端等待已到期。可用原命令 ID 查询执行状态。", "The client wait expired. Use the original command ID to check its status.")
          : t("已停止本次客户端等待。可用原命令 ID 查询执行状态。", "This client stopped waiting. Use the original command ID to check its status.")}</p>}
        {waitEnded && route.params.operationId && <p><a className="sb-link" data-testid="command-pending-operation"
          href={href("traces", route.params.operationId, { project: owner })}>
          {t("查看原操作", "View original operation")}
        </a></p>}
        <p className="sb-help">{t(
          "使用启动确认返回的沙箱 ID 和命令 ID。重连和读取会访问原执行记录，且不续租。",
          "Use the sandbox and command IDs returned at startup. Reconnecting and reading access the original execution without extending its lifetime.",
        )}</p>
        <div className="sdk-lookup-fields">
          <Field title={t("命令所属项目", "Command project")}>
            <ProjectPicker purpose="target" test="command-project" value={project}
              label={t("命令所属项目", "Command project")}
              change={(next) => { setProject(next); setSandboxId(""); setCommandId(""); clearTarget(); }} />
          </Field>
          <Field title={t("沙箱 ID", "Sandbox ID")}>
            <input data-testid="command-sandbox-id" value={sandboxId} spellCheck={false} autoComplete="off"
              onChange={(e) => { setSandboxId(e.target.value); clearTarget(); }} />
          </Field>
          <Field title={t("命令 ID", "Command ID")}>
            <input data-testid="command-id" value={commandId} spellCheck={false} autoComplete="off"
              onChange={(e) => { setCommandId(e.target.value); clearTarget(); }} />
          </Field>
          <Field title={t("后台日志字节位置", "Background log byte cursor")}>
            <input data-testid="command-log-cursor" value={cursor} inputMode="numeric" autoComplete="off"
              onChange={(e) => { setCursor(e.target.value); clearLog(); }} />
          </Field>
        </div>
        {!authorized && <p className="sb-error" role="alert">{reason("credential", t)}</p>}
        <div className="sb-actions sb-wrap">
          <Action primary small test="command-connect" disabled={!authorized || !sandboxId.trim() || !commandId.trim()}
            onPress={() => { setConnected(true); setLogError(undefined); }}>
            {t("重连并查询状态", "Reconnect and check status")}
          </Action>
          {authorized && status?.value && background && <Action small test="command-read-logs" onPress={readLogs}>
            {t("读取增量日志", "Read new log bytes")}
          </Action>}
          {authorized && status?.value?.running && !operation?.supervision?.cancelRequestedAt && !operation?.service?.stopRequestedAt &&
            <Action small test="command-interrupt" onPress={() => apply((state) =>
              interruptCommand(state, project, sandboxId.trim(), commandId.trim()))}>
              {t("请求中断原命令", "Interrupt original command")}
            </Action>}
        </div>
        {authorized && status?.error && <p data-testid="command-error" className="sb-error" role="alert">{reason(status.error, t)}</p>}
        {retainedOperation && <a className="sb-link" data-testid="command-retained-operation"
          href={href("traces", retainedOperation.id, { project })}>
          {t("打开已留存的原操作", "Open the retained original operation")} <ArrowUpRight size={14} />
        </a>}
        {authorized && status?.value && <div className="sdk-lookup-result" data-testid="command-status" aria-live="polite">
          <Definition items={[
            [t("命令", "Command"), <code>{status.value.content}</code>],
            [t("执行状态", "Execution state"), <Badge state={nativePhase} />],
            [t("实际退出码", "Actual exit code"), status.value.exitCode ?? "—"],
            [t("开始", "Started"), time(status.value.startedAt)],
            [t("结束", "Finished"), status.value.finishedAt === null ? "—" : time(status.value.finishedAt)],
          ]} />
          {status.value.error && <p className="sb-help">{status.value.error === "interrupted"
            ? t("原执行器已确认命令中断。", "The original runner confirmed interruption.")
            : status.value.error}</p>}
          {!background && <p className="sb-help">{t("此命令的前台流无法通过后台日志接口重放。", "Background logs are available for commands started in the background.")}</p>}
          <a className="sb-link" data-testid="command-operation-link" href={href("traces", status.value.operationId, { project })}>
            {t("打开原操作", "Open original operation")} <ArrowUpRight size={14} />
          </a>
        </div>}
        {authorized && logError && <p className="sb-error" role="alert">{reason(logError, t)}</p>}
        {authorized && status?.value && log && <div className="sdk-lookup-result">
          <pre className="cp-codeblock sdk-command-log" data-testid="command-log">{log.content}</pre>
          <p className="sb-help" role="status">{log.hasMore
            ? t("还有可读字节。", "More bytes are available.")
            : t("已读到当前末尾。", "Read to the current end.")}</p>
        </div>}
      </div>
    </Panel>
  );
}
