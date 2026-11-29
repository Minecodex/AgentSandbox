import { getService } from "./background-services";
import type { Request } from "./model";
import { useDesk } from "./context";
import { Field, useWords } from "./ui";
import { defaultService } from "./sdk-draft";

export function SdkServiceFields({ request, change }: {
  request: Request;
  change: (patch: Partial<Request>) => void;
}) {
  const { store } = useDesk();
  const t = useWords();
  if (request.task === "serve") {
    const service = request.service ?? defaultService();
    const update = (patch: Partial<typeof service>) => change({ service: { ...service, ...patch } });
    return (
      <div className="sb-service-fields" data-testid="sdk-http-command">
        <div className="sb-formgrid">
          <Field title={t("HTTP 应用名称", "HTTP application name")}>
            <input data-testid="service-name" value={service.name} maxLength={64}
              onChange={(e) => update({ name: e.target.value })} />
          </Field>
          <Field title={t("工作区内端口", "Workspace-local port")}>
            <input data-testid="service-port" type="number" min={1} max={65535} value={service.port || ""}
              onChange={(e) => update({ port: Number(e.target.value) })} />
          </Field>
          <Field title={t("健康探测路径", "Health probe path")}>
            <input data-testid="service-ready-path" value={service.readyPath} maxLength={256}
              onChange={(e) => update({ readyPath: e.target.value })} />
          </Field>
          <Field title={t("健康探测时限（秒）", "Health probe deadline (seconds)")}>
            <input data-testid="service-ready-timeout" type="number" min={1} max={120} step="0.001"
              value={service.readyTimeoutMs ? service.readyTimeoutMs / 1000 : ""}
              onChange={(e) => update({ readyTimeoutMs: Math.round(Number(e.target.value) * 1000) })} />
          </Field>
        </div>
        <p className="sb-help">{t(
          "启动确认返回原命令 ID。可在同一工作区单独探测 HTTP 应用。",
          "Startup returns the original command ID. You can probe the HTTP application separately in the same workspace.",
        )}</p>
      </div>
    );
  }
  if (request.task !== "probeService") return null;
  const workspace = store.instances.find((i) => i.project === request.project && i.id === request.instance);
  const selected = request.serviceId ? getService(store, request.project, request.serviceId) : undefined;
  if (!workspace || (request.serviceId && selected?.sandbox !== workspace.id)) return null;
  const port = request.servicePort ?? selected?.service?.port ?? 8000;
  const path = request.servicePath ?? selected?.service?.readyPath ?? "/";
  return (
    <div className="sb-service-fields" data-testid="sdk-service-probe">
      <p className="sb-help">
        {t("在同一工作区执行独立 curl 命令。目标", "Run a separate curl command inside this workspace. Target")}{" "}
        <code data-testid="service-local-endpoint">http://localhost:{port}{path}</code>
      </p>
      <div className="sb-formgrid">
        <Field title={t("工作区内端口", "Workspace-local port")}>
          <input data-testid="service-probe-port" type="number" min={1} max={65535}
            value={port || ""} onChange={(e) => change({ servicePort: Number(e.target.value) })} />
        </Field>
        <Field title={t("探测路径", "Probe path")}>
          <input data-testid="service-probe-path" value={path} maxLength={256}
            onChange={(e) => change({ servicePath: e.target.value })} />
        </Field>
      </div>
    </div>
  );
}
