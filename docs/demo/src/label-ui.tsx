import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Action, Dialog, Pick, useWords } from "./ui";
import { cleanLabels, type Label } from "./labels";
export function Tags({ values }: { values: readonly Label[] }) {
  return (
    <span className="fabric-tags">
      {values.length
        ? values.map((l) => (
            <code key={l.key}>
              {l.key}={l.value}
            </code>
          ))
        : "—"}
    </span>
  );
}
function Rows({
  scope,
  values,
  change,
}: {
  scope: "session" | "call";
  values: Label[];
  change: (v: Label[]) => void;
}) {
  const t = useWords(),
    label = scope === "session" ? t("会话标签", "Session labels") : t("调用标签", "Call labels");
  return (
    <fieldset className="fabric-labels">
      <legend>{label}</legend>
      <p>
        {scope === "session"
          ? t(
              "title 用作会话标题，留空时显示会话 ID。",
              "The title label names the session; a blank title falls back to its ID.",
            )
          : t(
              "只用于本次调用，可独立于会话标签筛选。",
              "These labels belong to this operation and can be filtered separately.",
            )}
      </p>
      {values.map((v, i) => (
        <div className="fabric-label-row" key={i}>
          <input
            aria-label={label + " " + (i + 1) + " key"}
            data-testid={scope + "-key-" + i}
            value={v.key}
            placeholder="key"
            onChange={(e) => change(values.map((l, j) => (i === j ? { ...l, key: e.target.value } : l)))}
          />
          <input
            aria-label={label + " " + (i + 1) + " value"}
            data-testid={scope + "-value-" + i}
            value={v.value}
            placeholder="value"
            onChange={(e) =>
              change(values.map((l, j) => (i === j ? { ...l, value: e.target.value } : l)))
            }
          />
          <Action
            small
            icon
            label={t("移除", "Remove") + " " + label + " " + (i + 1)}
            onPress={() => change(values.filter((_, j) => i !== j))}
          >
            <X size={14} />
          </Action>
        </div>
      ))}
      <Action
        small
        test={"add-" + scope + "-label"}
        onPress={() => change([...values, { key: "", value: "" }])}
      >
        <Plus size={13} />
        {t("添加标签", "Add label")}
      </Action>
    </fieldset>
  );
}
export function LabelEditor({
  session,
  call,
  saved,
  close,
}: {
  session: Label[];
  call: Label[];
  saved: (s: Label[], c: Label[]) => void;
  close: () => void;
}) {
  const t = useWords(),
    [s, setS] = useState(session),
    [c, setC] = useState(call),
    [error, setError] = useState(false);
  return (
    <Dialog title={t("会话与调用标签", "Session and call labels")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const a = cleanLabels(s),
            b = cleanLabels(c);
          if (!a || !b) {
            setError(true);
            return;
          }
          saved(a, b);
          close();
        }}
      >
        <Rows scope="session" values={s} change={setS} />
        <Rows scope="call" values={c} change={setC} />
        {error && (
          <p className="sb-error" role="alert">
            {t("同一层的标签键必须非空且唯一。", "Keys must be non-empty and unique within each scope.")}
          </p>
        )}
        <div className="sb-footer-actions">
          <Action onPress={close}>{t("取消", "Cancel")}</Action>
          <button className="sb-submit" data-testid="apply-labels">
            {t("应用到请求", "Apply to request")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function TagFilter({
  scope,
  choices,
  selected,
  change,
}: {
  scope: "session" | "call";
  choices: Label[];
  selected: Label[];
  change: (s: Label[]) => void;
}) {
  const t = useWords(),
    name = scope === "session" ? t("会话标签", "Session label") : t("调用标签", "Call label");
  const options = new Map(choices.map((v) => [JSON.stringify([v.key, v.value]), v]));
  return (
    <div className="fabric-filter">
      <Pick
        label={name}
        test={"filter-" + scope + "-label"}
        value=""
        change={(v) => {
          const tag = options.get(v);
          if (tag) change([...selected.filter((l) => l.key !== tag.key), tag]);
        }}
        options={[
          ["", name],
          ...[...options]
            .filter(([, v]) => !selected.some((l) => l.key === v.key && l.value === v.value))
            .map(([id, v]) => [id, v.key + "=" + v.value] as [string, string]),
        ]}
      />
      {selected.map((l, i) => (
        <button
          key={i}
          className="fabric-chip"
          aria-label={t("清除", "Clear") + " " + name + " " + l.key + "=" + l.value}
          onClick={() => change(selected.filter((_, j) => i !== j))}
        >
          {l.key}={l.value} ×
        </button>
      ))}
    </div>
  );
}
