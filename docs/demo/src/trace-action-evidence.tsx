import { isBackground } from "./request-types";
import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { eventIcons, useWords, type T } from "./ui";
import type { Evidence, EventKind, Run } from "./model";
import { policyExit } from "./trace-outcome";
import { ConcurrentCommandSources } from "./service-console";

export function evidenceName(e: Evidence, run: Run, t: T) {
  const names: Record<EventKind, string> = {
    placement: t("预留执行资源", "Resource reserved"),
    command: t("启动命令", "Command started"),
    fileRequest: t("请求写入文件", "File write requested"),
    network:
      e.decision === "deny"
        ? t("出口策略拒绝请求", "Egress request denied")
        : e.decision === "allow"
          ? t("建立出口连接", "Outbound connection")
          : t("出口连接记录", "Egress connection record"),
    file:
      run.request.task === "write"
        ? t("文件 API 变更", "File API change")
        : t("工作区文件变更", "Workspace file changed"),
    output: t("命令输出", "Command output"),
    exit: policyExit(run)
      ? t("平台判定退出 1，远端退出未知", "Platform exit 1; remote exit unknown")
      : run.supervision?.terminalSource === "ssh_receipt"
        ? t("原 SSH 通道确认退出", "Original SSH channel confirmed exit")
        : run.phase === "cancelled"
          ? run.receipt?.commandId
            ? t("执行器确认取消", "Executor acknowledged cancellation")
            : t("命令登记前已撤销", "Cancelled before command registration")
          : run.request.task === "write"
            ? t("文件操作回执", "File operation receipt")
            : run.manual
              ? t("人工确认终态", "Manually confirmed result")
              : t("执行器确认退出", "Exit confirmed"),
  };
  return names[e.kind];
}
export function evidenceSource(e: Evidence, run: Run, t: T) {
  if (e.kind === "placement") return t("控制面账本", "Control ledger");
  if (e.kind === "file")
    return run.request.task === "write"
      ? t("文件 API 版本记录", "Versioned file API")
      : isBackground(run.request) || run.concurrentCommandIds?.length
        ? t("后台命令并行期间的工作区净变化", "Net workspace change during background commands")
        : t("工作区检查点对比", "Workspace checkpoint comparison");
  if (e.kind === "network") return t("出口连接元数据", "Egress metadata");
  if (e.kind === "exit" && policyExit(run)) return t("控制面超时策略", "Control-plane timeout policy");
  if (e.kind === "exit" && run.manual) return t("SSH 人工记录", "SSH operator receipt");
  if (e.kind === "exit" && run.phase === "cancelled" && !run.receipt?.commandId)
    return t("控制面核对记录", "Control reconciliation");
  return run.resource.collector === "ssh" ? t("SSH 通道", "SSH channel") : t("执行器", "Runner");
}
function versionPair(e: Evidence, run: Run): [string, string] | null {
  const material = run.material;
  if (e.kind !== "file" || !e.digest || material?.status !== "verified" || e.digest !== material.digest)
    return null;
  try {
    const values: unknown = JSON.parse(material.bytes);
    if (!Array.isArray(values) || values.length !== 2) return null;
    const text = (value: unknown) =>
      typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return [text(values[0]), text(values[1])];
  } catch {
    return null;
  }
}

function fileChanges(oldText: string, newText: string) {
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const before = lines(oldText),
    after = lines(newText);
  let prefix = 0,
    tail = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  while (
    tail < before.length - prefix &&
    tail < after.length - prefix &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const previous = before.slice(prefix, before.length - tail),
    next = after.slice(prefix, after.length - tail);
  const m = previous.length,
    n = next.length;
  // Limit the quadratic line comparison. Larger edits can always display the two exact versions.
  if ((m + 1) * (n + 1) > 1_000_000) return null;
  const width = n + 1,
    lcs = new Uint16Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const offset = i * width + j;
      lcs[offset] =
        previous[i] === next[j]
          ? 1 + lcs[offset + width + 1]
          : Math.max(lcs[offset + 1], lcs[offset + width]);
    }
  }
  const changes: { kind: "add" | "del" | "context"; line: string }[] = [];
  let i = 0,
    j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && previous[i] === next[j]) {
      changes.push({ kind: "context", line: previous[i] });
      i++;
      j++;
    } else if (i < m && (j === n || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      changes.push({ kind: "del", line: previous[i++] });
    } else {
      changes.push({ kind: "add", line: next[j++] });
    }
  }
  return changes;
}

function ChangedText({ versions }: { versions: [string, string] }) {
  const t = useWords();
  const [oldText, newText] = versions;
  const changes = useMemo(() => fileChanges(oldText, newText), [oldText, newText]);
  if (!changes)
    return (
      <div data-testid="file-diff" className="behavior-versions">
        <small>{t("变更前", "Before")}</small>
        <pre className="behavior-output">{oldText}</pre>
        <small>{t("变更后", "After")}</small>
        <pre className="behavior-output">{newText}</pre>
      </div>
    );
  return (
    <div className="sb-diff behavior-diff" data-testid="file-diff">
      {changes.map(({ kind, line }, i) => (
        <code key={i} className={kind}>
          {kind === "add" ? "+ " : kind === "del" ? "− " : "  "}
          {line.replace(/\r?\n$/, "") || "↵"}
        </code>
      ))}
      {changes.length === 0 && (
        <code>{t("前后版本内容相同", "Both versions contain the same text")}</code>
      )}
      {oldText.length > 0 &&
        newText.length > 0 &&
        oldText.endsWith("\n") !== newText.endsWith("\n") && (
          <small>
            {newText.endsWith("\n")
              ? t("文件末尾已添加换行", "A final newline was added")
              : t("文件末尾换行已移除", "The final newline was removed")}
          </small>
        )}
    </div>
  );
}

export function ActionProof({
  e,
  run,
  open,
  toggle,
}: {
  e: Evidence;
  run: Run;
  open: boolean;
  toggle: () => void;
}) {
  const t = useWords(),
    Icon = eventIcons[e.kind];
  const versions = e.kind === "file" && !e.binaryChange ? versionPair(e, run) : null;
  const network = e.kind === "network",
    file = e.kind === "file";
  return (
    <article className="behavior-proof-item">
      <button
        className="behavior-proof-head"
        aria-expanded={open}
        onClick={toggle}
        data-testid={"event-" + e.kind}
      >
        <span className={"sb-event-icon ev-" + e.kind}>
          <Icon size={17} />
        </span>
        <span>
          <small>
            {file
              ? run.request.task === "write"
                ? t("文件 API · 前后版本", "File API · before and after")
                : t("工作区文件 · 净变化", "Workspace file · net change")
              : network
                ? t("网络连接 · 出口记录", "Network connection · egress record")
                : evidenceSource(e, run, t)}
          </small>
          <strong data-testid={network ? "evidence-host" : undefined}>
            {file || network ? e.value : t("命令输出", "Command output")}
          </strong>
        </span>
        <ChevronDown size={15} />
      </button>
      {open && (
        <div className="behavior-proof-body">
          {file ? (
            <>
              {run.audit?.gaps.some((g) => g.source === "workspace" && g.reason === "captureLimit") ? (
                <p data-testid="optional-diff-limited">
                  {t(
                    "已记录文件变化。差异正文超过项目的可选采集上限。",
                    "File change recorded. Its diff exceeds the project's optional capture limit.",
                  )}
                </p>
              ) : e.binaryChange ? (
                <p data-testid="binary-file-change">
                  {t("二进制文件", "Binary file")} ·{" "}
                  {e.binaryChange.beforeBytes === null
                    ? t("新增", "New")
                    : e.binaryChange.beforeBytes + " B"}
                  {" → "}
                  {e.binaryChange.afterBytes} B ·{" "}
                  {run.material?.status === "verified" && e.digest === run.material.digest
                    ? t("版本已校验", "Versions verified")
                    : run.material?.status === "invalid"
                      ? t("摘要冲突", "Digest conflict")
                      : run.material?.status === "unavailable"
                        ? t("版本材料不可用", "Version evidence unavailable")
                        : t("等待版本校验", "Awaiting version verification")}
                </p>
              ) : versions ? (
                <ChangedText versions={versions} />
              ) : (
                <p>
                  {run.material?.status === "invalid"
                    ? t(
                        "材料摘要冲突，差异内容无法核验。",
                        "The artifact digest conflicts with the recorded event.",
                      )
                    : run.material?.status === "unavailable"
                      ? t("前后版本暂不可用，差异未展示。", "The recorded versions are unavailable.")
                      : run.material?.status === "verified"
                        ? t("无法读取与此事件匹配的版本。", "A matching version pair is unavailable.")
                        : t(
                            "已收到文件事件，正在等待材料校验。",
                            "File event received. Awaiting artifact verification.",
                          )}
                </p>
              )}
              <div data-testid="workspace-change-attribution">
                <p>
                  {run.request.task === "write"
                    ? t(
                        "依据文件 API 确认提交的版本。",
                        "Recorded from the versions committed through the file API.",
                      )
                    : isBackground(run.request) || run.concurrentCommandIds?.length
                      ? t(
                          "后台命令并行期间的工作区净变化。快照记录两个时点之间的合计变化。",
                          "Net workspace change while background commands were active. The snapshots show the combined change between checkpoints.",
                        )
                      : t(
                          "工作区前后快照仅覆盖两个时点间的净变化。",
                          "Workspace snapshots cover the net change between checkpoints.",
                        )}
                </p>
                <ConcurrentCommandSources run={run} />
              </div>
            </>
          ) : network ? (
            <div className="behavior-network">
              <span data-testid="evidence-decision">
                {e.decision === "allow"
                  ? t("允许连接", "Connection allowed")
                  : e.decision === "deny"
                    ? t("拒绝连接", "Connection denied")
                    : t("决策未采集", "Decision not collected")}
              </span>
              <small>
                {t("URL、响应正文", "URL and response body")} ·{" "}
                <span data-testid="http-content-coverage">{t("未采集", "Not collected")}</span>
              </small>
            </div>
          ) : (
            <>
              <pre className="behavior-output" data-testid="action-output">
                {e.value}
              </pre>
              {e.previewOriginalBytes !== undefined && (
                <p data-testid="stdout-truncated">
                  {t("输出预览已截断", "Output preview truncated")} ·{" "}
                  {new TextEncoder().encode(e.value).length} / {e.previewOriginalBytes} B
                </p>
              )}
            </>
          )}
        </div>
      )}
    </article>
  );
}
