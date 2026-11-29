import type { Evidence, Run } from "./model.ts";

const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { ignoreBOM: true });
/** Limit optional stored previews before outbox delivery. Complete business files use a separate store. */
export function limitCapturedEvidence(run: Run): Run {
  const limits = run.captureLimits;
  if (!limits) return run;
  const required = run.audit?.required.includes("workspace_diff") || run.request.needsDiff;
  const omitDiff =
    !required && run.material && encoder.encode(run.material.bytes).length > limits.optionalDiffBytes;
  let limited = false;
  let remaining = limits.stdoutBytes;
  const outbox = run.outbox.map((event): Evidence => {
    if (event.kind === "file" && omitDiff) {
      const { digest, ...metadata } = event;
      return metadata;
    }
    if (event.kind !== "output") return event;
    const size = encoder.encode(event.value).length;
    if (size <= remaining) {
      remaining -= size;
      return event;
    }
    const preview = new Uint8Array(remaining);
    const { written } = encoder.encodeInto(event.value, preview);
    remaining = 0;
    limited = true;
    return {
      ...event,
      value: decoder.decode(preview.subarray(0, written)),
      previewOriginalBytes: size,
    };
  });
  if (!omitDiff && !limited) return run;
  const audit = run.audit ?? { required: [], gaps: [] };
  return {
    ...run,
    outbox,
    ...(omitDiff && {
      material: null,
      audit: {
        ...audit,
        gaps: [
          ...audit.gaps.filter((g) => g.source !== "workspace"),
          { source: "workspace" as const, reason: "captureLimit" as const },
        ],
      },
    }),
  };
}
