import { Terminal } from "lucide-react";
import { useState } from "react";
import { go, useDesk } from "./context";
import { reason, useChange } from "./controls";
import type { Instance } from "./model";
import { absoluteDirectory } from "./shell-fixture";
import { createShellSession, deleteShellSession, listShellSessions, shellCapabilityIssue } from "./shell-sessions";
import { Action, Field, Panel, useWords } from "./ui";

export function ShellSessionsPanel({ box }: { box: Instance }) {
  const { store } = useDesk(), t = useWords(), apply = useChange();
  const [cwd, setCwd] = useState("/workspace");
  const issue = shellCapabilityIssue(store, box);
  const rows = listShellSessions(store, box.project, box.id);
  return (
    <Panel>
      <div className="sb-cardhead"><h2><Terminal size={17} />{t("持久 Shell 会话", "Persistent shell sessions")}</h2></div>
      <div className="cp-padded">
        {issue ? <p className="sb-help">{issue === "shellUnsupported"
          ? t("此实例不支持持久 Shell。该功能需要 Linux Bash 和驻留执行器。", "Persistent shells require Linux Bash and a resident executor. This instance does not support them.")
          : reason(issue, t)}</p> : <>
          <div className="sb-formgrid">
            <Field title={t("初始工作目录", "Initial working directory")}>
              <input data-testid="shell-cwd" value={cwd} onChange={e => setCwd(e.target.value)}
                aria-invalid={!absoluteDirectory(cwd)} />
            </Field>
            <div className="sb-footer-actions"><Action primary test="create-shell" disabled={!absoluteDirectory(cwd)}
              onPress={() => apply(s => createShellSession(s, box.project, box.id, cwd))}>
              {t("创建 Shell 会话", "Create shell session")}
            </Action></div>
          </div>
          {!rows.length && <p className="sb-muted">{t("当前没有打开的 Shell 会话。", "There are no open shell sessions.")}</p>}
          {!!rows.length && <div className="sb-table-scroll"><table className="sb-table">
            <thead><tr>{["Shell ID", t("工作目录", "Working directory"), t("状态", "State"), t("操作", "Actions")].map(v => <th key={v}>{v}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={row.id}>
              <td><code>{row.id}</code></td><td><code>{row.cwd}</code></td>
              <td>{row.phase === "closing" ? t("等待原命令停止回执", "Waiting for stop receipt") : t("可用", "Open")}</td>
              <td><div className="sb-footer-actions">
                <Action small test={"open-shell-" + row.id} disabled={row.phase !== "open"}
                  onPress={() => go("sdk", "", { project: box.project, instance: box.id, workflow: "persistent-shell", shell: row.id })}>
                  {t("运行命令", "Run command")}
                </Action>
                <Action small test={"delete-shell-" + row.id} disabled={row.phase !== "open"}
                  onPress={() => apply(s => deleteShellSession(s, box.project, box.id, row.id))}>
                  {t("关闭 Shell", "Close shell")}
                </Action>
              </div></td>
            </tr>)}</tbody>
          </table></div>}
        </>}
      </div>
    </Panel>
  );
}
