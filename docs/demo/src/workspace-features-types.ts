import type { WorkspaceBinding } from "./workspace-waiters.ts";

export type SandboxMetadata = Record<string, string>;
export type MetadataPatch = Record<string, string | null>;

export interface ShellSessionView {
  id: string;
  project: string;
  sandboxId: string;
  cwd: string;
  phase: "open" | "closing" | "closed";
  created: number;
  closedAt: number | null;
}

export interface ShellSession extends ShellSessionView {
  nativeBinding: WorkspaceBinding;
  env: Record<string, string>;
}
