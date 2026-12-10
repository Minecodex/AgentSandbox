import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Box, LogOut, UserRound } from "lucide-react";
import { Action, Locale, time, type Lang } from "../ui";
import { ApiError, empty, LiveApi, type ConsoleSession, type Inventory } from "./api";
import { SignIn } from "./sign-in";
import { Appearance, ConsoleFrame } from "../console-frame";
import { useLiveRoute } from "./navigation";
import { Traces } from "./traces-page";
import { Overview } from "./overview";
import { Environments, Templates } from "./catalog";
import { Managers, Projects } from "./management-pages";
import { Integration } from "./sdk";
import { ServerPagination } from "./shared";
import "../trace-receipts.css";
import "../trace-supervision.css";
import "../session-retention.css";
import "../sdk-receipts.css";
import "../service-console.css";
import "../operation-outputs.css";
import "../workspace.css";
import "./style.css";
import "./sign-in.css";
function App() {
  const { route, filter, link } = useLiveRoute();
  const page = route.page,
    scope = route.params.project || "";
  const loadKey=JSON.stringify([page,route.id,route.params]);
  const viewKey=page+"/"+route.id;
  const [lang, L] = useState<Lang>(localStorage.getItem("asb-locale") === "en" ? "en" : "zh"),
    [dark, D] = useState(localStorage.getItem("asb-theme") === "dark"),
    [session, auth] = useState<ConsoleSession | null>(null),
    [checking, check] = useState(true),
    [data, update] = useState<Inventory>(empty),
    [loaded, setLoaded] = useState(""),
    [loadedView,setLoadedView]=useState(""),
    [sampled, setSampled] = useState<number | null>(null),
    [err, fail] = useState(""),
    [msg, notify] = useState("");
  const api = useMemo(() => new LiveApi("", lang), [lang]),
    t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const epoch = useRef(0);
  const activeRequest=useRef<AbortController|null>(null);
  const refresh = useCallback(async () => {
    if (!session) return;
    const id = ++epoch.current;
    activeRequest.current?.abort();const controller=new AbortController();activeRequest.current=controller;
    try {
      const result = await api.load(page, scope, route.params.tab, route.params, route.id,controller.signal);
      if (epoch.current === id) {
        setLoaded(loadKey);setLoadedView(viewKey);
        update(result);
        setSampled(Date.now());
        fail("");
      }
    } catch (e) {
      if (epoch.current === id && !controller.signal.aborted) {
        if (e instanceof ApiError && e.status === 401) {
          auth(null);
          update(empty);
        }
        fail(e instanceof Error ? e.message : String(e));
      }
    }
  }, [api, session, loadKey, viewKey]);
  useEffect(() => {
    const controller = new AbortController();
    new LiveApi("", lang)
      .session(controller.signal)
      .then(auth)
      .catch((e) => {
        if (!controller.signal.aborted && !(e instanceof ApiError && e.status === 401))
          fail(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) check(false);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!session) return;
    let live = true,
      tick: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (live) tick = setTimeout(poll, ["overview","traces","instances"].includes(page) ? 5000 : 15000);
    };
    tick=setTimeout(poll,180);
    return () => {
      live = false;
      clearTimeout(tick);
      epoch.current++;
      activeRequest.current?.abort();
    };
  }, [refresh, session]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.lang = lang;
    localStorage.setItem("asb-theme", dark ? "dark" : "light");
    localStorage.setItem("asb-locale", lang);
  }, [dark, lang]);
  useEffect(() => {
    if (!msg) return;
    const id = setTimeout(() => notify(""), 5000);
    return () => clearTimeout(id);
  }, [msg]);
  const settings = (
    <Appearance
      lang={lang}
      dark={dark}
      toggleTheme={() => D(!dark)}
      toggleLang={() => L(lang === "zh" ? "en" : "zh")}
    />
  );
  const props = { api, data, scope, route, filter, refresh, notify };
  async function logout() {
    try {
      await api.logout();
      epoch.current++;
      auth(null);
      update(empty);
      fail("");
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }
  const PageComponent = {
    overview: Overview,
    projects: Projects,
    instances: Environments,
    managers: Managers,
    traces: Traces,
    templates: Templates,
    sdk: Integration,
  }[page];
  return (
    <Locale.Provider value={lang}>
      {checking ? (
        <main className="live-session-check" role="status">
          <Box size={28} />
          <p>{t("正在检查登录状态…", "Checking your session…")}</p>
        </main>
      ) : !session ? (
        <SignIn
          api={api}
          appearance={settings}
          initialError={err}
          signedIn={(s) => {
            auth(s);
            fail("");
          }}
        />
      ) : (
        <>
          <ConsoleFrame
            live
            busy={loaded !== loadKey}
            page={page}
            link={link}
            appearance={settings}
            identity={
              <>
                <span className="sb-lab-icon">
                  <UserRound size={18} />
                </span>
                <div>
                  <b>{session.username}</b>
                  <small>{t("超级管理员", "Super admin")}</small>
                </div>
                <Action small icon label={t("退出登录", "Sign out")} className="asb-signout" onPress={logout}>
                  <LogOut size={16} />
                </Action>
              </>
            }
            footer={
              <>
                <span>
                  {t("运行环境", "Connected environment")} · {window.location.host}
                </span>
                <span>
                  {t("最近刷新", "Last refreshed")} <code>{sampled ? time(sampled) : "—"}</code>
                </span>
              </>
            }
          >
            {err && (
              <p className="sb-error" role="alert">
                {err}
              </p>
            )}
            {loadedView === viewKey ? (
              <ServerPagination.Provider value={data.page?{...data.page,loading:loaded!==loadKey}:null}><PageComponent {...props} /></ServerPagination.Provider>
            ) : (
              !err && (
                <p role="status" className="cp-padded sb-muted">
                  {t("正在读取数据…", "Loading data…")}
                </p>
              )
            )}
          </ConsoleFrame>
          <div className={"sb-toast " + (msg ? "visible" : "")} role="status">
            {msg}
          </div>
        </>
      )}
    </Locale.Provider>
  );
}
createRoot(document.getElementById("app")!).render(<App />);
