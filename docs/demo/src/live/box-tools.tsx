import { useState } from "react";
import { Action, Field, useWords } from "../ui";
import { envPath, pretty, type Env, type LiveApi } from "./api";
import { useDetail } from "./shared";
export function BoxTools({
  env,
  section,
  api,
  refresh,
  notify,
}: {
  env: Env;
  section?: string;
  api: LiveApi;
  refresh: () => void;
  notify: (s: string) => void;
}) {
  const t = useWords(),
    [patch, setPatch] = useState("{}"),
    [cwd, setCwd] = useState("/workspace");
  const sh = useDetail(
    () => api.list<{ session_id: string; state: string; cwd: string }>(envPath(env) + "/shell-sessions"),
    [api, env.sandbox_id],
  );
  return (
    <>
      {section !== "shell" && (
        <details open={section === "metadata" || undefined}>
          <summary>Metadata</summary>
          <div className="live-form">
            <pre className="live-code">{pretty(env.metadata)}</pre>
            <Field title={t("修改字段，null 表示删除", "Patch fields, use null to delete")}>
              <textarea value={patch} onChange={(e) => setPatch(e.target.value)} />
            </Field>
            <Action
              small
              disabled={env.state !== "running"}
              onPress={async () => {
                try {
                  await api.json(envPath(env) + "/metadata", "PATCH", JSON.parse(patch));
                  refresh();
                } catch (e) {
                  notify(String(e));
                }
              }}
            >
              {t("保存 Metadata", "Save metadata")}
            </Action>
          </div>
        </details>
      )}
      {section !== "metadata" && (
        <details open={section === "shell" || undefined}>
          <summary>{t("持久 Shell 会话", "Persistent Shell sessions")}</summary>
          <div className="live-form">
            <Field title={t("工作目录", "Working directory")}>
              <input value={cwd} onChange={(e) => setCwd(e.target.value)} />
            </Field>
            <Action
              small
              disabled={env.state !== "running"}
              onPress={async () => {
                try {
                  await api.json(envPath(env) + "/shell-sessions", "POST", {
                    cwd,
                  });
                  notify(t("会话创建已受理", "Shell creation accepted"));
                } catch (e) {
                  notify(String(e));
                }
              }}
            >
              {t("创建 Shell", "Create Shell")}
            </Action>
            {sh.value?.map((s) => (
              <div className="live-between" key={s.session_id}>
                <code>
                  {s.session_id} · {s.cwd} · {s.state}
                </code>
                <Action
                  small
                  disabled={s.state === "closed"}
                  onPress={async () => {
                    try {
                      await api.json(envPath(env) + "/shell-sessions/" + s.session_id, "DELETE");
                    } catch (e) {
                      notify(String(e));
                    }
                  }}
                >
                  {t("关闭 Shell", "Close Shell")}
                </Action>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
