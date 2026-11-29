import { Action, Pick, useWords } from "./ui";

export function pageBounds(total: number, params: Record<string, string>) {
  const requested = Number(params.page),
    perPage = [5, 10, 25].includes(Number(params.size)) ? Number(params.size) : 10;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const page = Number.isInteger(requested) ? Math.max(1, Math.min(requested, pages)) : 1;
  return {
    total,
    perPage,
    page,
    pages,
    start: (page - 1) * perPage,
    end: Math.min(total, page * perPage),
  };
}
export function Pager({
  bounds,
  change,
}: {
  bounds: ReturnType<typeof pageBounds>;
  change: (p: Record<string, string>) => void;
}) {
  const t = useWords();
  if (!bounds.total) return null;
  return (
    <div className="cp-pager">
      <small>
        {bounds.start + 1}–{bounds.end} / {bounds.total}
      </small>
      <Pick
        label={t("每页数量", "Page size")}
        value={String(bounds.perPage)}
        change={(size) => change({ size, page: "1" })}
        options={[5, 10, 25].map((n) => [String(n), t(n + " 条 / 页", n + " / page")])}
      />
      <Action
        small
        disabled={bounds.page === 1}
        onPress={() => change({ page: String(bounds.page - 1) })}
      >
        {t("上一页", "Previous")}
      </Action>
      <Action
        small
        disabled={bounds.page === bounds.pages}
        onPress={() => change({ page: String(bounds.page + 1) })}
      >
        {t("下一页", "Next")}
      </Action>
    </div>
  );
}
