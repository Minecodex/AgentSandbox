import { useEffect, useRef, useState } from "react";
import { Action, Field, Pick, useWords } from "../ui";
import { Card, useDetail } from "./shared";
import { envPath, type Env, type LiveApi, projectPath } from "./api";
import { Empty } from "../controls";
export function TerminalObserver({ api, env }: { api: LiveApi; env: Env }) {
  const t = useWords(),
    [choice, choose] = useState(""),
    [state, setState] = useState("idle"),
    [error, fail] = useState(""),
    [output, setOutput] = useState("");
  const socket = useRef<WebSocket | null>(null),
    cursor = useRef(0),
    epoch = useRef(0);
  const jobs = useDetail(
    () =>
      api.json<{
        items: {
          operation_id: string;
          operation_name: string;
          native_command_id?: string;
          execution?: { state: string };
          command?: { id: string };
        }[];
      }>(
        projectPath(env.project_id) +
          "/operations?sandbox_id=" +
          encodeURIComponent(env.sandbox_id) +
          "&limit=100",
      ),
    [api, env.sandbox_id],
  );
  // Operation details expose the native command ID; the console never opens a new terminal.
  const terminals = (jobs.value?.items || []).filter(
    (v) => v.operation_name === "terminal.open",
  );
  const disconnect = () => {
    epoch.current++;
    socket.current?.close();
    socket.current = null;
    setState("disconnected");
  };
  useEffect(
    () => () => {
      epoch.current++;
      socket.current?.close();
    },
    [env.sandbox_id],
  );
  async function connect() {
    disconnect();
    const generation = epoch.current;
    setState("connecting");
    fail("");
    try {
      const operation = await api.json<{
        execution: { command_id?: string };
        command_id?: string;
        native_command_id?: string;
      }>(
        projectPath(env.project_id) +
          "/operations/" +
          encodeURIComponent(choice),
      );
      const native =
        operation.native_command_id ||
        operation.command_id ||
        operation.execution?.command_id;
      if (!native)
        throw Error(
          t("执行回执尚无终端 ID", "No terminal ID in execution receipt yet"),
        );
      const ticket = await api.json<{ url: string }>(
        envPath(env) + "/channels",
        "POST",
        {
          kind: "terminal",
          terminal_id: native,
          read_only: true,
          cursor: cursor.current,
          session_id: "console-terminal-" + env.sandbox_id,
        },
      );
      if (generation !== epoch.current) return;
      const ws = new WebSocket(ticket.url);
      socket.current = ws;
      ws.binaryType = "arraybuffer";
      let pending = "";
      const decoder = new TextDecoder(),
        outputDecoder = new TextDecoder();
      ws.onopen = () => {
        if (socket.current === ws) setState("connected");
      };
      ws.onerror = () =>
        fail(t("终端通道无法连接", "Terminal channel unavailable"));
      ws.onclose = () => {
        if (socket.current === ws) setState("disconnected");
      };
      ws.onmessage = (e) => {
        if (socket.current !== ws) return;
        if (!(e.data instanceof ArrayBuffer)) return;
        pending += decoder.decode(e.data, { stream: true });
        if (pending.length > 262144) {
          ws.close();
          return;
        }
        let end;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          try {
            const frame = JSON.parse(line);
            if (frame.type === "gap") {
              cursor.current = frame.cursor;
              setOutput(
                (v) =>
                  v +
                  "\n" +
                  t(
                    "[更早输出已超出重放窗口]",
                    "[Earlier output is outside replay window]",
                  ) +
                  "\n",
              );
            }
            if (frame.type === "output") {
              cursor.current = frame.next_cursor;
              const bytes = Uint8Array.from(
                atob(frame.data_base64),
                (c: string) => c.charCodeAt(0),
              );
              const text = outputDecoder
                .decode(bytes, { stream: true })
                .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
              setOutput((v) => (v + text).slice(-262144));
            }
            if (frame.type === "exit") ws.close();
          } catch {
            fail(t("终端帧无效", "Invalid terminal frame"));
            ws.close();
          }
        }
      };
    } catch (e) {
      fail(String(e));
      setState("disconnected");
    }
  }
  return (
    <Card heading={t("PTY 终端观察", "PTY terminal observation")}>
      <p className="sb-help">
        {t(
          "只观察 SDK 已创建的终端，保留输出游标；断开观察不会停止后台进程。平台不提供手动输入。终端原始按键默认不入追踪。",
          "Observe an SDK-created terminal with an output cursor. Disconnecting the observer leaves the process running. Console input is disabled; raw keystrokes are not traced.",
        )}
      </p>
      {terminals.length ? (
        <>
          <Field title={t("终端执行", "Terminal execution")}>
            <Pick
              label="Terminal"
              value={choice}
              change={(id) => {
                disconnect();
                choose(id);
                cursor.current = 0;
                setOutput("");
              }}
              options={[
                ["", t("选择终端执行", "Select terminal execution")],
                ...terminals.map(
                  (v) => [v.operation_id, v.operation_id] as [string, string],
                ),
              ]}
            />
          </Field>
          <div className="sb-footer-actions">
            <Action
              small
              disabled={
                !choice || env.state !== "running" || state === "connecting"
              }
              onPress={connect}
            >
              {t("连接 / 续看", "Connect / resume")}
            </Action>
            <Action small disabled={state !== "connected"} onPress={disconnect}>
              {t("断开观察", "Disconnect observer")}
            </Action>
            <small>
              {state} · cursor {cursor.current}
            </small>
          </div>
          <pre
            className="live-code live-terminal-output"
            aria-label={t("终端输出", "Terminal output")}
          >
            {output || t("等待输出", "Waiting for output")}
          </pre>
        </>
      ) : (
        <Empty>
          {t(
            "SDK 尚未在此实例打开 PTY 终端。",
            "The SDK has not opened a PTY terminal on this instance.",
          )}
        </Empty>
      )}
      {(error || jobs.error) && <p role="alert">{error || jobs.error}</p>}
    </Card>
  );
}
