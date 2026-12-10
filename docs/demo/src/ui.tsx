import { createContext, useContext, type ReactNode, type Ref } from "react";
import { Button, Card, Modal } from "@heroui/react";
import {
  Box,
  Boxes,
  Check,
  ChevronDown,
  CircuitBoard,
  CodeXml,
  Container,
  FileDiff,
  Globe2,
  Layers3,
  Laptop,
  Monitor,
  Network,
  Terminal,
  X,
} from "lucide-react";
import type { Backend, EventKind, Metric, Phase, ResourceStatus, TraceStatus } from "./model";

export type Lang = "zh" | "en";
export type T = (zh: string, en: string) => string;
export const Locale = createContext<Lang>("zh");
export function useWords(): T {
  const lang = useContext(Locale);
  return (zh, en) => (lang === "zh" ? zh : en);
}
export const icons = {
  local: Laptop,
  docker: Container,
  kubernetes: Boxes,
  gvisor: Layers3,
  kata: Box,
  ssh: Terminal,
  firecracker: CircuitBoard,
  windows: Monitor,
};
export const eventIcons: Record<EventKind, typeof Box> = {
  placement: Network,
  command: Terminal,
  fileRequest: FileDiff,
  file: FileDiff,
  network: Globe2,
  output: CodeXml,
  exit: Check,
};
export const metricName = (m: Metric, t: T) =>
  ({ cpu: "CPU", memory: t("内存", "Memory"), disk: t("磁盘", "Disk") })[m];
export function scopeName(b: Backend, t: T, managerKind?: string) {
  if (b === "local" || b === "ssh") return t("主机", "Host");
  if (b === "firecracker" || b === "windows") return t("来宾 VM", "Guest VM");
  return b === "docker" || managerKind === "docker" ? t("容器", "Container") : "Pod";
}
export const time = (n: number) => new Date(n).toLocaleTimeString("en-GB", { hour12: false });
export function deadline(at: number, now: number) {
  const date = new Date(at);
  return date.toDateString() === new Date(now).toDateString() ? time(at) : date.toLocaleString("sv-SE");
}
export function duration(ms: number) {
  return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s";
}
export function age(clock: number, stamp: number | null, t: T) {
  if (stamp === null) return t("从未收到", "Never received");
  const seconds = Math.max(0, Math.floor((clock - stamp) / 1000));
  if (seconds < 1) return t("刚刚", "Just now");
  return seconds < 60
    ? t(`${seconds} 秒前`, `${seconds}s ago`)
    : t(`${Math.floor(seconds / 60)} 分钟前`, `${Math.floor(seconds / 60)}m ago`);
}
type State = ResourceStatus | Phase | TraceStatus;
export function stateName(state: State, t: T, trace = false) {
  const text: Record<State, string> = {
    ready: t("就绪", "Ready"),
    draining: t("暂停调度", "Draining"),
    stale: t("心跳过期", "Stale"),
    pending: trace ? t("待补传", "Pending") : t("待握手", "Unverified"),
    provisioning: t("准备中", "Provisioning"),
    cancelled: t("已取消", "Cancelled"),
    partial: t("部分证据不可用", "Partial evidence"),
    running: t("执行中", "Running"),
    succeeded: t("成功", "Succeeded"),
    failed: t("失败", "Failed"),
    unknown: t("待核对", "Unconfirmed"),
    complete: t("已齐全", "Complete"),
    gap: t("序列缺口", "Gap"),
    conflict: t("证据冲突", "Conflict"),
  };
  return text[state];
}
export function Badge({ state, trace = false }: { state: State; trace?: boolean }) {
  const t = useWords();
  return (
    <span className={"sb-badge sb-" + state}>
      <i aria-hidden="true" />
      {stateName(state, t, trace)}
    </span>
  );
}
export function Action({
  children,
  ref,
  onPress,
  primary,
  disabled,
  small,
  icon,
  label,
  test,
  pressed,
  className = "",
  type = "button",
  pending,
}: {
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
  onPress?: () => void;
  primary?: boolean;
  disabled?: boolean;
  small?: boolean;
  icon?: boolean;
  label?: string;
  test?: string;
  pressed?: boolean;
  className?: string;
  type?: "button" | "submit";
  pending?: boolean;
}) {
  return (
    <Button
      ref={ref}
      type={type}
      variant={primary ? "primary" : "outline"}
      size={small ? "sm" : "md"}
      isDisabled={disabled}
      isPending={pending}
      isIconOnly={icon}
      aria-label={label}
      aria-pressed={pressed}
      data-testid={test}
      onPress={onPress}
      className={`sb-action ${primary ? "sb-primary" : ""} ${small ? "sb-small" : ""} ${icon ? "sb-icononly" : ""} ${className}`}
    >
      {children}
    </Button>
  );
}
export function Panel({
  children,
  className = "",
  test,
}: {
  children: ReactNode;
  className?: string;
  test?: string;
}) {
  return (
    <Card className={"sb-panel " + className} data-testid={test}>
      {children}
    </Card>
  );
}
export function Pick({
  value,
  change,
  options,
  label,
  test,
}: {
  value: string;
  change: (v: string) => void;
  options: Array<[string, string]>;
  label: string;
  test?: string;
}) {
  return (
    <span className="sb-pick">
      <select
        aria-label={label}
        data-testid={test}
        value={value}
        onChange={(e) => change(e.target.value)}
      >
        {options.map(([id, name]) => (
          <option value={id} key={id}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </span>
  );
}
export function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="sb-field">
      <span>{title}</span>
      {children}
    </label>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const t = useWords();
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) close();
      }}
      className="sb-backdrop"
    >
      <Modal.Container placement="center" className="sb-modal-container">
        <Modal.Dialog className="sb-dialog" aria-label={title}>
          <div className="sb-dialog-head">
            <Modal.Heading>{title}</Modal.Heading>
            <Action small icon label={t("关闭", "Close")} onPress={close}>
              <X size={17} />
            </Action>
          </div>
          <Modal.Body className="sb-dialog-body">{children}</Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
export function Title({
  heading,
  detail,
  children,
}: {
  heading: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <header className="sb-title">
      <div>
        <h1>{heading}</h1>
        {detail && <p>{detail}</p>}
      </div>
      <div className="sb-actions">{children}</div>
    </header>
  );
}
