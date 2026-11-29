import { useDesk } from "./context";
import { Pick, useWords } from "./ui";

export function ProjectPicker({
  value,
  change,
  test,
  purpose = "filter",
  label,
  allLabel,
}: {
  value: string;
  change: (value: string) => void;
  test: string;
  purpose?: "filter" | "target";
  label?: string;
  allLabel?: string;
}) {
  const { store } = useDesk(),
    t = useWords();
  const options: Array<[string, string]> = store.projects.map((p) => [p.id, p.name]);
  const empty =
    purpose === "filter"
      ? (allLabel ?? t("全部项目", "All projects"))
      : t("选择项目", "Select a project");
  if (value && !store.projects.some((p) => p.id === value))
    options.push([value, t("未知项目", "Unknown project") + " · " + value]);
  if (purpose === "filter" || !value) options.unshift(["", empty]);
  return (
    <Pick
      value={value}
      change={change}
      test={test}
      label={
        label ??
        (purpose === "filter" ? t("筛选项目", "Filter by project") : t("归属项目", "Target project"))
      }
      options={options}
    />
  );
}
