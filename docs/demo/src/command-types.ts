import type { Exclusion } from "./model.ts";

export interface CommandStatus {
  id: string;
  operationId: string;
  content: string;
  running: boolean;
  exitCode: number | null;
  error?: string;
  startedAt: number;
  finishedAt: number | null;
}
export interface BackgroundCommandLogs {
  content: string;
  cursor: number;
  hasMore: boolean;
}
export type CommandQuery<T> = { value: T; error?: never } | { value?: never; error: Exclusion };
