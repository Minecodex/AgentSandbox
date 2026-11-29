import type { Request } from "./model.ts";
import { codeLines, metadataLiteral, named, optionLiteral, quote } from "./sdk-literals.ts";

export function sourceLiteral(q: Request) {
  const s=q.workspaceSource,l=q.language;
  if(!s)return undefined;
  const str=(v:string)=>quote(v,l);
  if(l==="Rust")return s.kind==="worktree"?`WorkspaceSource::worktree(${str(s.directory)}, &[${s.includeUntracked.map(str).join(", ")}])`:s.kind==="git"?`WorkspaceSource::git(${str(s.repository)}, ${str(s.commit)})`:`WorkspaceSource::in_place(${str(s.directory)})`;
  const fields: Array<[string,string]>=[["kind",str(s.kind)]];
  if(s.kind==="git")fields.push(["repository",str(s.repository)],["commit",str(s.commit)]);
  else fields.push(["directory",str(s.directory)]);
  if(s.kind==="worktree")fields.push(["include_untracked",(l==="Go"?"[]string{":"[")+s.includeUntracked.map(str).join(", ")+(l==="Go"?"}":"]")]);
  if(l==="Go")return "sandbox.WorkspaceSource{"+fields.map(([k,v])=>`${named(k,l)}: ${v}`).join(", ")+"}";
  return "{ "+fields.map(([k,v])=>`${l==="Python"?str(k):named(k,l)}: ${v}`).join(", ")+" }";
}
export function environmentFields(q: Request, inherited: boolean, template: boolean) {
  const l=q.language,str=(v:string)=>quote(v,l),fields:Array<[string,string]>=[];
  if(q.metadata)fields.push(["metadata",metadataLiteral(q.metadata,l)]);
  const source=sourceLiteral(q);if(source)fields.push(["workspace_source",source]);
  if(!inherited){
    fields.push(["manager_id",str(q.managerId??"")],["runtime",str(q.backend)]);
    if(q.target)fields.push(["node_id",str(q.target)]);
    if(!["local","ssh"].includes(q.backend)&&!template)fields.push(["image",str(q.image??"")],["cpu",String(q.size.cpu)],["memory_gib",String(q.size.memory)],["disk_gib",String(q.size.disk)]);
    fields.push(["ttl_minutes",String(q.ttl??30)]);
  }
  if(template){fields.push(["template_id",str(q.image??"")]);if(inherited)fields.push(["ttl_minutes",String(q.ttl??30)]);}
  if(q.backend==="ssh"&&q.connection)fields.push(["host",str(q.connection.host)],["credential_ref",str(q.connection.credentialRef)],["trust_ref",str(q.connection.trustRef)]);
  return fields;
}
function method(q: Request, template: boolean) {
  return q.backend==="local"?"attach_local":q.backend==="ssh"?"attach_ssh":template?"create_from_template":["windows","firecracker"].includes(q.backend)?"create_vm":"create_container";
}
export function environmentSpec(q: Request, inherited: boolean, template: boolean) {
  const fields=environmentFields(q,inherited,template);
  if(!fields.length&&inherited)return "";
  if(inherited)fields.unshift(["use_project_defaults",q.language==="Python"?"True":"true"]);
  return optionLiteral("SandboxSpec",fields,q.language);
}
export function openWorkspace(q: Request, inherited: boolean, template: boolean, openKey?: string) {
  const l=q.language,str=(v:string)=>quote(v,l);
  if(q.instance){
    if(l==="Python")return `box = await session.connect(${str(q.instance)})`;
    if(l==="Node.js")return `const box = await session.connect(${str(q.instance)});`;
    if(l==="Go")return codeLines(`box, err := session.Connect(ctx, ${str(q.instance)})`,"if err != nil { return err }");
    return `let workspace = session.connect(${str(q.instance)}).await?;`;
  }
  const m=method(q,template),fields=environmentFields(q,inherited,template);
  if(openKey)fields.push(["idempotency_key",openKey]);
  if(inherited&&fields.length)fields.unshift(["use_project_defaults",l==="Python"?"True":"true"]);
  if(l==="Python")return `box = await session.${m}(${fields.map(([k,v])=>`${k}=${v}`).join(", ")})`;
  if(l==="Node.js")return `const box = await session.${named(m,l)}(${fields.length?optionLiteral("Options",fields,l):""});`;
  if(l==="Go")return codeLines(`box, err := session.${named(m,l)}(ctx${fields.length?", "+optionLiteral("Options",fields,l):""})`,"if err != nil { return err }");
  return `let workspace = session.${m}(${fields.length?optionLiteral("Options",fields,l):"Default::default()"}).await?;`;
}
