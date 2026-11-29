import { useState } from "react";
import { useDesk } from "./context";
import { advanceSessionRetentionClock } from "./control";
import { sessionRetentionMs, retentionWindow } from "./session-retention";
import { Action, useWords } from "./ui";
import "./session-retention.css";

const days = sessionRetentionMs / 86_400_000;

export function RetentionNote({
  project,
  session,
  rejectedAt,
}: {
  project: string;
  session: string;
  rejectedAt?: number;
}) {
  const { store } = useDesk(),
    t = useWords();
  const period = retentionWindow(store, project, session);
  const expires =
    period.expiresAt ?? (!session && rejectedAt != null ? rejectedAt + sessionRetentionMs : null);
  const expiryLabel =
    expires === null ? "" : new Date(expires).toLocaleString(t("zh-CN", "en-GB"), { hour12: false });
  const text = period.active
    ? t(
        `会话仍有活动请求。回执、输出和证据在会话结束后按最后活动起统一保留 ${days} 天。`,
        `This session has active requests. Once it finishes, receipts, outputs and evidence are retained for ${days} days from the last activity.`,
      )
    : expires !== null
      ? t(
          `记录保留至 ${expiryLabel}（${session ? "会话最后活动" : "拒绝请求"}后 ${days} 天）。`,
          `Records are retained until ${expiryLabel} (${days} days after ${session ? "the last session activity" : "this rejection"}).`,
        )
      : t(
          `回执、输出和证据按会话统一保留 ${days} 天。`,
          `Session receipts, outputs and evidence share a ${days}-day retention period.`,
        );
  return (
    <p
      className="sb-help"
      data-testid="retention-window"
      data-active={period.active}
      data-expires-at={period.active ? undefined : (expires ?? undefined)}
    >
      {text}
    </p>
  );
}

export function MissingReceipt({ scope = "key" }: { scope?: "key" | "session" | "operation" }) {
  const t = useWords();
  return (
    <span data-testid="retention-no-match">
      {scope === "operation"
        ? t("在所选范围中未查到此操作。", "No operation found in the selected scope.")
        : scope === "session"
          ? t("在所选项目中未查到此会话的候选记录。", "No matching session records in this project.")
          : t(
              "在所选项目中未查到此步骤键的回执。",
              "No receipt for this step key in the selected project.",
            )}{" "}
      {t(
        `会话记录在最后活动后保留 ${days} 天。记录过期后，查空无法证明此前是否执行过。这次查询不会重新提交请求，请核对调用方保存的工作流记录。`,
        `Session records are retained for ${days} days after the last activity. After expiry, an empty lookup cannot establish whether the call ran. This lookup does not resubmit the request. Check the caller’s workflow record.`,
      )}
    </span>
  );
}

export function RetentionDrill() {
  const { commit } = useDesk(),
    t = useWords();
  const [advanced, setAdvanced] = useState<number | null>(null);
  return (
    <details className="retention-drill" data-testid="retention-drill">
      <summary>{t("模拟会话到期", "Simulate session expiry")}</summary>
      <p className="sb-help">
        {t(
          `演练会推进所有项目的模拟时钟和租约。静默满 ${days} 天的已结束会话，其回执、日志、差异和交付文件将一起清理。`,
          `This advances the simulation clock and leases for all projects. Completed sessions with no activity for ${days} days lose their receipts, logs, diffs and delivered files together.`,
        )}
      </p>
      <Action
        small
        test="advance-retention"
        onPress={() => {
          let after = 0;
          commit((s) => {
            const next = advanceSessionRetentionClock(s);
            after = next.clock;
            return next;
          });
          setAdvanced(after);
        }}
      >
        {t(`模拟前进 ${days} 天 1 秒`, `Advance ${days} days and 1 second`)}
      </Action>
      {advanced != null && (
        <small role="status" className="cp-mini" data-testid="retention-drill-clock" data-at={advanced}>
          {t("当前模拟时间", "Simulation time")} {new Date(advanced).toLocaleString("sv-SE")}
        </small>
      )}
    </details>
  );
}
