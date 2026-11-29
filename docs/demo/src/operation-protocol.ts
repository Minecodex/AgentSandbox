import type { EventKind, Evidence, Run } from "./model.ts";

export type EvidenceSource = "manager" | "executor" | "workspace" | "egress";
export type SourceTails = Partial<Record<EvidenceSource, number | null>>;
export type OperationReceipt = {
  dispatchIssue?: "coverage" | "egressCoverage" | "resourceRecheck" | "outputUnsupported";
  placement: "unconfirmed" | "guestPending" | "ready";
  objectCreatedAt?: number | null;
  readyAt: number | null;
  commandId: string | null;
  recoveredAt: number | null;
  release: "held" | "pending" | "released" | "detached" | "retained";
  releaseRequestedAt: number | null;
  releasedAt: number | null;
  releaseDueAt: number | null;
  exportState: "online" | "offline";
  cancel: "none" | "requested" | "confirmed";
};
export function validSubmissionKey(key: string) {
  return typeof key === "string" && /^[!-~]{1,128}$/.test(key);
}
export function parseTraceparent(header?: string) {
  if (typeof header !== "string" || header.length !== 55) return null;
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header);
  if (!m || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { trace: m[1], parentSpan: m[2], flags: m[3] };
}
function randomId(bytes: number) {
  let id: string;
  do {
    id = Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  } while (/^0+$/.test(id));
  return id;
}
export function operationContext(parent?: string) {
  const incoming = parseTraceparent(parent);
  let span = randomId(8);
  while (span === incoming?.parentSpan) span = randomId(8);
  return {
    trace: incoming?.trace ?? randomId(16),
    span,
    parentSpan: incoming?.parentSpan,
    traceFlags: incoming?.flags ?? "01",
  };
}
export function eventSource(kind: EventKind): EvidenceSource {
  if (kind === "placement") return "manager";
  if (kind === "file") return "workspace";
  if (kind === "network") return "egress";
  return "executor";
}
export function expectedSources(run: Run): SourceTails {
  const capture = run.resource.capture,
    task = run.request.task ?? "fixture";
  const tails: SourceTails = { manager: null, executor: null };
  if (
    capture.workspaceDiff &&
    (run.audit?.required.includes("workspace_diff") ||
      ["fixture", "write", "append", "package"].includes(task))
  )
    tails.workspace = null;
  if (
    capture.egress &&
    (run.audit?.required.includes("egress_destination") || task === "fixture" || task === "probe")
  )
    tails.egress = null;
  return tails;
}
export function sealedSources(run: Run, events: Evidence[]): SourceTails | undefined {
  if (!run.sourceTails) return undefined;
  const tails = { ...run.sourceTails };
  for (const key of Object.keys(tails) as EvidenceSource[])
    tails[key] = events.filter((e) => e.source === key).length;
  return tails;
}
export function sourceProgress(run: Run) {
  const tails = run.sourceTails ?? {};
  return (Object.keys(tails) as EvidenceSource[]).map((source) => {
    const seq = new Set(
      run.received
        .filter((e) => e.source === source && e.sourceSeq !== undefined)
        .map((e) => e.sourceSeq!),
    );
    let watermark = 0;
    while (seq.has(watermark + 1)) watermark++;
    const final = tails[source] ?? null,
      last = final ?? Math.max(0, ...seq);
    const missing: number[] = [];
    for (let i = watermark + 1; i <= last; i++) if (!seq.has(i)) missing.push(i);
    return { source, final, received: seq.size, watermark, missing };
  });
}
