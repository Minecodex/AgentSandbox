import { createContext, useContext } from "react";
import type { Store } from "./model";

export const pages = [
  "overview",
  "projects",
  "managers",
  "instances",
  "templates",
  "traces",
  "sdk",
] as const;
export type Page = (typeof pages)[number];
export interface Route {
  page: Page;
  id: string;
  resource: string;
  params: Record<string, string>;
}
export function parseRoute(hash: string): Route {
  const [path, search] = hash.replace(/^#\/?/, "").split("?");
  const [page, id = ""] = path.split("/");
  const params = Object.fromEntries(new URLSearchParams(search));
  const managerPage = page === "managers" || page === "resources" || page === "pools";
  // Older inventory links used a global cluster plus a current/all switch.
  if (managerPage && !id && !params.group && params.cluster && params.scope !== "all")
    params.group = params.cluster;
  delete params.cluster;
  if (managerPage || page === "overview") delete params.scope;
  if (!managerPage) delete params.group;
  if (page === "resources" || page === "pools")
    return {
      page: "managers",
      id: "",
      resource: "",
      params: { ...params, ...(page === "resources" && id ? { legacyNode: id } : {}) },
    };
  return {
    page: pages.includes(page as Page) ? (page as Page) : "overview",
    id,
    resource: params.resource ?? "",
    params,
  };
}
export function href(page: Page, id = "", filters: string | Record<string, string> = {}) {
  const q = typeof filters === "string" ? { resource: filters } : filters;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) params.set(k, v);
  return "#" + page + (id ? "/" + encodeURIComponent(id) : "") + (params.size ? "?" + params : "");
}
export function go(page: Page, id = "", filters: string | Record<string, string> = {}) {
  const path = href(page, id, filters);
  if (location.hash !== path) {
    const oldURL = location.href;
    history.pushState(null, "", path);
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: location.href }));
  }
}
export interface Desk {
  store: Store;
  route: Route;
  commit: (fn: (s: Store) => Store) => void;
  notify: (message: string) => void;
}
export const DeskContext = createContext<Desk | null>(null);
export function useDesk() {
  const desk = useContext(DeskContext);
  if (!desk) throw Error("Workspace context is missing.");
  return desk;
}
