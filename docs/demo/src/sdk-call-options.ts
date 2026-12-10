import type { Request } from "./model.ts";
import { duration, labelsLiteral, metadataLiteral, networkLiteral, optionLiteral, quote, requestedProof } from "./sdk-literals.ts";

export interface ExampleCallContext {
  key?: string;
  trace?: string;
  clientWaitMs?: number;
  workingDirectory?: string;
}
export function commandOptionEntries(q: Request, context: ExampleCallContext) {
  const l=q.language,str=(v:string)=>quote(v,l),entries:Array<[string,string]>=[];
  if(q.background||q.task==="serve")entries.push(["background",l==="Python"?"True":"true"]);
  if(q.runTimeoutMs!==undefined&&q.task!=="write")entries.push(["timeout",duration(q.runTimeoutMs,l)]);
  if(q.waitTimeoutMs!==undefined)entries.push(["queue_timeout",duration(q.waitTimeoutMs,l)]);
  if(context.clientWaitMs!==undefined)entries.push(["client_wait_timeout",duration(context.clientWaitMs,l)]);
  const cwd=context.workingDirectory??(q.task==="shell"?q.shellCwd:undefined);
  if(cwd!==undefined)entries.push(["working_directory",str(cwd)]);
  if(q.labels?.length)entries.push(["labels",labelsLiteral(q.labels,l)]);
  const proof=requestedProof(q);
  if(proof.length)entries.push(["required_evidence",(l==="Go"?"[]string{":l==="Rust"?"&[":"[")+proof.map(str).join(", ")+(l==="Go"?"}":"]")]);
  if(q.outputs?.length){
    const values=q.outputs.map(o=>{
      if(l==="Go")return `{Path: ${str(o.path)}, Required: ${o.required}}`;
      if(l==="Rust")return `OutputSpec::new(${str(o.path)}, ${o.required})`;
      return `{${l==="Python"?'"path"':"path"}: ${str(o.path)}, ${l==="Python"?'"required"':"required"}: ${l==="Python"?(o.required?"True":"False"):o.required}}`;
    }).join(", ");
    entries.push(["outputs",l==="Go"?`[]sandbox.OutputSpec{${values}}`:l==="Rust"?`vec![${values}]`:`[${values}]`]);
  }
  if(q.network)entries.push(["network",networkLiteral(q.network,l)]);
  if(context.key)entries.push(["idempotency_key",context.key]);
  if(context.trace)entries.push(["traceparent",context.trace]);
  return entries;
}
export function commandOptions(q: Request, context: ExampleCallContext) {
  const entries=commandOptionEntries(q,context),l=q.language;
  if(!entries.length)return "";
  if(l==="Node.js"){
    const names:Record<string,string>={timeout:"timeoutMs",queue_timeout:"queueTimeoutMs",client_wait_timeout:"clientWaitTimeoutMs"};
    return optionLiteral("RunCommandOpts",entries.map(([k,v])=>[names[k]??k,v]),l);
  }
  return optionLiteral(q.task==="write"?"FileWriteOpts":"RunCommandOpts",entries,l);
}
export function metadataPatchCode(q: Request, patch: Record<string,string|null>) {
  const body=metadataLiteral(patch,q.language,true);
  if(q.language==="Python")return `await box.patch_metadata(${body})`;
  if(q.language==="Node.js")return `await box.patchMetadata(${body});`;
  if(q.language==="Go")return `if _, err := box.PatchMetadata(ctx, ${body}); err != nil { return err }`;
  return `workspace.patch_metadata(${body}).await?;`;
}
