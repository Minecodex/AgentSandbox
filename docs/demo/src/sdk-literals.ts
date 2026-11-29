import type { Language, Request } from "./model.ts";
import type { Label } from "./labels.ts";
import type { NetworkPolicy } from "./network-policy.ts";

export const codeLines = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join("\n");
export function quote(value: string, language: Language) {
  if (language !== "Rust") return JSON.stringify(value).replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");
  return '"'+Array.from(value, c => {
    if(c==='"')return '\\"';
    if(c==='\\')return '\\\\';
    if(c==='\n')return '\\n';
    if(c==='\r')return '\\r';
    if(c==='\t')return '\\t';
    const n=c.codePointAt(0)!;
    return n<32||n===0x2028||n===0x2029 ? "\\u{"+n.toString(16)+"}" : c;
  }).join("")+'"';
}
export function labelsLiteral(labels: Label[], language: Language) {
  const items=labels.map(({key,value})=>{
    const k=quote(key,language),v=quote(value,language);
    return language==="Go"?`{Key: ${k}, Value: ${v}}`:language==="Rust"?`Label::new(${k}, ${v})`:`{"key": ${k}, "value": ${v}}`;
  }).join(", ");
  return language==="Go"?`[]sandbox.Label{${items}}`:(language==="Rust"?"vec!":"")+`[${items}]`;
}
export function metadataLiteral(map: Record<string,string|null>, language: Language, patch=false) {
  const fields=Object.entries(map).map(([key,value])=>{
    const k=quote(key,language),v=value===null?null:quote(value,language);
    if(language==="Go")return `${k}: ${v===null?"nil":patch?`sandbox.String(${v})`:v}`;
    if(language==="Rust")return `(${k}.to_string(), ${v===null?"None":patch?`Some(${v}.to_string())`:`${v}.to_string()`})`;
    return `${k}: ${v??(language==="Python"?"None":"null")}`;
  }).join(", ");
  return language==="Go"?`map[string]${patch?"*":""}string{${fields}}`:language==="Rust"?`HashMap::from([${fields}])`:`{${fields}}`;
}
export function networkLiteral(policy: NetworkPolicy, language: Language) {
  const mode=quote(policy.mode,language),hosts=policy.mode==="allowlist"?policy.hosts.map(h=>quote(h,language)).join(", "):undefined;
  if(language==="Go")return `sandbox.NetworkPolicy{Mode: ${mode}${hosts===undefined?"":`, Hosts: []string{${hosts}}`}}`;
  if(language==="Rust")return hosts===undefined?`NetworkPolicy::${policy.mode}()`:`NetworkPolicy::allowlist(&[${hosts}])`;
  return `{${language==="Python"?'"mode"':"mode"}: ${mode}${hosts===undefined?"":`, ${language==="Python"?'"hosts"':"hosts"}: [${hosts}]`}}`;
}
export function duration(ms: number, language: Language) {
  if(language==="Python")return `timedelta(milliseconds=${ms})`;
  if(language==="Go")return `sandbox.Duration(${ms} * time.Millisecond)`;
  if(language==="Rust")return `Duration::from_millis(${ms})`;
  return String(ms);
}
export function named(name: string, language: Language) {
  if(language==="Python"||language==="Rust")return name;
  const camel=name.replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase());
  if(language==="Node.js")return camel;
  const exact:Record<string,string>={create_vm:"CreateVM",attach_ssh:"AttachSSH",cpu:"CPU",memory_gib:"MemoryGiB",disk_gib:"DiskGiB",ttl_minutes:"TTLMinutes"};
  if(exact[name])return exact[name];
  return camel[0].toUpperCase()+camel.slice(1).replace(/Id(?=$|[A-Z])/g,"ID");
}
export function optionLiteral(type: string, entries: Array<[string,string]>, language: Language) {
  if(language==="Python")return `${type}(${entries.map(([k,v])=>`${k}=${v}`).join(", ")})`;
  if(language==="Node.js")return `{ ${entries.map(([k,v])=>`${named(k,language)}: ${v}`).join(", ")} }`;
  if(language==="Go")return `sandbox.${type}{${entries.map(([k,v])=>`${named(k,language)}: ${v}`).join(", ")}}`;
  return `${type}::default()`+entries.map(([k,v])=>`.${k}(${v})`).join("");
}
export function requestedProof(q: Request) {
  return [...new Set([...(q.requiredEvidence??[]),...(q.needsDiff?["workspace_diff"]:[])])];
}
