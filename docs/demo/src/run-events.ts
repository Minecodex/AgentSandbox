import type { Run, TraceStatus, EventKind, Evidence } from "./model.ts";
import { eventSource, sourceProgress } from "./operation-protocol.ts";
export function waterline(run: Run) {
  let cursor = 0;
  for (const event of run.received) {
    if (event.seq !== cursor + 1) break;
    cursor = event.seq;
  }
  return cursor;
}
export function traceStatus(run: Run): TraceStatus {
  if (run.conflict || run.material?.status === "invalid") return "conflict";
  if (run.material?.status === "unavailable") return "partial";
  const cursor = waterline(run);
  if (
    run.finalSeq !== null &&
    cursor === run.finalSeq &&
    (!run.material || run.material.status === "verified") &&
    sourceProgress(run).every((s) => s.final !== null && s.watermark === s.final)
  )
    return run.audit?.gaps.length ||
      run.received.some((e) => e.previewOriginalBytes !== undefined) ||
      run.supervision?.reason === "ssh_retries_exhausted"
      ? "partial"
      : "complete";
  if (
    run.received.some((e) => e.seq > cursor + 1) ||
    (run.published && sourceProgress(run).some((s) => s.final !== null && s.missing.length))
  )
    return "gap";
  return "pending";
}
export function gaps(run: Run) {
  const seen = new Set(run.received.map((e) => e.seq));
  const last = run.finalSeq ?? run.received.at(-1)?.seq ?? 0;
  return Array.from({ length: last }, (_, i) => i + 1).filter((n) => !seen.has(n));
}
export function event(
  run: Run,
  seq: number,
  kind: EventKind,
  time: number,
  value: string,
  journal: Evidence[] = run.outbox,
): Evidence {
  const source = eventSource(kind);
  return {
    id: run.attempt + "." + seq,
    ...(run.sourceTails
      ? { source, sourceSeq: 1 + journal.filter((e) => e.source === source).length }
      : {}),
    project: run.request.project,
    trace: run.trace,
    span: run.span,
    operation: run.id,
    attempt: run.attempt,
    seq,
    kind,
    time,
    value,
  };
}
// Only events from this attempt's journal can enter its projection in the simulator.
export function ingest(run: Run, batch: Evidence[], at: number): Run {
  const seen = new Map(run.received.map((e) => [e.seq, e]));
  const journal = new Map(run.outbox.map((e) => [e.id, e]));
  let conflict = run.conflict;
  for (const incoming of batch) {
    const original = journal.get(incoming.id);
    if (
      !original ||
      incoming.project !== run.request.project ||
      incoming.operation !== run.id ||
      incoming.attempt !== run.attempt
    )
      continue;
    if (
      original.seq !== incoming.seq ||
      original.source !== incoming.source ||
      original.sourceSeq !== incoming.sourceSeq ||
      original.trace !== incoming.trace ||
      original.span !== incoming.span ||
      original.kind !== incoming.kind ||
      original.value !== incoming.value ||
      original.previewOriginalBytes !== incoming.previewOriginalBytes ||
      original.time !== incoming.time ||
      original.digest !== incoming.digest ||
      original.decision !== incoming.decision
    ) {
      conflict = true;
      continue;
    }
    seen.set(original.seq, original);
  }
  if (seen.size === run.received.length && conflict === run.conflict) return run;
  return {
    ...run,
    conflict,
    lastArrival: at,
    received: [...seen.values()].sort((a, b) => a.seq - b.seq),
  };
}
export async function digestMaterial(bytes: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bytes));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
}
