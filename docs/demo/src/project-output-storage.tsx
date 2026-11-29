import { useState } from "react";
import { Archive, Database, FileText } from "lucide-react";
import { useDesk } from "./context";
import { useChange } from "./controls";
import type { ProjectRecord } from "./model";
import { captureBudget, outputBudget, outputUsage, saveOutputStorage } from "./output-storage";
import { Field, Panel, useWords } from "./ui";
import "./output-storage.css";

const units = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 } as const;
export function readableBytes(n: number) {
  for (const unit of ["GiB", "MiB", "KiB"] as const)
    if (n > 0 && n % units[unit] === 0) return n / units[unit] + " " + unit;
  return n + " B";
}
function parseBytes(text: string) {
  const match = /^(\d+(?:\.\d+)?)\s*(B|KiB|MiB|GiB)?$/i.exec(text.trim());
  if (!match) return NaN;
  const unit = Object.keys(units).find(
    (u) => u.toLowerCase() === (match[2] ?? "B").toLowerCase(),
  ) as keyof typeof units;
  const n = Number(match[1]) * units[unit];
  return Number.isSafeInteger(n) && n >= 0 ? n : NaN;
}
export function ProjectOutputStorage({ p }: { p: ProjectRecord }) {
  const { store, notify } = useDesk(),
    t = useWords(),
    apply = useChange();
  const defaults = outputBudget(p),
    capture = captureBudget(p),
    usage = outputUsage(store, p.id);
  const [limits, setLimits] = useState(() => ({
    limitBytes: readableBytes(defaults.limitBytes),
    maxFileBytes: readableBytes(defaults.maxFileBytes),
    stdoutBytes: readableBytes(capture.stdoutBytes),
    optionalDiffBytes: readableBytes(capture.optionalDiffBytes),
  }));
  const fields = [
    { id: "limitBytes", name: t("项目产物总额度", "Project output quota") },
    { id: "maxFileBytes", name: t("单个产物上限", "Single output limit") },
    { id: "stdoutBytes", name: t("每次命令输出预览", "Command output preview") },
    { id: "optionalDiffBytes", name: t("每份可选差异材料", "Each optional diff artifact") },
  ] as const;
  const valid = fields.every((f) => Number.isFinite(parseBytes(limits[f.id])));
  const field = (f: (typeof fields)[number]) => (
    <Field key={f.id} title={f.name}>
      <input
        className="cp-input"
        required
        data-testid={"storage-" + f.id}
        value={limits[f.id]}
        onChange={(e) => setLimits({ ...limits, [f.id]: e.target.value })}
      />
    </Field>
  );
  return (
    <div className="output-storage-view" data-testid="project-output-storage">
      <Panel>
        <div className="sb-cardhead">
          <h2>
            <Database size={18} />
            {t("产物存储用量", "Output storage usage")}
          </h2>
        </div>
        <div className="output-storage-metrics">
          {[
            [t("已存储", "Stored"), "used", usage.usedBytes],
            [
              t("执行与等待中的预留", "Reserved for active and queued calls"),
              "reserved",
              usage.reservedBytes,
            ],
            [t("可用", "Available"), "available", usage.availableBytes],
          ].map(([label, id, n]) => (
            <div key={id}>
              <small>{label}</small>
              <strong data-testid={"storage-" + id} data-bytes={n}>
                {readableBytes(Number(n))}
              </strong>
            </div>
          ))}
        </div>
        {usage.usedBytes + usage.reservedBytes > usage.limitBytes && (
          <p data-testid="storage-over-limit">
            {t(
              "已保留文件和此前的预留超过当前额度",
              "Retained files and prior reservations exceed the current quota",
            )}{" "}
            · {readableBytes(usage.usedBytes + usage.reservedBytes - usage.limitBytes)}
          </p>
        )}
        <p>
          {t(
            "暂存和可下载文件均按完整原始字节占用额度。已保留的文件遵循会话七天保留期，调低额度后仍可下载。",
            "Staged and downloadable files count at their full size. Retained files follow the seven-day session retention policy and remain available when the quota is lowered.",
          )}
        </p>
      </Panel>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          apply(
            (s) =>
              saveOutputStorage(
                s,
                p.id,
                {
                  limitBytes: parseBytes(limits.limitBytes),
                  maxFileBytes: parseBytes(limits.maxFileBytes),
                },
                {
                  stdoutBytes: parseBytes(limits.stdoutBytes),
                  optionalDiffBytes: parseBytes(limits.optionalDiffBytes),
                },
              ),
            () => notify(t("已保存产物额度与采集上限。", "Output quota and capture limits saved.")),
          );
        }}
      >
        <Panel>
          <div className="sb-cardhead">
            <h2>
              <Archive size={17} />
              {t("产物交付额度", "Output delivery limits")}
            </h2>
          </div>
          <div className="output-storage-fields">{fields.slice(0, 2).map(field)}</div>
          <p>
            {t(
              "已知大小的必需文件在派发前预留空间。新生成文件按完成时的实际大小核算，空间不足时在交付回执记录原因。",
              "Required files of known size reserve space before dispatch. Generated files are checked against their actual size at completion. Delivery receipts identify any shortfall.",
            )}
          </p>
        </Panel>
        <Panel>
          <div className="sb-cardhead">
            <h2>
              <FileText size={17} />
              {t("可选观测内容", "Optional observability content")}
            </h2>
          </div>
          <div className="output-storage-fields">{fields.slice(2).map(field)}</div>
          <p>
            {t(
              "输出预览按 UTF-8 字节截断。超限的可选文件差异保留路径与缺口原因。必需差异按本次审计承诺完整处理。",
              "Output previews use UTF-8 byte limits. Oversized optional diffs retain the path and a coverage reason. Required diffs keep the full evidence promised for the call.",
            )}
          </p>
        </Panel>
        <div className="sb-footer-actions">
          <small>
            {valid
              ? t("支持 B、KiB、MiB、GiB。", "Accepts B, KiB, MiB and GiB.")
              : t("请填写有效的非负整数字节数。", "Enter a nonnegative whole number of bytes.")}
          </small>
          <button className="sb-submit" type="submit" data-testid="storage-save" disabled={!valid}>
            {t("保存存储设置", "Save storage settings")}
          </button>
        </div>
      </form>
    </div>
  );
}
