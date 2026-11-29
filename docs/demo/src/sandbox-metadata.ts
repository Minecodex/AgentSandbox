import type { Change } from "./control.ts";
import { projectCanUse } from "./infrastructure.ts";
import type { Store } from "./model.ts";
import type { MetadataPatch, SandboxMetadata } from "./workspace-features-types.ts";

function validMap(value: unknown, patch: boolean): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.entries(value).every(([key, entry]) =>
    !key.startsWith("agentsandbox.io/") && !key.startsWith("opensandbox.io/") &&
    (typeof entry === "string" || (patch && entry === null)),
  );
}
export function validMetadata(value: unknown): value is SandboxMetadata {
  return validMap(value, false);
}
export function metadataSignature(value: SandboxMetadata = {}): string {
  return JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
}
type Parsed<T> = { value: T; error?: undefined } | { error: "invalidMetadata"; value?: undefined };
export function parseMetadata(text: string, patch?: false): Parsed<SandboxMetadata>;
export function parseMetadata(text: string, patch: true): Parsed<MetadataPatch>;
export function parseMetadata(text: string, patch = false): Parsed<MetadataPatch> {
  try {
    const value = JSON.parse(text.trim() || "{}");
    return validMap(value, patch) ? { value } : { error: "invalidMetadata" };
  } catch {
    return { error: "invalidMetadata" };
  }
}

export function metadataMatches(map: SandboxMetadata = {}, key = "", value = "") {
  if (key) return Object.hasOwn(map, key) && (!value || map[key] === value);
  return !value || Object.values(map).includes(value);
}

export function setSandboxMetadata(s: Store, project: string, sandboxId: string, patch: MetadataPatch): Change {
  const box = s.instances.find((i) => i.id === sandboxId && i.project === project);
  if (!box) return { store: s, error: "scope" };
  if (!s.projects.find(p => p.id === project)?.enabled || !projectCanUse(s, project, box.managerId))
    return { store: s, error: "scope" };
  if (box.phase === "terminated" || box.phase === "draining" || box.expires <= s.clock)
    return { store: s, error: "expired" };
  if (!validMap(patch, true)) return { store: s, error: "invalidMetadata" };
  const entries = new Map(Object.entries(box.metadata ?? {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) entries.delete(key);
    else entries.set(key, value);
  }
  const metadata = Object.fromEntries(entries);
  if (metadataSignature(metadata) === metadataSignature(box.metadata)) return { store: s, id: box.id };
  const history = [...box.history, { at: s.clock, action: "metadata" as const }];
  return { id: box.id, store: { ...s, instances: s.instances.map((i) => i === box ? { ...i, metadata, history } : i) } };
}
