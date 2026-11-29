export interface Label {
  key: string;
  value: string;
}
export interface SessionRecord {
  project: string;
  id: string;
  labels: Label[];
  lastActivityAt?: number;
  retentionExpiresAt?: number;
}
export function cleanLabels(input: readonly Label[]): Label[] | null {
  if (!Array.isArray(input)) return null;
  const result: Label[] = [],
    seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item.key !== "string" || typeof item.value !== "string") return null;
    const key = item.key.trim(),
      value = item.value.trim();
    if (!key || seen.has(key)) return null;
    seen.add(key);
    result.push({ key, value });
  }
  return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
export function sameLabels(a: Label[] | undefined, b: Label[] | undefined) {
  if (a === undefined || b === undefined) return a === b;
  return JSON.stringify(cleanLabels(a)) === JSON.stringify(cleanLabels(b));
}
export function sessionLabels(s: { sessions: SessionRecord[] }, project: string, id: string): Label[] {
  return s.sessions.find((v) => v.project === project && v.id === id)?.labels ?? [];
}
export function sessionTitle(id: string, labels: readonly Label[]) {
  return labels.find((l) => l.key === "title")?.value.trim() || id;
}
export function matchLabels(values: readonly Label[], criteria: readonly Label[]) {
  return criteria.every((f) => values.some((l) => l.key === f.key && l.value === f.value));
}
export function readLabelFilter(raw: string | undefined): Label[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (l): l is Label => !!l && typeof l.key === "string" && typeof l.value === "string",
    );
  } catch {
    return [];
  }
}
