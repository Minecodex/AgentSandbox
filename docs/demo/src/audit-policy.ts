import type { Request, Resource, Task } from "./model.ts";

export const evidenceKinds = ["workspace_diff", "egress_destination"] as const;
export type EvidenceRequirement = (typeof evidenceKinds)[number];
export interface RunAudit {
  required: EvidenceRequirement[];
  gaps: {
    source: "workspace" | "egress";
    reason: "unavailable" | "notInstrumented" | "captureLimit";
  }[];
}

export function validRequirements(values: unknown): values is EvidenceRequirement[] | undefined {
  return (
    values === undefined || (Array.isArray(values) && values.every((v) => evidenceKinds.includes(v)))
  );
}

export function callRequirements(
  q: Pick<Request, "needsDiff" | "requiredEvidence">,
): EvidenceRequirement[] {
  return evidenceKinds.filter(
    (k) => q.requiredEvidence?.includes(k) || (k === "workspace_diff" && q.needsDiff),
  );
}

export function effectiveRequirements(project: readonly EvidenceRequirement[] | undefined, q: Request) {
  const call = callRequirements(q);
  return evidenceKinds.filter((k) => project?.includes(k) || call.includes(k));
}

/** Admission-only view. The original payload remains the identity of the caller's request. */
export function withEvidenceFloor(
  q: Request,
  accepted: readonly EvidenceRequirement[] | undefined,
): Request {
  return accepted?.length ? { ...q, requiredEvidence: effectiveRequirements(accepted, q) } : q;
}

export function captureForOperation(r: Resource, q: Request): Resource["capture"] {
  if (q.scenario === "captureUnavailable") return { workspaceDiff: false, egress: false };
  return {
    workspaceDiff: r.capture.workspaceDiff && !(q.task === "write" && q.preparedWrite?.digest === null),
    egress: r.capture.egress,
  };
}

export function missingRequirement(
  required: readonly EvidenceRequirement[],
  capture: Resource["capture"],
) {
  if (required.includes("workspace_diff") && !capture.workspaceDiff) return "coverage" as const;
  if (required.includes("egress_destination") && !capture.egress) return "egressCoverage" as const;
  return null;
}

export function auditForOperation(
  required: EvidenceRequirement[],
  r: Resource,
  q: Request,
  capture = captureForOperation(r, q),
): RunAudit {
  const task: Task = q.task ?? "fixture";
  const gaps: RunAudit["gaps"] = [];
  if (["fixture", "append", "write", "package"].includes(task) && !capture.workspaceDiff)
    gaps.push({
      source: "workspace",
      reason: r.capture.workspaceDiff ? "unavailable" : "notInstrumented",
    });
  if ((task === "fixture" || task === "probe") && !capture.egress)
    gaps.push({ source: "egress", reason: r.capture.egress ? "unavailable" : "notInstrumented" });
  return { required, gaps };
}
