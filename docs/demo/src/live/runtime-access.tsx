import { useState } from "react";
import { Action, Field, Panel, useWords } from "../ui";
import { Empty } from "../controls";
import { useDetail } from "./shared";
import { envPath, stamp, type Env, type LiveApi } from "./api";
import { StateFlag } from "./presentation";
export function LifecycleHistory({ api, env }: { api: LiveApi; env: Env }) {
  const t = useWords();
  const { value, error } = useDetail(
    () =>
      api.json<{
        items: {
          task_id: string;
          action: string;
          state: string;
          created_at: string;
          completed_at: string | null;
          result: Record<string, unknown> | null;
        }[];
      }>(envPath(env) + "/lifecycle-tasks?limit=50"),
    [api, env.sandbox_id, env.state],
  );
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>{t("生命周期回执", "Lifecycle receipts")}</h2>
        <small>{t("最近 50 次请求", "Latest 50 requests")}</small>
      </div>
      <div className="live-pad">
        {error && <p role="alert">{error}</p>}
        {value?.items.length ? (
          value.items.map((v) => (
            <div key={v.task_id} className="cp-activity">
              <span>
                <strong>{v.action}</strong>
                <small>
                  {stamp(v.created_at)} · {v.task_id}
                </small>
                {v.result?.message != null && (
                  <p className="sb-help">{String(v.result.message)}</p>
                )}
              </span>
              <StateFlag state={v.state} />
            </div>
          ))
        ) : (
          <Empty>{t("暂无生命周期请求", "No lifecycle requests")}</Empty>
        )}
      </div>
    </Panel>
  );
}
export function ServiceAccess({ api, env }: { api: LiveApi; env: Env }) {
  const t = useWords(),
    [port, setPort] = useState("8080"),
    [path, setPath] = useState("");
  const [error, fail] = useState("");
  return (
    <Panel>
      <div className="sb-cardhead">
        <h2>{t("后台服务访问", "Background service access")}</h2>
      </div>
      <div className="live-pad live-stack">
        <p className="sb-help">
          {t(
            "访问本沙箱的 loopback HTTP 服务，每次请求保留执行与会话记录。配置独立数据入口后支持流式 HTTP 和 WebSocket；脚本预览需要独立工作负载域名。",
            "Access loopback HTTP services in this sandbox with execution and session receipts. A configured data gateway supports streaming HTTP and WebSocket; scripts require an isolated workload domain.",
          )}
        </p>
        <Field title={t("服务端口", "Service port")}>
          <input
            aria-label={t("服务端口", "Service port")}
            type="number"
            min="1"
            max="65535"
            value={port}
            onChange={(e) => {
              setPort(e.target.value);
              setPath("");
            }}
          />
        </Field>
        <Action
          small
          disabled={env.state !== "running"}
          onPress={async () => {
            try {
              const v = await api.json<{
                path?: string;
                url?: string;
                transport?: string;
                browser_scripts?: boolean;
                expires_at?: string;
              }>(envPath(env) + "/endpoints/" + port);
              setPath(v.url || v.path || "");
              fail("");
            } catch (e) {
              fail(String(e));
            }
          }}
        >
          {t("获取访问地址", "Resolve endpoint")}
        </Action>
        {error && <p role="alert">{error}</p>}
        {path && (
          <>
            <a
              className="sb-link"
              href={path.replace(/\/$/, "") + "/"}
              target="_blank"
              rel="noreferrer"
            >
              {t("打开服务响应", "Open service response")}
            </a>
            <code className="cp-wrap">
              {path.startsWith("http") ? path : location.origin + path}
            </code>
            <p className="sb-help">
              {t(
                "流式入口使用短期、限定此实例与端口的票据；项目密钥不进入地址。票据过期后重新获取；无独立域名时网页脚本受限。",
                "Streaming URLs use short-lived, instance-and-port-scoped tickets. Refresh expired tickets; scripts remain restricted without an isolated workload domain.",
              )}
            </p>
          </>
        )}
      </div>
    </Panel>
  );
}
