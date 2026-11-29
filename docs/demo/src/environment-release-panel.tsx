import { useState } from "react";
import { useDesk } from "./context";
import { getEnvironmentRelease } from "./environment-release";
import type { Instance } from "./model";
import { Definition, Flag } from "./controls";
import { Action, Panel, deadline, useWords } from "./ui";

export function EnvironmentReleasePanel({box}:{box:Instance}) {
  const {store} = useDesk(), t = useWords(), [checked,setChecked] = useState<number|null>(null);
  const receipt = getEnvironmentRelease(store,box.project,box.id);
  if (!receipt) return null;
  const pending = receipt.state === "pending";
  const reason = receipt.reason === "backend_unavailable" ? t("等待原管理器恢复连接", "Waiting for the original manager") :
    receipt.reason === "identity_mismatch" ? t("原后端身份无法核对", "Original backend identity is unverified") :
    receipt.reason === "evidence_staging" ? t("等待必要文件固定", "Waiting for required file staging") :
    receipt.reason === "commands_pending" ? t("等待原命令退出确认", "Waiting for original command exit receipts") : "—";
  return <Panel test="environment-release-receipt">
    <div className="sb-cardhead"><h2>{t("释放回执", "Release receipt")}</h2>
      <Flag tone={pending?"warn":"good"}>{pending?t("已受理，待确认", "Accepted, pending"):t("后端已确认释放", "Backend release confirmed")}</Flag>
    </div>
    <div className="cp-padded">
      <Definition items={[
        [t("请求受理", "Requested"),deadline(receipt.requestedAt,store.clock)],
        [t("实际释放确认", "Release confirmed"),receipt.confirmedAt===null?t("尚未确认", "Unconfirmed"):deadline(receipt.confirmedAt,store.clock)],
        [t("待确认执行", "Pending operations"),receipt.pendingOperations.length],
        [t("已取消排队", "Queued calls cancelled"),receipt.cancelledQueue.length],
        [t("待处理原因", "Pending reason"),reason],
      ]}/>
      <p className="sb-help">{pending?t("工作区已停止接收新调用，容量保留至原后端确认。此操作影响该沙箱内所有业务会话。", "New calls are fenced. Capacity remains reserved until the original backend confirms. This affects every business session on this sandbox."):
        receipt.action==="detach"?t("平台连接已释放，用户主机由其所有者保留。", "The platform connection is released. The user host is preserved."):t("原后端确认环境已删除，预留容量已归还。", "The original backend confirmed deletion; reserved capacity has been returned.")}</p>
      {!pending&&!receipt.commandStopConfirmed&&<p className="sb-note" data-testid="release-remote-unknown">{t("连接已释放不代表远端进程退出已确认；SSH 策略结案仍保留结果未知标记。", "Connection release does not confirm remote process exit. An SSH policy outcome remains marked as unknown remotely.")}</p>}
      <Action small test="query-release" onPress={()=>setChecked(store.clock)}>{t("查询释放状态", "Query release status")}</Action>
      {checked!==null&&<small className="sb-help" data-testid="release-query-time">{t("最近查询", "Last checked")} {deadline(checked,store.clock)}</small>}
      <details className="behavior-tags"><summary>{t("SDK / API 回执", "SDK / API receipt")}</summary>
        <pre className="sb-code" data-testid="release-receipt-json">{JSON.stringify({project_id:receipt.projectId,sandbox_id:receipt.sandboxId,action:receipt.action,state:receipt.state,
          requested_at:new Date(receipt.requestedAt).toISOString(),confirmed_at:receipt.confirmedAt===null?null:new Date(receipt.confirmedAt).toISOString(),
          affected_operations:receipt.affectedOperations,cancelled_queue:receipt.cancelledQueue,pending_operations:receipt.pendingOperations,
          command_stop_confirmed:receipt.commandStopConfirmed,reason:receipt.reason},null,2)}</pre>
      </details>
    </div>
  </Panel>;
}
