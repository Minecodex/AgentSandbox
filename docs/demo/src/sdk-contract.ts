import { boundProviderObject, holdsLease, type Request, type Store } from "./model.ts";
import { commandForAttempt } from "./provider-ledger.ts";
import { isBackground } from "./request-types.ts";
import { minRunTimeoutMs, maxRunTimeoutMs } from "./execution-supervision.ts";
import { sessionExpired } from "./session-retention.ts";
import { sdkOutputsSnapshot, type SdkOutputs } from "./sdk-outputs.ts";

/** Timing-only adapter; command labels, evidence and payload remain on Request. */
export interface SdkTimingOptions {
  background?: boolean;
  timeoutMs?: number;
  queueTimeoutMs?: number;
  clientWaitTimeoutMs?: number;
}
export function mapRunCommandOptions(request:Request,options:SdkTimingOptions) {
  function valid(value:number|undefined,min:number,max:number){
    if(value!==undefined&&(!Number.isSafeInteger(value)||value<min||value>max))
      throw new Error("Invalid SDK duration / SDK 时长无效");
  }
  valid(options.timeoutMs,minRunTimeoutMs,maxRunTimeoutMs);
  valid(options.queueTimeoutMs,0,120000);
  valid(options.clientWaitTimeoutMs,0,2147483647);
  if(options.background!==undefined&&typeof options.background!=="boolean")
    throw new Error("Invalid background mode / 后台模式无效");
  return {
    request:{
      ...request,
      ...(options.background===undefined?{}:{background:options.background}),
      ...(options.timeoutMs===undefined?{}:{runTimeoutMs:options.timeoutMs}),
      ...(options.queueTimeoutMs===undefined?{}:{waitTimeoutMs:options.queueTimeoutMs}),
    },
    ...(options.clientWaitTimeoutMs===undefined?{}:{clientWaitTimeoutMs:options.clientWaitTimeoutMs}),
  };
}
export interface SdkExecution {
  id:string|null;
  operationId:string;
  sandboxId:string;
  background:boolean;
  exitCode:number|null;
  startedAt:number|null;
  finishedAt:number|null;
  logs:{stdout:Array<{text:string}>;stderr:Array<{text:string}>};
  error:{code:string;message:string;source:"executor"|"ssh_receipt"|"policy";remoteExitConfirmed:boolean;remoteExitCode:number|null}|null;
  outputs:SdkOutputs;
}
export type SdkExecutionRead =
  | {state:"ready";value:SdkExecution}
  | {state:"pending"|"unavailable"|"missing";value?:never};

export function getSdkExecution(store:Store,project:string,operationId:string):SdkExecutionRead {
  const run=store.runs.find(r=>r.id===operationId&&r.request.project===project);
  if(!run||sessionExpired(store,project,run.request.session))return {state:"missing"};
  if(run.request.task==="write")return {state:"unavailable"};
  const bg=isBackground(run.request),object=boundProviderObject(store,run),cmd=commandForAttempt(object,run);
  const native=!!cmd&&cmd.id===run.receipt?.commandId&&!!run.nativeBinding;
  if(bg&&(!native||!cmd?.tree))return {state:run.phase==="provisioning"?"pending":"unavailable"};
  if(!bg&&run.phase==="unknown")return {state:"unavailable"};
  if(!bg&&(holdsLease(run)||run.confirmedAt===null))return {state:"pending"};
  if(!bg&&run.manual)return {state:"unavailable"};
  const output=bg?[]:run.outbox.filter(e=>e.kind==="output").map(e=>({text:e.value}));
  return {state:"ready",value:{
    id:native?cmd!.id:null,
    operationId:run.id,sandboxId:run.sandbox,background:bg,
    exitCode:bg?null:run.exitCode,
    startedAt:native?cmd!.startedAt:run.supervision?.commandStartedAt??null,
    finishedAt:bg?null:run.ended,
    logs:{stdout:output,stderr:[]},
    outputs:sdkOutputsSnapshot(store,project,run.id,run.attempt)!,
    error:!bg&&run.phase==="failed"?{
      code:run.supervision?.reason??"CommandExecError",
      message:run.supervision?.terminalSource==="policy"?
        "Platform exit 1 after five SSH recovery attempts; remote process outcome is unknown / SSH 恢复五次仍超时，平台以退出 1 结案，远端进程结果未知":
        "The original command exited nonzero; inspect its exit receipt / 原命令非零退出，请查看退出回执",
      source:run.supervision?.terminalSource??"executor",
      remoteExitConfirmed:run.supervision?.remoteExitConfirmed??false,
      remoteExitCode:run.supervision?.remoteExitCode??null,
    }:null,
  }};
}
