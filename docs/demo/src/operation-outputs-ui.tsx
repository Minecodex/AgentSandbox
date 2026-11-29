import { useState } from "react";
import { Download, Package, Plus, RefreshCw, X } from "lucide-react";
import { go, useDesk } from "./context";
import { Flag } from "./controls";
import { Action, Panel, time, useWords, type T } from "./ui";
import type { Run } from "./model";
import {
  outputSummary,
  readConsoleOutput,
  retryOutputUpload,
  type OperationOutput,
  type OutputSpec,
} from "./operation-outputs";
import "./operation-outputs.css";
import { RetentionNote } from "./session-retention-note";

export function OutputFields({
  value,
  onChange,
}: {
  value: OutputSpec[];
  onChange: (v: OutputSpec[]) => void;
}) {
  const t = useWords();
  const change = (at: number, patch: Partial<OutputSpec>) =>
    onChange(value.map((v, i) => (i === at ? { ...v, ...patch } : v)));
  return (
    <fieldset className="sb-output-fields" data-testid="outputs-field">
      <legend>{t("交付文件", "Output files")}</legend>
      {value.map((o, i) => (
        <div className="sb-output-field-row" key={i}>
          <input
            aria-label={t("产物路径", "Output path") + " " + (i + 1)}
            data-testid={"output-path-" + i}
            value={o.path}
            onChange={(e) => change(i, { path: e.target.value })}
            placeholder="dist/app.zip"
            spellCheck={false}
          />
          <label className="sb-check">
            <input
              type="checkbox"
              data-testid={"output-required-" + i}
              checked={o.required}
              onChange={(e) => change(i, { required: e.target.checked })}
            />
            {t("必需", "Required")}
          </label>
          <Action
            small
            icon
            label={t("移除交付文件", "Remove output") + " " + (i + 1)}
            test={"output-remove-" + i}
            onPress={() => onChange(value.filter((_, index) => index !== i))}
          >
            <X size={15} />
          </Action>
        </div>
      ))}
      <Action
        small
        test="output-add"
        onPress={() => onChange([...value, { path: "", required: true }])}
      >
        <Plus size={14} />
        {t("添加交付文件", "Add output file")}
      </Action>
      <small className="cp-mini">
        {t(
          "按工作区相对路径保存完整文件，供沙箱回收后下载。",
          "Declare workspace-relative paths to download the full files after cleanup.",
        )}
      </small>
    </fieldset>
  );
}
export function OutputBadge({ run }: { run: Run }) {
  const t = useWords(),
    state = outputSummary(run.deliveries);
  if (state === "none") return null;
  const label = {
    failed: t("必需产物交付失败", "Required output delivery failed"),
    ready: t("产物可下载", "Outputs available"),
    partial: t("部分可选产物不可用", "Some optional outputs unavailable"),
    pending: t("等待交付", "Delivery pending"),
  }[state];
  return (
    <span data-testid="output-summary">
      <Flag
        tone={
          state === "failed"
            ? "bad"
            : state === "ready"
              ? "good"
              : state === "partial"
                ? "warn"
                : "neutral"
        }
      >
        {label}
      </Flag>
    </span>
  );
}
function stateText(o: OperationOutput, t: T) {
  switch (o.state) {
    case "ready":
      return t("可下载", "Available");
    case "pending":
      return t("等待执行结果", "Awaiting execution");
    case "staged":
      return t("已暂存，等待交付", "Staged for delivery");
    case "missing":
      return t("文件未找到", "File not found");
    case "failed":
      switch (o.reason) {
        case "file_transport_unavailable":
          return t("目标没有可用的文件读取通道", "File transport unavailable");
        case "not_started":
          return t("命令尚未启动，未采集产物", "Command did not start");
        case "capture_unconfirmed":
          return t("未取得可信文件快照", "File snapshot unconfirmed");
        case "hash_unavailable":
          return t("摘要尚未核验", "Digest verification unavailable");
        case "storage_full":
          return t(
            "项目产物存储剩余额度不足，未保存文件",
            "Insufficient project output storage. File was not stored.",
          );
        case "file_too_large":
          return t(
            "文件超过项目单文件上限，未保存文件",
            "File exceeds the project's single-file limit and was not stored.",
          );
        default:
          return t("暂存材料不可用", "Staged bytes unavailable");
      }
  }
}
export function OperationOutputs({ run }: { run: Run }) {
  const { store, commit } = useDesk(),
    t = useWords(),
    [problem, setProblem] = useState("");
  if (!run.deliveries?.length) return null;
  async function download(o: OperationOutput) {
    setProblem("");
    const data = await readConsoleOutput(store, run.request.project, run.id, o.id);
    if ("error" in data) {
      setProblem(o.id);
      return;
    }
    const url = URL.createObjectURL(
      new Blob([data.bytes], {
        type: data.path.endsWith(".zip") ? "application/zip" : "application/octet-stream",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = data.path.split("/").at(-1)!;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <Panel className="sb-outputs" test="operation-outputs">
      <div className="sb-cardhead">
        <h2>
          <Package size={17} />
          {t("交付产物", "Delivered outputs")}
        </h2>
        <OutputBadge run={run} />
      </div>
      <RetentionNote project={run.request.project} session={run.request.session} />
      {run.deliveries.map((o, i) => (
        <div className="sb-output" key={o.id}>
          <div className="sb-output-head">
            <div>
              <strong>{o.path}</strong>
              <small>
                {o.required ? t("必需文件", "Required file") : t("可选文件", "Optional file")}
              </small>
            </div>
            <span data-testid={"output-status-" + i} data-state={o.state}>
              {stateText(o, t)}
            </span>
            {o.state === "ready" && (
              <Action small test={"download-output-" + i} onPress={() => void download(o)}>
                <Download size={14} />
                {t("下载完整文件", "Download file")}
              </Action>
            )}
            {(o.reason === "storage_full" || o.reason === "file_too_large") && (
              <Action
                small
                test={"output-storage-settings-" + i}
                onPress={() =>
                  go("projects", run.request.project, { project: run.request.project, tab: "storage" })
                }
              >
                {t("查看存储额度", "View storage quota")}
              </Action>
            )}
            {o.state === "failed" && o.reason === "hash_unavailable" && (
              <Action
                small
                test={"retry-output-" + i}
                onPress={() => commit((s) => retryOutputUpload(s, run.request.project, run.id, o.id))}
              >
                <RefreshCw size={14} />
                {t("重试交付", "Retry delivery")}
              </Action>
            )}
          </div>
          {o.state === "pending" && (
            <div className="sb-output-meta" data-testid={"output-estimate-" + i}>
              {o.estimatedBytes == null
                ? t("运行后核算实际大小", "Size checked at completion")
                : t("已知大小", "Known size") + " · " + o.estimatedBytes + " B"}
              {Boolean(o.reservedBytes) &&
                " · " + t("已预留", "Reserved") + " " + o.reservedBytes + " B"}
            </div>
          )}
          {(o.reason === "storage_full" || o.reason === "file_too_large") && o.size != null && (
            <div className="sb-output-meta">
              {t("实际文件大小", "Actual file size")} · {o.size} B
            </div>
          )}
          {o.stagedAt != null && (
            <div className="sb-output-meta">
              <span>{o.size} B</span>
              <span>
                {t("独立暂存", "Staged")} {time(o.stagedAt)}
              </span>
              {o.readyAt != null && (
                <span>
                  {t("可下载时间", "Available at")} {time(o.readyAt)}
                </span>
              )}
            </div>
          )}
          {o.sha256 && (
            <div className="sb-output-hash">
              <span>SHA-256</span>
              <code data-testid={"output-hash-" + i}>{o.sha256}</code>
            </div>
          )}
          {problem === o.id && (
            <div role="alert" className="sb-error">
              {t(
                "未能核验完整文件，请核对原操作的暂存材料。",
                "The full file could not be verified. Check the staged bytes of the original operation.",
              )}
            </div>
          )}
        </div>
      ))}
    </Panel>
  );
}
