import { href, useDesk } from "./context";
import type { Instance, Request } from "./model";
import { listShellSessions } from "./shell-sessions";
import { Field, Pick, useWords } from "./ui";

export function SdkShellFields({ request, instance, change }: {
  request: Request;
  instance?: Instance;
  change: (patch: Partial<Request>) => void;
}) {
  const { store } = useDesk();
  const t = useWords();
  if (!instance) return <p className="sb-note" data-testid="sdk-shell-prerequisite">{t(
    "在「环境来源」中选择「复用已有实例」并指定沙箱。也可以切换到普通命令并选择「可复用工作区」，执行后再使用持久 Shell。",
    "In Environment source, choose Connect to existing instance and select a sandbox. You can also run an ordinary command with the Reusable workspace lifetime, then use Persistent Shell.",
  )}</p>;
  const sessions = listShellSessions(store, request.project, instance.id).filter((session) => session.phase === "open");
  const selected = sessions.find((session) => session.id === request.shellSessionId);
  return (
    <div className="sb-service-fields" data-testid="sdk-persistent-shell-fields">
      <Field title={t("工作区 Shell 会话", "Workspace Shell session")}>
        <Pick test="sdk-shell-session" label={t("工作区 Shell 会话", "Workspace Shell session")}
          value={selected?.id ?? ""}
          options={[["", t("选择 Shell 会话", "Select a Shell session")], ...sessions.map((session): [string, string] =>
            [session.id, `${session.cwd} · ${session.id}`])]}
          change={(shellSessionId) => change({ shellSessionId: shellSessionId || undefined })} />
      </Field>
      <p className="sb-help">
        <a className="sb-link" href={href("instances", instance.id, { project: request.project, tab: "shell" })}>
          {t("管理此实例的 Shell 会话", "Manage Shell sessions for this instance")}
        </a>
      </p>
      <Field title={t("Shell 命令（离线夹具）", "Shell command (offline fixture)")}>
        <textarea rows={3} className="cp-textarea" data-testid="sdk-shell-command" spellCheck={false}
          value={request.shellCommand ?? ""} onChange={(e) => change({ shellCommand: e.target.value })} />
      </Field>
      <p className="sb-help">{t(
        "Linux 驻留 Bash 支持连续调用。离线夹具包含 export、unset、cd、pwd、echo。",
        "A resident Linux Bash session keeps state between calls. Offline fixtures support export, unset, cd, pwd and echo.",
      )}</p>
    </div>
  );
}
