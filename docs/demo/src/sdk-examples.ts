import type { Request } from "./model.ts";
import { commandFor } from "./model.ts";
import { parseServerURL, defaultServerURL } from "./sdk-connection.ts";
import { serviceCommandArgs, serviceProbeArgs } from "./service-types.ts";
import { quote } from "./sdk-literals.ts";
import { checkpointSteps } from "./sdk-diagnostics-example.ts";
import { environmentSpec, openWorkspace } from "./sdk-environment.ts";
import { renderExecutionSample } from "./sdk-call-renderer.ts";

export interface ExampleOptions {
  baseURL?: string;
  idempotencyKey?: string;
  templateMode?: boolean;
  lifetime?: "workspace" | "job";
  advanced?: boolean;
  durable?: boolean;
  workspaceKey?: string;
  clientWaitMs?: number;
  metadataPatch?: Record<string,string|null>;
  commentMetadataPatch?: boolean;
  lifecycleExample?: boolean;
  asyncExample?: boolean;
  serviceTarget?: Pick<NonNullable<Request["service"]>,"port"|"readyPath">;
}

export function snippet(q:Request,useProjectDefaults=false,options:ExampleOptions={}) {
  const endpoint=parseServerURL(options.baseURL??defaultServerURL);
  if(!endpoint)return "";
  const workspace=Boolean(q.instance)||options.lifetime!=="job";
  const prefix=q.language==="Python"?"# ":"// ";
  if(!workspace&&(q.background||q.task==="serve"||q.task==="shell"||q.task==="write"))
    return prefix+"This call requires a reusable workspace; no command is submitted.";
  const str=(value:string)=>quote(value,q.language);
  const template=Boolean(options.templateMode&&q.backend==="firecracker"&&!q.instance);
  const saved=checkpointSteps(q,{...options,lifetime:workspace?"workspace":"job"});
  const key=saved?.step??(options.advanced!==false&&options.idempotencyKey?str(options.idempotencyKey):undefined);
  const openKey=saved?.open??(options.advanced&&options.workspaceKey?str(options.workspaceKey):undefined);
  const port=q.servicePort??options.serviceTarget?.port??q.service?.port??8000;
  const path=q.servicePath??options.serviceTarget?.readyPath??q.service?.readyPath??"/";
  const health=serviceProbeArgs(q.backend,port,path).map(str).join(", ");
  const argv=(q.task==="serve"?serviceCommandArgs(q):q.task==="probeService"?serviceProbeArgs(q.backend,port,path):commandFor(q.backend,q.task).split(" ")).map(str).join(", ");
  return renderExecutionSample(q,{
    workspace,endpoint,argv,
    open:workspace?openWorkspace(q,useProjectDefaults,template,openKey):"",
    environment:workspace?"":environmentSpec(q,useProjectDefaults,template),
    key,trace:q.traceparent?str(q.traceparent):undefined,
    clientWaitMs:options.clientWaitMs,
    before:saved?.before,after:saved?.afterOpen,recovery:saved?.restart,
    ...(q.task==="serve"?{health:{argv:health,windowMs:q.service?.readyTimeoutMs??30000}}:{}),
    ...(workspace?{metadataPatch:options.metadataPatch,commentMetadataPatch:options.commentMetadataPatch,lifecycleExample:options.lifecycleExample,asyncExample:options.asyncExample}:{}),
  });
}

export function openSandboxCreateFields(q: Request) {
  const timeout = (q.ttl ?? 30) * 60;
  if (q.backend === "firecracker") return { templateId: q.image, timeout };
  if (q.backend === "windows")
    return {
      platform: { os: "windows" },
      image: { uri: q.image },
      timeout,
      resourceLimits: {
        cpu: String(q.size.cpu),
        memory: q.size.memory + "Gi",
        disk: q.size.disk + "Gi",
      },
    };
  return undefined;
}
