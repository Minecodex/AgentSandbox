import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  Box,
  Cable,
  ChevronRight,
  CodeXml,
  FolderKanban,
  Globe2,
  Layers3,
  LayoutDashboard,
  Library,
  Menu,
  Moon,
  PanelLeft,
  Sun,
} from "lucide-react";
import type { Page } from "./context";
import { Action, useWords, type Lang, type T } from "./ui";

export function navigation(t: T) {
  const groups: { name: string; items: [Page, string, typeof Box][] }[] = [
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
  return groups;
}

export function Appearance({
  lang,
  dark,
  toggleLang,
  toggleTheme,
}: {
  lang: Lang;
  dark: boolean;
  toggleLang: () => void;
  toggleTheme: () => void;
}) {
  const t = useWords();
  return (
    <>
      <Action
        small
        icon
        test="theme"
        label={dark ? t("切换浅色", "Switch to light") : t("切换深色", "Switch to dark")}
        onPress={toggleTheme}
      >
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </Action>
      <Action
        small
        test="locale"
        label={lang === "zh" ? "Switch to English" : "切换中文"}
        onPress={toggleLang}
      >
        <Globe2 size={15} />
        {lang === "zh" ? "EN" : "中文"}
      </Action>
    </>
  );
}

export function ConsoleFrame({
  page,
  link,
  appearance,
  identity,
  footer,
  children,
  live = false,
  busy = false,
}: {
  page: Page;
  link: (page: Page) => string;
  appearance: ReactNode;
  identity: ReactNode;
  footer: ReactNode;
  children: ReactNode;
  live?: boolean;
  busy?: boolean;
}) {
  const t = useWords(),
    groups = navigation(t);
  const name = groups.flatMap((g) => g.items).find(([key]) => key === page)![1];
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null),
    side = useRef<HTMLElement>(null);
  useEffect(() => {
    document.title = name + " · AgentSandbox";
  }, [name]);
  useEffect(() => {
    setMenu(false);
  }, [page]);
  useEffect(() => {
    if (!menu) return;
    side.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]')?.focus();
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        toggle.current?.focus();
      }
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [menu]);
  return (
    <div className={"sb-shell " + (live ? "asb-live " : "") + (menu ? "sb-menu-open" : "")}>
      {menu && (
        <button
          className="sb-scrim"
          aria-label={t("关闭导航", "Close navigation")}
          onClick={() => setMenu(false)}
        />
      )}
      <aside ref={side} className="sb-side" id="console-navigation">
        <a href={link("overview")} className="sb-brand" onClick={() => setMenu(false)}>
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
                  key={id}
                  href={link(id)}
                  data-testid={"nav-" + id}
                  aria-current={page === id ? "page" : undefined}
                  onClick={() => setMenu(false)}
                >
                  <Icon size={19} />
                  {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sb-side-bottom">{identity}</div>
      </aside>
      <div className="sb-main">
        <header className="sb-top">
          <div className="sb-crumb">
            <button
              ref={toggle}
              className="sb-menu-toggle"
              aria-label={t("打开导航", "Open navigation")}
              aria-controls="console-navigation"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <Menu size={20} />
            </button>
            <PanelLeft size={16} className="sb-desktop-icon" />
            <span>{t("控制台", "Console")}</span>
            <ChevronRight size={13} />
            <strong>{name}</strong>
          </div>
          <div className="sb-top-actions">{appearance}</div>
        </header>
        <main className="sb-content" id="workspace" aria-busy={busy || undefined}>
          {children}
        </main>
        <footer className="sb-pagefoot">{footer}</footer>
      </div>
    </div>
  );
}
