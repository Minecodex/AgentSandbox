import type { Backend, Project, Language, Scenario, Quantity } from "./model.ts";
import type { ServiceSpec } from "./service-types.ts";
import type { NetworkPolicy } from "./network-policy.ts";
import type { EvidenceRequirement } from "./audit-policy.ts";
import type { OutputSpec } from "./operation-outputs.ts";
import type { WorkspaceSource } from "./workspace-source.ts";
import type { SshTarget } from "./infrastructure.ts";
import type { Label } from "./labels.ts";

export interface Request {
  background?: boolean;
  metadata?: Record<string, string>;
  shellSessionId?: string;
  shellCommand?: string;
  shellCwd?: string;
  service?: ServiceSpec;
  serviceId?: string;
  servicePort?: number;
  servicePath?: string;
  network?: NetworkPolicy;
  runTimeoutMs?: number;
  outputs?: OutputSpec[];
  workspaceSource?: WorkspaceSource;
  waitTimeoutMs?: number;
  requiredEvidence?: EvidenceRequirement[];
  traceparent?: string;
  project: Project;
  session: string;
  managerId?: string;
  image?: string;
  ttl?: number;
  connection?: SshTarget;
  sessionLabels?: Label[];
  labels?: Label[];
  backend: Backend;
  target: string;
  language: Language;
  scenario: Scenario;
  needsDiff: boolean;
  size: Quantity;
  instance?: string;
  credential?: string;
  task?: Task;
  note?: string;
  preparedWrite?: { before: string; digest: string | null };
}
export const tasks = [
  "inspect", "write", "verify", "package", "fixture", "probe", "append", "serve", "probeService", "shell",
] as const;
export type Task = (typeof tasks)[number];

export const isBackground = (q: Request) => q.task === "serve" || q.background === true;

export function commandFor(backend: Backend, task: Task = "fixture") {
  if (task === "shell") return "bash";
  if (task === "write") return "files.write notes.md";
  const program = backend === "windows" ? "py -3" : "python3";
  const script = {
    serve: "-m http.server 8000",
    probeService: "tools/probe_workspace_service.py",
    verify: "tools/check_workspace.py",
    package: "tools/package_workspace.py",
    append: "tools/append_operation_marker.py",
    fixture: "tools/refresh_fixture.py",
    inspect: "tools/inspect_manifest.py",
    probe: "tools/check_endpoint.py",
  }[task];
  return program + " " + script;
}
