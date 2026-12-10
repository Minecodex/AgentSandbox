import { ChevronLeft, Terminal } from "lucide-react";
import { go } from "../context";
import { Tags } from "../label-ui";
import { CellLink, StateFlag, EvidenceState } from "./presentation";
import { Action, Dialog, Panel, Title, duration, useWords } from "../ui";
import { Badge, useDetail } from "./shared";
import {
  pretty,
  projectPath,
  stamp,
  title,
  type Operation,
  type Evidence,
  type Output,
  type LiveApi,
} from "./api";
import { ProofBrowser } from "./proofs";
import { ExecutionPhases } from "./execution-phases";
const state = (r: Operation) => r.execution?.state || r.state || "unknown";
export function TraceDialog({
  api,
  item,
  close,
  notify,
  asPage = false,
}: {
  asPage?: boolean;
  api: LiveApi;
  item: Operation;
  close: () => void;
  notify: (s: string) => void;
}) {
  const t = useWords(),
    path = projectPath(item.project_id) + "/operations/" + encodeURIComponent(item.operation_id);
  const { value, error } = useDetail(async () => {
    const [op, events, outputs] = await Promise.all([
      api.json<Operation>(path),
      api.list<Evidence>(path + "/evidence"),
      api.list<Output>(path + "/outputs"),
    ]);
    return { op, events, outputs };
  }, [api, item.project_id, item.operation_id]);
  const v = value?.op || item;
  return (
    <TraceSurface page={asPage} value={v} close={close}>
      <div className="live-stack">
        {!asPage && (
          <div className="live-between">
            <span>
              {title(v)} · {v.project_id}
            </span>
            <Badge state={state(v)} />
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {!!v.concurrent_command_ids?.length && (
          <div className="sb-help" role="note">
            {t(
              "此操作期间有其他命令同时运行，工作区净变化覆盖这段重叠时间。",
              "Other commands overlapped this operation. Workspace changes cover that shared interval.",
            )}
            <ul>
              {v.concurrent_command_ids.map((id) => (
                <li key={id}>
                  <code>{id}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        {value && <ProofBrowser events={value.events} />}
        <ExecutionPhases operation={v} />
        {v.evidence && v.evidence.state !== "complete" && (
          <p className="sb-help">
            {t("证据交付与采集范围", "Evidence delivery and coverage")} <EvidenceState operation={v} />
            {v.evidence.coverage_state === "limited" && <span> {t("采样或策略限制意味着观察范围有限；已交付的数据没有因此丢失。", "Sampling or policy limits coverage; delivered records are not missing.")}</span>}
          </p>
        )}
        {!!value?.outputs.length && (
          <>
            <h3>{t("交付文件", "Output files")}</h3>
            {value.outputs.map((f) => (
              <div key={f.path} className="live-between">
                <span>
                  {f.path} · <Badge state={f.status} />
                  {f.reason_code && " · " + f.reason_code}
                </span>
                <Action
                  small
                  disabled={f.status !== "ready"}
                  onPress={async () => {
                    try {
                      const blob = await (
                        await api.raw(path + "/outputs/" + f.output_id + "/content")
                      ).blob();
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = f.path.split("/").pop()!;
                      a.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    } catch (e) {
                      notify(String(e));
                    }
                  }}
                >
                  {t("下载", "Download")}
                </Action>
              </div>
            ))}
          </>
        )}
        <details className="behavior-diagnostics sb-panel card">
          <summary>{t("诊断详情", "Diagnostics")}</summary>
          <div className="cp-padded">
            <dl className="live-def">
              <dt>{t("会话 ID", "Session ID")}</dt>
              <dd>{v.session_id}</dd>
              <dt>{t("实际节点", "Actual node")}</dt>
              <dd>{v.placement?.node_id || "—"}</dd>
              <dt>{t("后端对象首次确认", "Backend object first confirmed")}</dt>
              <dd>{stamp(v.placement?.object_created_at)}</dd>
              <dt>{t("来宾首次就绪", "Guest first ready")}</dt>
              <dd>{stamp(v.placement?.ready_at)}</dd>
              <dt>{t("退出码 / 来源", "Exit code / source")}</dt>
              <dd>
                {v.execution?.exit_code ?? "—"} · {v.execution?.receipt_source || "—"}
              </dd>
            </dl>

            <pre className="live-code">
              {pretty({
                operation_id: v.operation_id,
                attempt_id: v.attempt_id,
                trace: v.trace,
                placement: v.placement,
                evidence: v.evidence,
                release: v.release,
                labels: v.labels,
                session_labels: v.session_labels,
                events: value?.events,
              })}
            </pre>
          </div>
        </details>
        {["running", "provisioning", "waiting", "unknown"].includes(state(v)) && (
          <Action
            small
            onPress={async () => {
              try {
                await api.json(path + "/cancel", "POST", {});
                notify(t("已请求取消", "Cancellation requested"));
              } catch (e) {
                notify(String(e));
              }
            }}
          >
            {t("请求取消", "Request cancellation")}
          </Action>
        )}
      </div>
    </TraceSurface>
  );
}
function TraceSurface({
  page,
  value,
  close,
  children,
}: {
  page: boolean;
  value: Operation;
  close: () => void;
  children: React.ReactNode;
}) {
  const t = useWords();
  if (!page)
    return (
      <Dialog title={value.operation_name} close={close}>
        {children}
      </Dialog>
    );
  const project = value.project_id,
    node = value.placement?.node_id,
    manager = value.placement?.manager_id;
  return (
    <>
      <button className="sb-back" onClick={close}>
        <ChevronLeft size={15} />
        {t("返回执行观测", "Back to observability")}
      </button>
      <Title heading={value.operation_name} />
      <div className="behavior-context">
        <span>
          {t("项目", "Project")} <CellLink open={() => go("projects", project)}>{project}</CellLink>
        </span>
        <span>
          {t("会话", "Session")}{" "}
          <CellLink
            open={() =>
              go("traces", "", {
                project,
                session: value.session_id,
                sessionProject: project,
                tab: "sessions",
              })
            }
          >
            {title(value)}
          </CellLink>
        </span>
        <span>
          {t("工作区", "Workspace")}{" "}
          <CellLink open={() => go("instances", value.sandbox_id, { project })}>{value.sandbox_id}</CellLink>
        </span>
        {manager && (
          <span>
            {t("节点", "Node")}{" "}
            <CellLink open={() => go("managers", manager, { tab: "nodes", node: node || "" })}>
              {node || manager}
            </CellLink>
          </span>
        )}
        <details className="behavior-tags">
          <summary>{t("标签", "Labels")}</summary>
          <div>
            <Tags values={value.session_labels || []} />
            <Tags values={value.labels || []} />
          </div>
        </details>
      </div>
      <Panel className="behavior-summary">
        <div className="behavior-strip">
          <div>
            <small>{t("执行结果", "Execution")}</small>
            <span>
              <StateFlag state={state(value)} />
            </span>
          </div>
          <div>
            <small>{t("退出码", "Exit code")}</small>
            <strong>{value.execution?.exit_code ?? "—"}</strong>
          </div>
          <div>
            <small>{t("执行耗时", "Duration")}</small>
            <strong>
              {value.execution?.duration_ms != null ? duration(value.execution.duration_ms) : "—"}
            </strong>
          </div>
          <div>
            <small>{t("行为证据", "Evidence")}</small>
            <span>
              <StateFlag state={value.evidence?.state || "pending"} />
            </span>
          </div>
        </div>
        <div className="behavior-command">
          <Terminal size={17} />
          <div>
            <small>{t("已记录的调用", "Recorded call")}</small>
            <code>{value.operation_name}</code>
          </div>
        </div>
      </Panel>
      {children}
    </>
  );
}
