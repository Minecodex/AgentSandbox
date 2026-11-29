import { Tags } from "lucide-react";
import { useState } from "react";
import { useDesk } from "./context";
import { Definition, reason, useChange } from "./controls";
import type { Instance } from "./model";
import { parseMetadata, setSandboxMetadata } from "./sandbox-metadata";
import { Action, Field, Panel, useWords } from "./ui";

export function MetadataPanel({ box }: { box: Instance }) {
  const { store } = useDesk(), t = useWords(), apply = useChange();
  const [text, setText] = useState("");
  const patch = parseMetadata(text, true);
  const items = Object.entries(box.metadata ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const editable = box.phase !== "terminated" && box.phase !== "draining" && box.expires > store.clock;
  return (
    <Panel>
      <div className="sb-cardhead"><h2><Tags size={17} />{t("沙箱 Metadata", "Sandbox metadata")}</h2></div>
      <div className="cp-padded">
        {items.length ? <Definition items={items} /> : <p className="sb-muted">{t("尚未设置 Metadata。", "No metadata has been set.")}</p>}
        {editable && <>
          <Field title={t("修改键值（JSON）", "Update key–value pairs (JSON)")}>
            <textarea className="cp-textarea" data-testid="metadata-patch" rows={3} value={text}
              aria-invalid={Boolean(patch.error)} onChange={e => setText(e.target.value)} placeholder={'{"team":"search","obsolete":null}'} />
          </Field>
          <p className="sb-help">{patch.error ? reason(patch.error, t) :
            t("字符串用于设置值，null 删除键。省略的键保持原值。", "Set a string value, or use null to delete a key. Omitted keys retain their values.")}</p>
          <div className="sb-footer-actions">
            <Action primary test="save-metadata" disabled={!patch.value || !Object.keys(patch.value).length}
              onPress={() => patch.value && apply(s => setSandboxMetadata(s, box.project, box.id, patch.value), () => setText(""))}>
              {t("保存 Metadata", "Save metadata")}
            </Action>
          </div>
        </>}
      </div>
    </Panel>
  );
}
