import type { Request, Store } from "./model.ts";

export type NetworkPolicy =
  | { mode: "inherit" }
  | { mode: "deny" }
  | { mode: "allowlist"; hosts: string[] };

type NetworkRecord = {
  network?: NetworkPolicy;
  hosts: string[];
  origin?: "attached" | "created";
};

export function validNetworkHosts(hosts: unknown): hosts is string[] {
  return (
    Array.isArray(hosts) && hosts.every(
      (host) => typeof host === "string" && host.length <= 253 &&
        /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(host),
    )
  );
}

export function validNetworkPolicy(policy: unknown): policy is NetworkPolicy | undefined {
  if (policy === undefined) return true;
  if (!policy || typeof policy !== "object" || !("mode" in policy)) return false;
  if (policy.mode === "inherit" || policy.mode === "deny") return !("hosts" in policy);
  return policy.mode === "allowlist" && "hosts" in policy &&
    validNetworkHosts(policy.hosts) && policy.hosts.length > 0;
}

export function legacyNetworkPolicy(hosts: string[]): NetworkPolicy {
  return hosts.length ? { mode: "allowlist", hosts: [...hosts] } : { mode: "deny" };
}

export function recordNetworkPolicy(record?: NetworkRecord): NetworkPolicy {
  if (record?.network) return record.network;
  if (!record || (record.origin === "attached" && !record.hosts.length)) return { mode: "inherit" };
  return legacyNetworkPolicy(record.hosts);
}

export function runNetworkPolicy(run: { network?: NetworkPolicy; networkPolicy?: string[] }) {
  return run.network ?? (run.networkPolicy && legacyNetworkPolicy(run.networkPolicy));
}

// Restrictions are cumulative. An inherited policy leaves every explicit restriction in force.
export function resolveNetworkPolicy(...policies: Array<NetworkPolicy | undefined>): NetworkPolicy {
  let hosts: string[] | undefined;
  for (const policy of policies) {
    if (policy?.mode === "deny") return { mode: "deny" };
    if (policy?.mode !== "allowlist") continue;
    const allowed = new Set(policy.hosts.map((host) => host.toLowerCase()));
    hosts = hosts ? hosts.filter((host) => allowed.has(host)) : [...allowed].sort();
    if (!hosts.length) return { mode: "deny" };
  }
  return hosts ? { mode: "allowlist", hosts } : { mode: "inherit" };
}

export function networkAtAdmission(store: Store, request: Request): NetworkPolicy {
  const project = store.projects.find((p) => p.id === request.project);
  const instance = request.instance
    ? store.instances.find((i) => i.id === request.instance && i.project === request.project)
    : undefined;
  return resolveNetworkPolicy(project?.defaults.network, recordNetworkPolicy(instance), request.network);
}

export function withNetworkFloor(request: Request, accepted?: NetworkPolicy): Request {
  return accepted && accepted.mode !== "inherit"
    ? { ...request, network: resolveNetworkPolicy(accepted, request.network) }
    : request;
}

export function networkSignature(policy?: NetworkPolicy) {
  return JSON.stringify(resolveNetworkPolicy(policy));
}

export function networkAllows(policy: NetworkPolicy | undefined, host: string): boolean {
  if (!policy || policy.mode === "inherit") return true;
  const destination = host.toLowerCase();
  return policy.mode === "allowlist" && policy.hosts.some((entry) => entry.toLowerCase() === destination);
}

export function networkPolicyLabel(
  policy: NetworkPolicy | undefined,
  t: (zh: string, en: string) => string,
) {
  if (policy?.mode === "deny") return t("拒绝出站", "Deny egress");
  if (policy?.mode === "allowlist")
    return t("仅允许所列域名", "Allow listed domains") + " · " + policy.hosts.join(", ");
  return t("继承目标环境", "Inherit target environment");
}
