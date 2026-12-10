import { useEffect, useRef, useState } from "react";
import { go, href, parseRoute, type Page } from "../context";

function current() {
  return parseRoute(location.hash);
}
function saved(): Partial<Record<Page, Record<string, string>>> {
  try {
    return JSON.parse(sessionStorage.getItem("asb-list-filters") || "{}") || {};
  } catch {
    return {};
  }
}

export function useLiveRoute() {
  const [route, setRoute] = useState(current);
  const filters = useRef(saved());
  useEffect(() => {
    const navigate = () => {
      const next = current();
      setRoute((old) => {
        if (old.page !== next.page || old.id !== next.id) window.scrollTo(0, 0);
        return next;
      });
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    if (!route.id && !route.params.action && !route.params.session) {
      filters.current[route.page] = route.params;
      try {
        sessionStorage.setItem("asb-list-filters", JSON.stringify(filters.current));
      } catch {}
    }
  }, [route]);
  const filter = (patch: Record<string, string>) =>
    go(route.page, route.id, {
      ...route.params,
      ...(patch.page === undefined ? { page: "" } : {}),
      ...patch,
    });
  const link = (page: Page) => href(page, "", filters.current[page]);
  return { route, filter, link };
}
