import type { Route } from "../context";
import { Pager, pageBounds } from "../pager";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Action, Dialog, Field, Panel, Pick, useWords } from "../ui";
import type { Inventory, LiveApi, Project } from "./api";
import { Empty } from "../controls";
import { phase } from "./api";
export const ServerPagination = createContext<Inventory["page"]>(null);
export interface Props {
  api: LiveApi;
  data: Inventory;
  scope: string;
  route: Route;
  filter: (patch: Record<string, string>) => void;
  refresh: () => void;
  notify: (s: string) => void;
}
export function Scope({
  projects,
  value,
  set,
  label,
  allLabel,
  test,
}: {
  label?: string;
  allLabel?: string;
  test?: string;
  projects: Project[];
  value: string;
  set: (s: string) => void;
}) {
  const t = useWords();
  return (
    <Pick
      test={test}
      label={label || t("筛选项目", "Filter by project")}
      value={value}
      change={set}
      options={[
        ["", allLabel || t("全部项目", "All projects")],
        ...projects.map((p): [string, string] => [p.id, p.name]),
      ]}
    />
  );
}
export function Badge({ state }: { state: string }) {
  const t = useWords();
  return <span className={"live-status st-" + state}>{phase(state, t)}</span>;
}
export function Table({
  headers,
  rows,
  alwaysPage = false,
  pagedExternally=false,
  emptyText,
  routePage,
  onPage,
}: {
  headers: string[];
  rows: { key: string; cells: ReactNode[]; open?: () => void }[];
  alwaysPage?: boolean;
  pagedExternally?:boolean;
  emptyText?: string;
  routePage?: Record<string, string>;
  onPage?: (params: Record<string, string>) => void;
}) {
  const t = useWords();
  const [params, setParams] = useState<Record<string, string>>({});
  const server = useContext(ServerPagination), remote = routePage ? server : null;
  const bounds = remote || pageBounds(rows.length, routePage || params);
  const rank = new Map((remote?.keys || []).map((key, i) => [key, i]));
  const visible = pagedExternally?rows:remote ? (rank.size ? [...rows].sort((a,b)=>(rank.get(a.key)??0)-(rank.get(b.key)??0)) : rows) : rows.slice(bounds.start,bounds.end);
  return (
    <>
      <div className="sb-table-scroll live-table">
        <table className="sb-table">
          <thead>
            <tr>
              {headers.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {remote?.loading ? <tr><td colSpan={headers.length} role="status">{t("正在更新列表…","Updating records…")}</td></tr> : visible.map((r) => (
              <tr key={r.key}>
                {r.cells.map((c, i) => (
                  <td key={i}>
                    {r.open && i === 0 ? (
                      <button className="sb-run-link" onClick={r.open}>
                        <strong>{c}</strong>
                      </button>
                    ) : (
                      c
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && !remote?.loading && <Empty>{emptyText || t("当前范围没有记录", "No records in this view")}</Empty>}
      {!pagedExternally&&(alwaysPage || (remote?.total ?? rows.length) > 10) && (
        <Pager bounds={bounds} change={onPage || ((v) => setParams({ ...params, ...v }))} />
      )}
    </>
  );
}
export function Card({
  heading,
  actions,
  children,
}: {
  heading: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>{heading}</h2>
        {actions && <div className="sb-actions">{actions}</div>}
      </div>
      <div className="live-pad">{children}</div>
    </Panel>
  );
}
export function Input({
  label,
  value,
  set,
  type = "text",
  required = false,
  disabled = false,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  type?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <Field title={label}>
      <input
        aria-label={label}
        required={required}
        disabled={disabled}
        type={type}
        step={type === "number" ? "any" : undefined}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );
}
export function ObjectField({
  label,
  value,
  set,
}: {
  label: string;
  value: string;
  set: (s: string) => void;
}) {
  return (
    <Field title={label}>
      <textarea
        aria-label={label}
        spellCheck={false}
        rows={4}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );
}
export function Form({
  title,
  close,
  save,
  children,
  disabled = false,
  submitLabel,
}: {
  disabled?: boolean;
  submitLabel?: string;
  title: string;
  close: () => void;
  save: () => Promise<unknown>;
  children: ReactNode;
}) {
  const t = useWords();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <Dialog
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className="live-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || disabled) return;
          setBusy(true);
          setError("");
          try {
            await save();
            close();
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {children}
        {error && (
          <p className="sb-error" role="alert">
            {error}
          </p>
        )}
        <div className="sb-footer-actions">
          <Action disabled={busy} onPress={close}>
            {t("取消", "Cancel")}
          </Action>
          <button className="sb-submit" disabled={busy || disabled}>
            {busy ? t("提交中", "Submitting") : submitLabel || t("确认", "Confirm")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function useDetail<T>(load: () => Promise<T>, deps: unknown[]) {
  const [value, set] = useState<T | null>(null),
    [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    set(null);
    fail("");
    let timer:ReturnType<typeof setTimeout>;
    const update = () =>
      load()
        .then((r) => {
          if (live) {
            set(r);
            fail("");
          }
        })
        .catch((e) => {
          if (live) fail(String(e));
        }).finally(()=>{if(live)timer=setTimeout(update,5000)});
    update();

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, deps);
  return { value, error };
}
