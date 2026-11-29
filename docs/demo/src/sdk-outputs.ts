import type { Store } from "./model.ts";
import { outputSummary, readProjectOutput, type OperationOutput, type OutputSummary } from "./operation-outputs.ts";
import { sessionExpired } from "./session-retention.ts";
import { observeUntil, type ObserveOptions } from "./sdk-observer.ts";

export interface SdkOutputFile {
  path: string;
  required: boolean;
  status: OperationOutput["state"];
  size: number | null;
  sha256: string | null;
  reason: string | null;
}
export interface SdkOutputs {
  state: OutputSummary;
  settled: boolean;
  files: SdkOutputFile[];
}
/** The handle uses the original project/operation/attempt; environment cleanup does not invalidate it. */
export function sdkOutputsSnapshot(s: Store, project: string, operation: string, attempt?: string): SdkOutputs | null {
  const r = s.runs.find(r => r.id === operation && r.request.project === project && (!attempt || r.attempt === attempt));
  if (!r || sessionExpired(s, project, r.request.session)) return null;
  const rows = r.deliveries ?? [];
  return {state:outputSummary(rows),settled:rows.every(o => o.state !== "pending" && o.state !== "staged"),
    files:rows.map(o => ({path:o.path,required:o.required,status:o.state,size:o.size,sha256:o.sha256,reason:o.reason ?? null}))};
}
export type SdkOutputDownload = SdkOutputFile & {downloadStatus:"downloaded"|"unavailable"|"failed"; bytes?:Uint8Array<ArrayBuffer>};
export function executionOutputs(read: () => Store, project: string, operation: string, credential: string) {
  const attempt = read().runs.find(r => r.id === operation && r.request.project === project)?.attempt;
  function list(): SdkOutputs {
    const s = read();
    if (!credential || !s.projects.find(p => p.id === project)?.keys.some(k => k.active && k.id === credential))
      throw new Error("Invalid project credential / 项目凭证无效");
    const snapshot = attempt && sdkOutputsSnapshot(s, project, operation, attempt);
    if (!snapshot) throw new Error("Outputs expired or not found / 产物已过期或不存在");
    return snapshot;
  }
  return {
    list,
    wait: (opts?: ObserveOptions) => observeUntil(list, value => value.settled, opts),
    async download(path: string): Promise<SdkOutputDownload> {
      const item = list().files.find(f => f.path === path);
      if (!item) throw new Error("Undeclared output path / 未声明的产物路径");
      if (item.status !== "ready") return {...item,downloadStatus:"unavailable"};
      const s = read(), r = s.runs.find(r => r.id === operation && r.request.project === project && r.attempt === attempt)!;
      const file = r.deliveries!.find(o => o.path === path)!;
      const result = await readProjectOutput(s, project, operation, file.id, credential);
      // A checksum/storage failure belongs to this file; ready siblings remain downloadable.
      if ("error" in result) return {...item,downloadStatus:"failed",reason:result.error};
      return {...item,downloadStatus:"downloaded",bytes:result.bytes};
    },
  };
}
