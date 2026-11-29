import type { Run } from "./model";
import { useDesk } from "./context";
import { getSdkExecution } from "./sdk-contract";
import { useWords } from "./ui";

export function SdkExecutionPreview({run}:{run:Run}){
  const {store}=useDesk(),t=useWords();
  if(run.request.task==="write")return null;
  const result=getSdkExecution(store,run.request.project,run.id);
  if(result.state!=="ready")return <p className="sb-help" data-testid="sdk-execution-pending">
    {result.state==="pending"?t("SDK 正在等待原命令的 Execution 结果。","The SDK is waiting for the original command's Execution result."):
      t("原执行结果仍需核对，SDK 不会返回猜测的退出码。","The original outcome needs verification. The SDK does not return a guessed exit code.")}
  </p>;
  const value=result.value;
  const wire={id:value.id,operation_id:value.operationId,sandbox_id:value.sandboxId,background:value.background,
    exit_code:value.exitCode,started_at:value.startedAt===null?null:new Date(value.startedAt).toISOString(),
    finished_at:value.finishedAt===null?null:new Date(value.finishedAt).toISOString(),logs:value.logs,
    error:value.error&&{code:value.error.code,message:value.error.message,source:value.error.source,
      remote_exit_confirmed:value.error.remoteExitConfirmed,remote_exit_code:value.error.remoteExitCode},outputs:value.outputs};
  return <details className="behavior-tags" data-testid="sdk-execution-result">
    <summary>{t("SDK 返回值：Execution","SDK result: Execution")}</summary>
    <p className="sb-help">{t("id 是原命令 ID，operation_id 用于平台追踪。后台结果只表示启动确认。","id is the original command ID; operation_id associates the platform trace. A background result acknowledges startup.")}</p>
    <pre className="sb-code" data-testid="sdk-execution-json">{JSON.stringify(wire,null,2)}</pre>
  </details>;
}
