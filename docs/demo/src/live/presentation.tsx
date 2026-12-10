import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Cable, Box, CircuitBoard, Container, Laptop, Monitor, Network, Terminal } from "lucide-react";
import { Panel, useWords, type T } from "../ui";
import { Flag } from "../controls";
import { phase, type Manager, type Operation } from "./api";

export const drivers: Record<string, [string, LucideIcon]> = {
  local: ["Local Runner", Laptop],
  docker: ["Docker Engine", Container],
  kubernetes: ["Kubernetes", Network],
  ssh: ["SSH Connector", Terminal],
  firecracker: ["Firecracker", CircuitBoard],
  windows: ["Windows VM", Monitor],
};
export const runtimes: Record<string, string> = {
  local: "Local Shell",
  docker: "Docker",
  kubernetes: "Kubernetes",
  gvisor: "gVisor",
  kata: "Kata",
  ssh: "SSH",
  firecracker: "Firecracker",
  windows: "Windows VM",
};
export const driverIcon = (kind: string) => drivers[kind]?.[1] || Cable;
export const driverName = (kind: string) => drivers[kind]?.[0] || kind;
export const runtimeName = (kind: unknown) => (typeof kind === "string" ? runtimes[kind] || kind : "—");
export const textTime = (at: string | null | undefined) =>
  at ? new Date(at).toLocaleTimeString("en-GB", { hour12: false }) : "—";
export function managerState(m: Manager) {
  if (!m.enabled) return "disabled";
  if (!m.heartbeat) return "draft";
  if (!m.online) return "offline";
  return m.report.runtimes?.length ? "verified" : "failed";
}
export function managerLabel(state: string, t: T) {
  const choices: Record<string, [string, string]> = {
    disabled: ["已停用", "Disabled"],
    draft: ["待验证", "Pending"],
    offline: ["离线", "Offline"],
    verified: ["已验证", "Verified"],
    failed: ["验证失败", "Failed"],
  };
  return t(...choices[state]);
}
export const resultState = (o: Operation) => o.execution?.state || o.state || "unknown";
export const deliveryState = (o: Operation) => o.evidence?.delivery_state || (o.evidence?.state === "partial" ? "complete" : o.evidence?.state || "pending");
export const needsAttention = (o: Operation) =>
  ["failed", "unknown", "timedOut", "blocked", "error"].includes(resultState(o)) ||
  ["gap", "conflict"].includes(deliveryState(o)) ||
  (o.attempt_id && deliveryState(o) === "pending" && Date.now() - Date.parse(o.accepted_at || "") > 30000);
export function EvidenceState({ operation: o }: { operation: Operation }) {
  const t = useWords();
  if (!o.attempt_id) return <span>—</span>;
  return <span className="asb-evidence-state"><StateFlag state={deliveryState(o)} />
    {o.evidence?.coverage_state === "limited" && <span title={(o.evidence.coverage_gaps || []).map((v) => v.source + ": " + v.reason).join("; ")}><Flag tone="neutral">{t("范围有限", "Limited coverage")}</Flag></span>}
  </span>;
}
export const matchesText = (query: string, ...values: unknown[]) =>
  values.some((v) =>
    String(v ?? "")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
export const sortedChoices = (values: string[]) => Array.from(new Set(values.filter(Boolean))).sort();
export const holding = (s: string) => !["terminated", "failed"].includes(s);
export function StateFlag({ state }: { state: string }) {
  const t = useWords();
  const tone = ["running", "ready", "succeeded", "verified", "complete", "confirmed"].includes(state)
    ? "good"
    : ["failed", "error", "conflict", "offline"].includes(state)
      ? "bad"
      : ["terminated", "disabled", "closed"].includes(state)
        ? "neutral"
        : "warn";
  return <Flag tone={tone}>{phase(state, t)}</Flag>;
}
export function Kpis({
  items,
  icons = false,
}: {
  items: { label: string; value: ReactNode; icon?: LucideIcon; tone?: string }[];
  icons?: boolean;
}) {
  return (
    <div className={icons ? "sb-stats" : "cp-project-stats"}>
      {items.map(({ label, value, icon: Icon = Box, tone = "blue" }) =>
        icons ? (
          <Panel key={label} className="sb-stat">
            <span className={"sb-stat-icon " + tone}>
              <Icon size={20} />
            </span>
            <div>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          </Panel>
        ) : (
          <Panel key={label} className="sb-trace-kpi">
            <small>{label}</small>
            <strong>{value}</strong>
          </Panel>
        ),
      )}
    </div>
  );
}
export function CellName({
  name,
  detail,
  icon: Icon = Box,
  open,
}: {
  name: string;
  detail?: string;
  icon?: LucideIcon;
  open: () => void;
}) {
  return (
    <button className="sb-node" onClick={open}>
      <span className="sb-node-icon">
        <Icon size={18} />
      </span>
      <span>
        <strong>{name}</strong>
        {detail && <small title={detail}>{detail}</small>}
      </span>
    </button>
  );
}
export function CellLink({ children, open }: { children: ReactNode; open: () => void }) {
  return (
    <button type="button" className="sb-link" onClick={open}>
      {children}
    </button>
  );
}
