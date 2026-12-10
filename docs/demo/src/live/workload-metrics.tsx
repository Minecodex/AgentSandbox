import { useWords } from "../ui";
import { useDetail } from "./shared";
import { envPath, gib, stamp, type Env, type LiveApi } from "./api";
type Sample = {
  scope: string;
  sampled_at: string;
  cpu_percent?: number | null;
  cpu_denominator?: string;
  memory_used_bytes?: number | null;
  memory_total_bytes?: number | null;
  disk?: { used_bytes: number; total_bytes: number } | null;
};
export function WorkloadMetrics({ env, api }: { env: Env; api: LiveApi }) {
  const t = useWords();
  const { value, error } = useDetail(
    () => api.list<Sample>(envPath(env) + "/metrics"),
    [api, env.project_id, env.sandbox_id],
  );
  const last = value?.at(-1);
  return (
    <section>
      <h3>{t("实例采样", "Workload metrics")}</h3>
      {error && <p role="alert">{error}</p>}
      {last ? (
        <>
          <small>
            {last.scope} · {stamp(last.sampled_at)}
          </small>
          <dl className="live-def">
            <dt>CPU</dt>
            <dd>
              {last.cpu_percent == null
                ? "—"
                : last.cpu_percent.toFixed(1) + "%"}{" "}
              ·{" "}
              {last.cpu_denominator === "requested_vcpu"
                ? t("按实例 vCPU", "Instance vCPU budget")
                : t("按系统", "System capacity")}
            </dd>
            <dt>{t("内存", "Memory")}</dt>
            <dd>
              {gib(last.memory_used_bytes)} / {gib(last.memory_total_bytes)}
            </dd>
            <dt>{t("工作目录所在文件系统", "Workspace filesystem")}</dt>
            <dd>
              {gib(last.disk?.used_bytes)} / {gib(last.disk?.total_bytes)}
            </dd>
          </dl>
        </>
      ) : (
        <p className="sb-help">
          {t("尚未取得实例采样", "No workload sample available yet")}
        </p>
      )}
    </section>
  );
}
