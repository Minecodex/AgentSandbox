import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  Box,
  Cable,
  FolderKanban,
  Layers3,
  LayoutDashboard,
  Library,
  ChevronRight,
  CodeXml,
  FlaskConical,
  Globe2,
  Menu,
  Moon,
  PanelLeft,
  Sun,
} from "lucide-react";
import { digestMaterial, freezeMaterial, recordDigest, type Store } from "./model";
import { initialStore, restoreStore } from "./fixtures";
import { pruneSessionHistory } from "./session-retention";
import { finishOutputUpload, outputDigest, pendingOutputUploads } from "./operation-outputs";
import { expireInstances, tick } from "./control";
import { DeskContext, go, href, parseRoute, type Page, type Route } from "./context";
import { Managers } from "./fabric";
import { Overview } from "./overview";
import { Projects } from "./projects";
import { Instances } from "./instances";
import { Templates } from "./templates";
import { Traces } from "./traces";
import { Sdk } from "./sdk";
import { pruneSdkClientState } from "./sdk-draft";
import { Action, Locale, time, type Lang } from "./ui";
import "./workspace.css";

const prefix = "agent-sandbox-demo-v1:";
function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(prefix + key) ?? fallback;
  } catch {
    return fallback;
  }
}
function restore(): Store {
  try {
    return tick(
      restoreStore(
        sessionStorage.getItem(prefix + "manager-state") ?? sessionStorage.getItem(prefix + "state"),
      ),
      Date.now(),
      true,
    );
  } catch {
    /* File previews may have storage disabled. */
  }
  return initialStore();
}
type ListScopes = Partial<Record<Page, Record<string, string>>>;
function readListScopes(): ListScopes {
  try {
    const saved = JSON.parse(sessionStorage.getItem(prefix + "list-projects") ?? "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}
function listScope(route: Route): Record<string, string> | undefined {
  if (route.id || route.params.action || route.params.instance || route.params.node) return undefined;
  const keys =
    route.page === "overview"
      ? ["recentProject", "attentionProject"]
      : route.page === "sdk"
        ? ["project", "receiptProject"]
        : route.page === "managers"
          ? ["project", "group"]
          : ["project"];
  return Object.fromEntries(keys.filter((k) => route.params[k]).map((k) => [k, route.params[k]]));
}
function App() {
  const [store, setStore] = useState(restore),
    ref = useRef(store);
  const [saved, setSaved] = useState(true);
  const [listScopes, setListScopes] = useState<ListScopes>(readListScopes);
  const [lang, setLang] = useState<Lang>(() => (preference("lang", "zh") === "en" ? "en" : "zh"));
  const [theme, setTheme] = useState(() =>
    preference("theme", matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  );
  const [route, setRoute] = useState(() => parseRoute(location.hash)),
    [menu, setMenu] = useState(false),
    [message, setMessage] = useState("");
  const verifying = useRef(new Set<string>());
  const currentListScope = listScope(route);
  useEffect(() => {
    const local = listScope(route);
    if (!local) return;
    setListScopes((prev) => {
      if (JSON.stringify(prev[route.page] ?? {}) === JSON.stringify(local)) return prev;
      return { ...prev, [route.page]: local };
    });
  }, [route]);
  useEffect(() => {
    try {
      sessionStorage.setItem(prefix + "list-projects", JSON.stringify(listScopes));
    } catch {
      /* Optional navigation memory. */
    }
  }, [listScopes]);
  const previousRoute = useRef(route);
  const legacyNode = route.params.legacyNode
    ? store.resources.find((r) => r.id === route.params.legacyNode)
    : undefined;
  const messageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const notify = useCallback((m: string) => {
    setMessage(m);
    if (messageTimer.current) clearTimeout(messageTimer.current);
    messageTimer.current = setTimeout(() => setMessage(""), 3600);
  }, []);
  const commit = useCallback((fn?: (s: Store) => Store) => {
    const previous = ref.current;
    const current = tick(previous, Date.now(), Boolean(fn));
    const changed = fn ? fn(current) : current;
    const next = changed === current ? current : pruneSessionHistory(expireInstances(changed));
    if (next === previous) return;
    ref.current = next;
    setStore(next);
    // A saved wall-clock anchor reconstructs idle elapsed time after reload.
    if (
      previous.lastTickWall !== undefined &&
      (Object.keys(next) as (keyof Store)[]).every(
        (key) => key === "clock" || key === "lastTickWall" || previous[key] === next[key],
      )
    )
      return;
    try {
      sessionStorage.setItem(prefix + "manager-state", JSON.stringify(next));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(prefix + "manager-state", JSON.stringify(ref.current));
    } catch {
      setSaved(false);
    }
  }, []);
  useEffect(() => {
    pruneSdkClientState(store);
  }, [store]);
  useEffect(() => {
    for (const job of pendingOutputUploads(store)) {
      const key = "upload/" + job.project + "/" + job.attempt + "/" + job.output;
      if (verifying.current.has(key)) continue;
      verifying.current.add(key);
      const upload =
        job.base64 === null ? Promise.resolve(null) : outputDigest(job.base64).catch(() => null);
      void upload
        .then((digest) => commit((s) => finishOutputUpload(s, job, digest)))
        .finally(() => verifying.current.delete(key));
    }
    for (const r of store.runs) {
      const freezing = r.material?.status === "freezing";
      if (
        !r.material ||
        (!freezing && !(r.material.status === "staged" && r.received.some((e) => e.kind === "file")))
      )
        continue;
      const job = r.attempt + (freezing ? "/freeze" : "/verify");
      if (verifying.current.has(job)) continue;
      verifying.current.add(job);
      void digestMaterial(r.material.bytes)
        .catch(() => null)
        .then((digest) =>
          commit((s) =>
            freezing
              ? freezeMaterial(s, r.id, r.attempt, digest)
              : recordDigest(s, r.id, r.attempt, digest),
          ),
        )
        .finally(() => verifying.current.delete(job));
    }
  }, [store.runs, commit]);
  useEffect(() => {
    const changed = () => {
      const next = parseRoute(location.hash);
      if (next.page !== previousRoute.current.page || next.id !== previousRoute.current.id)
        window.scrollTo(0, 0);
      previousRoute.current = next;
      setRoute(next);
      setMenu(false);
    };
    window.addEventListener("hashchange", changed);
    const interval = setInterval(() => commit(), 220);
    return () => {
      window.removeEventListener("hashchange", changed);
      clearInterval(interval);
      if (messageTimer.current) clearTimeout(messageTimer.current);
    };
  }, [commit]);
  useEffect(() => {
    if (route.page === "managers" && legacyNode) {
      go("managers", legacyNode.managerId, { tab: "nodes", node: legacyNode.id });
      return;
    }
    const query = new URLSearchParams(location.hash.split("?")[1]);
    if (
      query.has("cluster") ||
      ((route.page === "overview" || route.page === "managers") && query.has("scope")) ||
      (route.page !== "managers" && query.has("group"))
    )
      history.replaceState(history.state, "", href(route.page, route.id, route.params));
  }, [route, legacyNode]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    try {
      for (const [key, v] of Object.entries({ lang, theme })) localStorage.setItem(prefix + key, v);
    } catch {
      /* Optional storage. */
    }
  }, [lang, theme]);
  useEffect(() => {
    if (menu) {
      const close = (e: KeyboardEvent) => {
        if (e.key === "Escape") setMenu(false);
      };
      window.addEventListener("keydown", close);
      return () => window.removeEventListener("keydown", close);
    }
  }, [menu]);
  const groups: Array<{ name: string; items: Array<[Page, string, typeof Box]> }> = [
    {
      name: t("运行", "Operations"),
      items: [
        ["overview", t("运行总览", "Operations overview"), LayoutDashboard],
        ["traces", t("执行观测", "Observability"), Activity],
      ],
    },
    {
      name: t("基础设施", "Infrastructure"),
      items: [["managers", t("资源管理器", "Resource managers"), Cable]],
    },
    {
      name: t("项目工作区", "Workspace"),
      items: [
        ["projects", t("项目列表", "Projects"), FolderKanban],
        ["instances", t("沙箱实例", "Sandbox instances"), Layers3],
        ["templates", t("模板与快照", "Templates & snapshots"), Library],
      ],
    },
    { name: t("开发者", "Developers"), items: [["sdk", t("SDK 接入", "SDK integration"), CodeXml]] },
  ];
  const navigation = groups.flatMap((g) => g.items);
  const current = navigation.find((n) => n[0] === route.page)!;
  useEffect(() => {
    document.title = current[1] + " · AgentSandbox";
  }, [current[1]]);
  return (
    <Locale.Provider value={lang}>
      <DeskContext.Provider value={{ store, route, commit, notify }}>
        <div className={"sb-shell " + (menu ? "sb-menu-open" : "")}>
          {menu && (
            <button
              className="sb-scrim"
              aria-label={t("关闭导航", "Close navigation")}
              onClick={() => setMenu(false)}
            />
          )}
          <aside className="sb-side">
            <a
              href={href("overview", "", listScopes.overview)}
              className="sb-brand"
              onClick={() => setMenu(false)}
            >
              <span>
                <Box size={23} />
              </span>
              AgentSandbox
            </a>
            <nav aria-label={t("主要导航", "Main navigation")}>
              {groups.map((g) => (
                <div className="cp-navgroup" key={g.name}>
                  <div className="sb-sidebar-heading">{g.name}</div>
                  {g.items.map(([id, label, Icon]) => (
                    <a
                      href={href(
                        id,
                        "",
                        id === route.page && currentListScope ? currentListScope : listScopes[id],
                      )}
                      key={id}
                      data-testid={"nav-" + id}
                      aria-current={route.page === id ? "page" : undefined}
                      onClick={() => setMenu(false)}
                    >
                      <Icon size={19} />
                      {label}
                    </a>
                  ))}
                </div>
              ))}
            </nav>
            <div className="sb-side-bottom">
              <span className="sb-lab-icon">
                <FlaskConical size={18} />
              </span>
              <div>
                <b>{t("离线演示", "Offline demo")}</b>
                <small>{t("超级管理员 · 全部项目", "Super admin · All projects")}</small>
              </div>
            </div>
          </aside>
          <div className="sb-main">
            <header className="sb-top">
              <div className="sb-crumb">
                <button
                  className="sb-menu-toggle"
                  aria-label={t("打开导航", "Open navigation")}
                  aria-expanded={menu}
                  onClick={() => setMenu(!menu)}
                >
                  <Menu size={20} />
                </button>
                <PanelLeft size={16} className="sb-desktop-icon" />
                <span>{t("控制台", "Console")}</span>
                <ChevronRight size={13} />
                <strong>{current[1]}</strong>
              </div>
              <div className="sb-top-actions">
                <Action
                  small
                  icon
                  test="theme"
                  label={
                    theme === "light"
                      ? t("切换深色", "Switch to dark")
                      : t("切换浅色", "Switch to light")
                  }
                  onPress={() => setTheme(theme === "light" ? "dark" : "light")}
                >
                  {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
                </Action>
                <Action
                  small
                  test="locale"
                  label={lang === "zh" ? "Switch to English" : "切换中文"}
                  onPress={() => setLang(lang === "zh" ? "en" : "zh")}
                >
                  <Globe2 size={15} />
                  {lang === "zh" ? "EN" : "中文"}
                </Action>
              </div>
            </header>
            <main className="sb-content" id="workspace">
              {route.page === "overview" ? (
                <Overview key={route.resource} />
              ) : route.page === "managers" ? (
                <Managers />
              ) : route.page === "projects" ? (
                <Projects />
              ) : route.page === "instances" ? (
                <Instances />
              ) : route.page === "templates" ? (
                <Templates />
              ) : route.page === "sdk" ? (
                <Sdk />
              ) : (
                <Traces />
              )}
            </main>
            <footer className="sb-pagefoot">
              <span>
                {t("模拟环境", "Simulation")} ·{" "}
                {saved
                  ? t("当前标签页保存会话", "Session saved in this tab")
                  : t("仅内存保存，刷新后清除", "Memory only; refresh resets this session")}
              </span>
              <span>
                {t("模拟时钟", "Simulation clock")} <code>{time(store.clock)}</code>
              </span>
            </footer>
          </div>
        </div>
        <div className={"sb-toast " + (message ? "visible" : "")} role="status">
          {message}
        </div>
      </DeskContext.Provider>
    </Locale.Provider>
  );
}
createRoot(document.getElementById("app")!).render(<App />);
