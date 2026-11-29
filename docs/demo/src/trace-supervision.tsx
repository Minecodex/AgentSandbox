import { isBackground } from "./request-types";
import { useEffect, useEffectEvent, useState } from "react";
import { Clock3, Radio } from "lucide-react";
import { go, useDesk } from "./context";
import { advanceToSshCheck } from "./control";
import { scheduleSshReceipt, sshBackoffMs } from "./execution-supervision";
import type { Run } from "./model";
import type { Observation } from "./request-history";
import { Action, Panel, Pick, duration, time, useWords } from "./ui";
import { inspectProviderObject, originalSshChannel } from "./provider-ledger";
import { policyExit } from "./trace-outcome";
import { commandRecoveryParams } from "./sdk-command-recovery";
import "./trace-supervision.css";

export function ClientObservation({ entry }: { entry: Observation }) {
  const { route } = useDesk(),
    t = useWords();
  const key = entry.run?.key ?? entry.queue?.key;
  const fileWrite = entry.run?.request.task === "write" || entry.queue?.request.task === "write";
  const commandId = !fileWrite && entry.run?.resource.collector === "runner" ? entry.run.receipt?.commandId : undefined;
  const background = entry.run && isBackground(entry.run.request);
  const live = entry.run
    ? (!background || !commandId) && ["running", "provisioning", "unknown"].includes(entry.run.phase)
    : entry.queue?.state === "waiting";
  const ms = route.params.clientWaitMs === undefined ? undefined : Number(route.params.clientWaitMs);
  const watched = route.params.watch === "sdk" && !!key && live;
  const recoveryParams: Record<string, string> = fileWrite && key
    ? { project: entry.project, tab: "receipts", recoverProject: entry.project, recoverKey: key }
    : commandId && entry.run ? commandRecoveryParams(entry.run)
      : { project: entry.project, tab: "recovery", operationId: entry.id };
  const leaveOnTimeout = useEffectEvent(() => go("sdk", "", { ...recoveryParams, waitEnded: "timeout" }));
  useEffect(() => {
    if (!watched || ms === undefined || !Number.isFinite(ms) || ms < 0 || ms > 2147483647) return;
    const id = window.setTimeout(leaveOnTimeout, ms);
    return () => window.clearTimeout(id);
  }, [watched, ms, entry.id]);
  if (!watched) return null;
  return (
    <div className="trace-client-watch" data-testid="client-observation">
      <span>
        <Clock3 size={15} />
        {ms === undefined
          ? background
            ? t("SDK 正在等待命令启动确认", "The SDK is waiting for startup confirmation")
            : t("SDK 正在等待本次调用", "The SDK is waiting for this call")
          : t("客户端等待上限", "Client wait limit") + " · " + duration(ms)}
      </span>
      <Action
        small
        test="stop-client-wait"
        onPress={() =>
          go("sdk", "", { ...recoveryParams, waitEnded: "stopped" })
        }
      >
        {t("停止本次等待", "Stop this client wait")}
      </Action>
    </div>
  );
}

export function ExecutionLimit({ run }: { run: Run }) {
  const t = useWords(),
    s = run.supervision;
  if (!run.request.runTimeoutMs) return null;
  return (
    <div className="trace-run-limit" data-testid="run-deadline">
      <strong>
        {t("命令运行上限", "Command runtime limit")} · {duration(run.request.runTimeoutMs)}
      </strong>
      <span>
        {s?.runDeadlineAt != null
          ? t("截止", "Deadline") + " " + time(s.runDeadlineAt)
          : t("等待受管命令启动", "Awaiting managed command start")}
      </span>
      {s?.deadlineReachedAt != null && (
        <span>
          {t("达到运行上限", "Runtime limit reached")} {time(s.deadlineReachedAt)}
        </span>
      )}
      {s?.cancelRequestedAt != null && (
        <span>
          {t("请求取消", "Cancellation requested")} {time(s.cancelRequestedAt)}
        </span>
      )}
      {s?.cancelConfirmedAt != null && (
        <span>
          {t("执行器确认退出", "Executor confirmed exit")} {time(s.cancelConfirmedAt)}
        </span>
      )}
    </div>
  );
}

export function SshReceiptChecks({ run }: { run: Run }) {
  const { commit, store } = useDesk(),
    t = useWords();
  const supervision = run.supervision,
    ssh = supervision?.ssh;
  const [selection, setSelection] = useState("");
  if (!ssh) return null;
  const current = ssh.attempts.at(-1);
  const finished = run.phase !== "unknown";
  const nextAttempt = current?.outcome === "checking" ? current.number : (current?.number ?? 0) + 1;
  const choices = sshBackoffMs.map((_, idx) => idx + 1).filter((n) => n >= nextAttempt);
  const allDone = policyExit(run);
  const value = choices.includes(Number(selection)) ? selection : String(choices[0] ?? "");
  const date = (at: number) => time(at) + "." + String(new Date(at).getMilliseconds()).padStart(3, "0");
  const columns = [
    t("次数", "Attempt"),
    t("退避", "Backoff"),
    t("开始", "Started"),
    t("核对截止", "Deadline"),
    t("结果", "Outcome"),
  ];
  const planned = originalSshChannel(inspectProviderObject(store, run), run)?.visibleOn;
  return (
    <Panel className="trace-ssh-checks" test="ssh-checks">
      <div className="sb-cardhead">
        <h2>
          <Radio size={16} />
          {t("SSH 退出回执核对", "SSH exit receipt checks")}
        </h2>
        <small>
          {ssh.attempts.length} / {sshBackoffMs.length}
        </small>
      </div>
      <div className="cp-padded">
        <p data-testid="ssh-outcome">
          {allDone
            ? t(
                "平台以退出 1 结束本次请求。决策时的远端退出状态未知。",
                "The platform closed this call with exit 1. The remote exit status was unknown at decision time.",
              )
            : supervision?.terminalSource === "ssh_receipt"
              ? t("已收到原 SSH 通道的退出回执。", "The original SSH channel supplied its exit receipt.")
              : t(
                  "连接已中断，平台按退避间隔查询原通道的退出回执。",
                  "Connection lost. The platform checks the original channel for an exit receipt with increasing backoff.",
                )}
        </p>
        <dl className="ssh-check-facts">
          <div>
            <dt>{t("原通道", "Original channel")}</dt>
            <dd>{ssh.channelId}</dd>
          </div>
          <div>
            <dt>{t("断线时间", "Connection lost")}</dt>
            <dd>{date(ssh.lostAt)}</dd>
          </div>
          {ssh.nextAt != null && (
            <div>
              <dt>
                {current?.outcome === "checking"
                  ? t("本轮截止", "Check deadline")
                  : t("下次核对", "Next check")}
              </dt>
              <dd>{date(ssh.nextAt)}</dd>
            </div>
          )}
          <div>
            <dt>{t("平台结案时的远端退出码", "Remote exit code at closure")}</dt>
            <dd data-testid="ssh-remote-exit">
              {supervision?.remoteExitConfirmed ? supervision.remoteExitCode : t("未知", "Unknown")}
            </dd>
          </div>
        </dl>
        {ssh.lateReceipt && (
          <p className="sb-note" data-testid="ssh-late-result">
            {t("迟到的原通道回执", "Late original channel receipt")} · {date(ssh.lateReceipt.observedAt)}{" "}
            · {t("远端退出码", "Remote exit code")} {ssh.lateReceipt.exitCode} ·{" "}
            {t("平台原判定已保留", "Original platform decision retained")}
          </p>
        )}
        <details open={allDone || undefined}>
          <summary>
            {t("查看逐次核对记录", "Receipt check history")} · {ssh.attempts.length}/5
          </summary>
          <div className="sb-table-scroll">
            <table className="sb-table" data-testid="ssh-check-history">
              <thead>
                <tr>
                  {columns.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ssh.attempts.map((a) => (
                  <tr key={a.number}>
                    <td data-label={columns[0]}>{a.number}</td>
                    <td data-label={columns[1]}>{duration(sshBackoffMs[a.number - 1])}</td>
                    <td data-label={columns[2]}>{date(a.startedAt)}</td>
                    <td data-label={columns[3]}>{date(a.deadline)}</td>
                    <td data-label={columns[4]}>
                      {a.outcome === "checking"
                        ? t("等待原通道回执", "Checking original channel")
                        : a.outcome === "found"
                          ? t("收到原回执", "Original exit received")
                          : t("截止时未收到回执", "No receipt by deadline")}
                      {a.finishedAt != null ? " · " + date(a.finishedAt) : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        {!finished && (
          <div className="ssh-check-actions">
            {choices.length > 0 && (
              <>
                <Pick
                  label={t("原回执模拟到达轮次", "Simulate original receipt at check")}
                  test="ssh-receipt-round"
                  value={value}
                  change={setSelection}
                  options={choices.map((n) => [String(n), t("第 " + n + " 次核对", "Check " + n)])}
                />
                <Action
                  small
                  test="ssh-deliver-original"
                  onPress={() =>
                    commit((s) => scheduleSshReceipt(s, run.id, Number(value) as 1 | 2 | 3 | 4 | 5))
                  }
                >
                  {t("模拟送达原回执", "Deliver original receipt")}
                </Action>
              </>
            )}
            <Action
              small
              test="ssh-next-check"
              onPress={() => commit((s) => advanceToSshCheck(s, run.id))}
            >
              {t("模拟到下一个核对时刻", "Advance to next check event")}
            </Action>
            {typeof planned === "number" && (
              <small>
                {t(
                  "已设置在第 " + planned + " 次核对交付原回执",
                  "Original receipt scheduled for check " + planned,
                )}
              </small>
            )}
          </div>
        )}
        {allDone && !ssh.lateReceipt && (
          <Action
            small
            test="ssh-late-original"
            onPress={() => commit((s) => scheduleSshReceipt(s, run.id, "late"))}
          >
            {t("模拟原回执迟到", "Simulate late original receipt")}
          </Action>
        )}
      </div>
    </Panel>
  );
}
