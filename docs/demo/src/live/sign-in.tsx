import { useState, type ReactNode } from "react";
import { ArrowRight, Box, LoaderCircle } from "lucide-react";
import { Action, Field, useWords } from "../ui";
import type { ConsoleSession, LiveApi } from "./api";

export function SignIn({ api, appearance, signedIn, initialError }: {
  api: LiveApi;
  appearance: ReactNode;
  signedIn: (session: ConsoleSession) => void;
  initialError: string;
}) {
  const t = useWords();
  const [username, user] = useState("admin"), [password, pass] = useState("");
  const [error, fail] = useState(""), [pending, wait] = useState(false);
  return (
    <main className="live-auth" data-testid="login-page">
      <section className="live-auth-brand" aria-label="AgentSandbox">
        <div className="live-auth-introduction">
          <span className="live-auth-mark"><Box size={36} /></span>
          <h2>AgentSandbox</h2>
          <p>{t("统一管理沙箱，追踪 Agent 的每一步执行。", "Manage sandboxes and trace every step your agent takes.")}</p>
        </div>
      </section>
      <section className="live-auth-content" aria-label={t("管理员登录", "Administrator sign in")}>
        <div className="live-appearance live-auth-tools">{appearance}</div>
        <form className="live-auth-card" aria-busy={pending} onSubmit={async (e) => {
          e.preventDefault();
          if (pending) return;
          wait(true); fail("");
          try {
            const session = await api.login(username, password);
            pass(""); signedIn(session);
          } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
          finally { wait(false); }
        }}>
          <div className="live-auth-heading">
            <h1>{t("登录控制台", "Sign in to the console")}</h1>
            <p>{t("使用管理员账号和密码登录。", "Sign in with your administrator account.")}</p>
          </div>
          <div className="live-auth-fields">
            <Field title={t("用户名", "Username")}>
              <input name="username" autoComplete="username" value={username} maxLength={128}
                onChange={(e) => user(e.target.value)} required autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field title={t("密码", "Password")}>
              <input type="password" name="password" autoComplete="current-password" value={password}
                onChange={(e) => pass(e.target.value)} maxLength={1024} required />
            </Field>
          </div>
          {(error || initialError) && <p className="sb-error live-auth-error" role="alert">{error || initialError}</p>}
          <Action type="submit" primary pending={pending} disabled={pending || !username.trim() || !password} className="live-auth-submit">
            {pending ? t("正在登录…", "Signing in…") : t("登录", "Sign in")}
            {pending ? <LoaderCircle size={18} className="live-spinner" /> : <ArrowRight size={18} />}
          </Action>
        </form>
      </section>
    </main>
  );
}
