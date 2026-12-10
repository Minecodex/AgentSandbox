import { useState } from "react";
import { Check, CodeXml, Copy, Terminal } from "lucide-react";
import { Action, Field, Panel, Pick, useWords } from "../ui";
import { colored } from "../code-highlight";
import { languages, type Language } from "../model";
import { Empty } from "../controls";
import { go } from "../context";
import { StateFlag, resultState } from "./presentation";
import { Input } from "./shared";
import { LiveApi, projectPath, type Operation, type Rejection } from "./api";

export function CodePanel({
  language,
  change,
  code,
  endpoint,
  connection,
  examples,
  toggle,
  workspace,
  notify,
}: {
  language: Language;
  change: (v: Language) => void;
  code: string;
  endpoint: string;
  connection: () => void;
  examples: { lifecycle: boolean; metadata: boolean; async: boolean };
  toggle: (key: "lifecycle" | "metadata" | "async") => void;
  workspace: boolean;
  notify: (s: string) => void;
}) {
  const t = useWords(),
    [copied, copyState] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      copyState(code);
    } catch {
      notify(t("浏览器未允许复制，请选中代码复制。", "Select the example to copy it."));
    }
  }
  return (
    <Panel className="sb-codepanel">
      <div className="sb-cardhead">
        <h2>
          <CodeXml size={18} />
          {t("SDK 调用示例", "SDK example")}
        </h2>
        <Action small disabled={!code} onPress={copy}>
          {copied && copied === code ? <Check size={14} /> : <Copy size={14} />}{" "}
          {copied && copied === code ? t("已复制", "Copied") : t("复制", "Copy")}
        </Action>
      </div>
      <div className="sb-code-tabs" role="group" aria-label={t("示例语言", "Example language")}>
        {languages.map((l) => (
          <button key={l} aria-pressed={l === language} onClick={() => change(l)}>
            {l}
          </button>
        ))}
      </div>
      <button className="sb-link sdk-endpoint-link" onClick={connection}>
        <span>{t("SDK 服务地址", "SDK Server URL")}</span> <code>{endpoint || "—"}</code>
      </button>
      <div className="sdk-example-choice">
        <button className="sb-link" aria-pressed={examples.async} onClick={() => toggle("async")}>
          {t("高级步骤示例", "Advanced example")}
        </button>
        {workspace && (
          <button className="sb-link" aria-pressed={examples.metadata} onClick={() => toggle("metadata")}>
            {t("Metadata 修改示例", "Metadata example")}
          </button>
        )}
      </div>
      {workspace && (
        <button
          className="sb-link sdk-example-choice"
          aria-pressed={examples.lifecycle}
          onClick={() => toggle("lifecycle")}
        >
          {t("close / kill / destroy 清理方式", "close / kill / destroy")}
        </button>
      )}
      <pre className="sb-code" data-testid="sdk-code">
        <code>
          {code.split("\n").map((line, i) => (
            <span className="sb-code-line" key={i}>
              <i aria-hidden="true">{i + 1}</i>
              <span>
                {colored(line)}
                {"\n"}
              </span>
            </span>
          ))}
        </code>
      </pre>
      <p className="sb-code-foot">
        <Terminal size={14} />
        {t(
          "本示例只执行所选调用，前台直接返回 Execution。",
          "This example runs the selected call and returns Execution.",
        )}
      </p>
    </Panel>
  );
}
export function SdkReceipts({
  api,
  project,
  projectField,
  token,
  open,
  rows,
  rejections,
}: {
  api: LiveApi;
  project: string;
  projectField: React.ReactNode;
  token: string;
  open: (o: Operation) => void;
  rows: Operation[];
  rejections: Rejection[];
}) {
  const t = useWords(),
    [step, setStep] = useState(""),
    [kind, setKind] = useState("key"),
    [err, fail] = useState(""),
    [busy, wait] = useState(false);
  const [found, show] = useState<{
    operation?: Operation;
    queue?: Operation;
    rejections: { request_id: string; reason_code: string }[];
  } | null>(null);
  const history = [
    ...rows.map((op) => ({
      op,
      id: op.operation_id,
      at: op.accepted_at || op.enqueued_at || "",
      name: op.operation_name,
      session: op.session_id,
      status: resultState(op),
    })),
    ...rejections.map((r) => ({
      op: null,
      id: r.request_id,
      at: r.received_at,
      name: r.operation_name,
      session: r.session_id,
      status: "rejected",
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const [identity, choose] = useState("console");
  const client = identity === "project" ? new LiveApi(token, api.lang) : api;
  const valid = !!(project && step.trim() && (identity === "console" || token));
  return (
    <div className="sdk-receipts">
      <Panel className="sdk-lookup">
        <div className="sb-cardhead">
          <h2>{t("高级回执诊断", "Receipt diagnostics")}</h2>
        </div>
        <div className="sdk-lookup-body">
          <p className="sb-help">
            {t(
              "按原操作号或稳定步骤键查回受理、排队和拒绝记录。此查询不会重新执行命令。",
              "Retrieve the original operation, queue or admission receipt by ID or step key.",
            )}
          </p>
          <div className="sdk-lookup-fields">
            {projectField}
            <Field title={t("查询凭据", "Lookup identity")}>
              <Pick
                label="Lookup identity"
                value={identity}
                change={choose}
                options={[
                  ["console", t("当前管理员", "Signed-in administrator")],
                  ["project", t("项目凭据", "Project credential")],
                ]}
              />
            </Field>
            <Field title={t("查询方式", "Find by")}>
              <Pick
                label="Find by"
                value={kind}
                change={(v) => {
                  setKind(v);
                  show(null);
                }}
                options={[
                  ["key", t("稳定步骤键", "Step key")],
                  ["id", t("操作号", "Operation ID")],
                ]}
              />
            </Field>
            <Input
              label={kind === "key" ? t("稳定步骤键", "Step idempotency key") : t("操作号", "Operation ID")}
              value={step}
              set={(s) => {
                setStep(s);
                show(null);
                fail("");
              }}
            />
          </div>
          <div>
            <Action
              primary
              disabled={busy || !valid}
              onPress={async () => {
                wait(true);
                fail("");
                show(null);
                try {
                  if (kind === "key")
                    show(
                      await client.json(
                        projectPath(project) +
                          "/operation-receipts/by-key?key=" +
                          encodeURIComponent(step.trim()),
                      ),
                    );
                  else
                    show({
                      operation: await client.json(
                        projectPath(project) + "/operations/" + encodeURIComponent(step.trim()),
                      ),
                      rejections: [],
                    });
                } catch (e) {
                  fail(String(e));
                } finally {
                  wait(false);
                }
              }}
            >
              {t("只读查询", "Look up receipt")}
            </Action>
          </div>
          {err && (
            <p role="alert" className="sb-error">
              {err}
            </p>
          )}
          {found && (
            <div className="sdk-lookup-result">
              {[found.operation, found.queue]
                .filter((v): v is Operation => !!v)
                .map((o) => (
                  <button className="sb-link" key={o.operation_id} onClick={() => open(o)}>
                    {o.operation_name} · {o.operation_id}
                  </button>
                ))}
              {found.rejections.map((r) => (
                <p key={r.request_id}>
                  {r.reason_code} · {r.request_id}
                </p>
              ))}
            </div>
          )}
        </div>
      </Panel>
      <Panel>
        <div className="cp-filterbar">
          <small>
            {t("匹配", "Matching")} {history.length}
          </small>
        </div>
        {history.length ? (
          history.slice(0, 25).map((o) => (
            <div className="sdk-history-row" key={o.id}>
              <button
                className="cp-activity"
                onClick={() =>
                  o.op
                    ? open(o.op)
                    : go("traces", "", {
                        tab: "sessions",
                        project,
                        sessionProject: project,
                        session: o.session,
                      })
                }
              >
                <span>
                  <strong>{o.name}</strong>
                  <small>
                    {project} · {o.session} · {o.id}
                  </small>
                </span>
                <StateFlag state={o.status} />
              </button>
            </div>
          ))
        ) : (
          <Empty>{t("当前项目没有回执", "No receipts in this project")}</Empty>
        )}
      </Panel>
    </div>
  );
}
