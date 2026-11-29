import type { Run } from "./model";
import type { T } from "./ui";
export const policyExit = (r: Run) =>
  r.supervision?.terminalSource === "policy" && r.supervision.reason === "ssh_retries_exhausted";
export function exitSummary(r: Run, t: T) {
  if (policyExit(r))
    return t(
      "退出 1 · SSH 5 次重试超时（平台判定）",
      "Exit 1 · five SSH receipt checks timed out (platform decision)",
    );
  if (r.supervision?.terminalSource === "ssh_receipt")
    return t("SSH 原通道确认退出", "Original SSH channel confirmed exit") + " " + r.exitCode;
  return "";
}
