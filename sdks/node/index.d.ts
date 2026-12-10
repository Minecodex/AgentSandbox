export type Label = { key: string; value: string };
export type Options = {
  initialization?:{commands:{type:"exec";argv?:string[];command?:string;envs?:Record<string,string>}[];timeoutMs?:number};
  workspaceVolume?:{id:string;readOnly?:boolean};
  envs?: Record<string,string>;
  managerId?: string;
  runtime?: string;
  nodeId?: string;
  image?: string;
  templateId?: string;
  cpu?: number;
  memoryGib?: number;
  diskGib?: number;
  ttlMinutes?: number;
  host?: string;
  credentialRef?: string;
  trustRef?: string;
  metadata?: Record<string, string>;
  network?: Record<string, unknown>;
  workspaceSource?: Record<string, unknown>;
  idempotencyKey?: string;
  name?: string;
  useProjectDefaults?: boolean;
  readyTimeoutMs?:number;
};
export type RunCommandOpts = {
  envs?: Record<string,string>;
  background?: boolean;
  timeoutMs?: number;
  queueTimeoutMs?: number;
  clientWaitTimeoutMs?: number;
  labels?: Label[];
  outputs?: { path: string; required: boolean }[];
  requiredEvidence?: string[];
  network?: Record<string, unknown>;
  workingDirectory?: string;
  idempotencyKey?: string;
  traceparent?: string;
};
export type FileStatus = {
  path: string;
  required: boolean;
  status: string;
  reason?: string;
  size?: number;
  sha256?: string;
};
export type OutputReport = {
  state: string;
  settled: boolean;
  files: FileStatus[];
};
export type Execution = {
  id: string | null;
  operationId: string;
  sandboxId: string;
  exitCode: number | null;
  background: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  error: null | {
    code: string;
    message: string;
    source: string;
    remoteExitConfirmed: boolean;
    remoteExitCode: number | null;
  };
  logs: { stdout: { text: string }[]; stderr: { text: string }[] };
  outputs: {
    list(): Promise<OutputReport>;
    wait(options?: { clientWaitTimeoutMs?: number }): Promise<OutputReport>;
    download(
      path: string,
    ): Promise<FileStatus & { downloadStatus: string; bytes?: Uint8Array }>;
  };
};
export type Release = {
  state: "pending" | "confirmed";
  action: "delete" | "detach";
  requestedAt: string;
  confirmedAt: string | null;
  commandStopConfirmed: boolean;
  wait(options?: { clientWaitTimeoutMs?: number }): Promise<Release>;
};
export type Terminal={id:string;operationId?:string;cursor:number;connect(opts?:{cursor?:number;readOnly?:boolean;labels?:Label[];traceparent?:string}):Promise<Terminal>;write(data:string|Uint8Array):void;resize(cols:number,rows:number):void;interrupt():void;events():AsyncIterable<{type:string;data?:Uint8Array;cursor?:number;next_cursor?:number}>;disconnect():Promise<void>;close():Promise<unknown>};
export type Box = {
  id: string;
  closed: boolean;
  commands: {
    run(argv: string | string[], opts?: RunCommandOpts): Promise<Execution>;
    submit(
      argv: string | string[],
      opts?: RunCommandOpts,
    ): Promise<{
      wait(): Promise<Execution>;
      output(options?: {
        cursor?: number;
        signal?: AbortSignal;
      }): AsyncIterable<{ event: string; data: unknown }>;
    }>;
    runInSession(
      id: string,
      command: string,
      opts?: RunCommandOpts,
    ): Promise<Execution>;
    createSession(opts?: { workingDirectory?: string }): Promise<string>;
    deleteSession(id: string): Promise<unknown>;
    getCommandStatus(
      id: string,
    ): Promise<{ running: boolean; exitCode: number | null }>;
    interrupt(id: string): Promise<unknown>;
    getBackgroundCommandLogs(
      id: string,
      opts?: { cursor?: number },
    ): Promise<{ content: string; cursor: number; hasMore: boolean }>;
  };
  files: {
    writeText(
      path: string,
      text: string,
      opts?: RunCommandOpts & {mode?:number;parents?:boolean;expectedVersion?:string},
    ): Promise<Execution>;
    writeBytes(path:string,data:Uint8Array,opts?:RunCommandOpts & {mode?:number;parents?:boolean}):Promise<Execution>;
    readBytes(path: string,opts?:{offset?:number;limit?:number}): Promise<Uint8Array>;
    readBytesStream(path:string,opts?:{offset?:number;limit?:number}):AsyncIterable<Uint8Array>;
    readText(path:string,opts?:{offset?:number;limit?:number}):Promise<string>;
    listDirectory(path?:string,opts?:{depth?:number;limit?:number}):Promise<FileListing>;
    search(pattern:string,path?:string,opts?:{depth?:number;limit?:number}):Promise<FileListing>;
    stat(path:string):Promise<FileEntry>;
    mkdir(path:string,opts?:RunCommandOpts & {mode?:number;parents?:boolean}):Promise<Execution>;
    remove(path:string,opts?:RunCommandOpts & {recursive?:boolean}):Promise<Execution>;
    rename(path:string,destination:string,opts?:RunCommandOpts):Promise<Execution>;
    chmod(path:string,mode:number,opts?:RunCommandOpts):Promise<Execution>;
    writeFiles(entries:{path:string;data:string|Uint8Array;mode?:number;parents?:boolean}[],opts?:RunCommandOpts):Promise<Execution[]>;
  };
  listLifecycleTasks(opts?:{limit?:number;cursor?:string}):Promise<{items:LifecycleResult[];nextCursor:string|null}>;
  getInfo():Promise<Record<string,unknown>>;
  getCapabilities():Promise<Record<string,unknown>>;
  getMetrics():Promise<Record<string,unknown>>;
  renew(durationMs?:number):Promise<Record<string,unknown>>;
  pause():Promise<LifecycleTask>;
  resume():Promise<LifecycleTask>;
  createSnapshot(name?:string,opts?:{exclude?:string[]}):Promise<LifecycleTask>;
  openChannel(opts:{port?:number;terminalId?:string;cursor?:number;readOnly?:boolean;traceparent?:string;labels?:Label[]}):Promise<ServiceEndpoint>;
  openTerminal(opts?:{argv?:string[];opts?:RunCommandOpts}):Promise<Terminal>;
  terminal(id:string,operationId?:string):Terminal;
  connectService(port:number,path?:string,opts?:{labels?:Label[];traceparent?:string}):Promise<WebSocket>;
  getEndpoint(port:number):Promise<ServiceEndpoint>;
  requestService(port:number,opts?:{method?:string;path?:string;headers?:Record<string,string>;body?:string|Uint8Array;timeoutMs?:number;opts?:RunCommandOpts}):Promise<ServiceResponse>;
  close(): void;
  kill(): Promise<Release>;
  destroy(): Promise<Release>;
  getRelease(): Promise<Release>;
  patchMetadata(map: Record<string, string | null>): Promise<unknown>;
};
export type FileEntry={path:string;name?:string;type:"file"|"directory"|"symlink"|"special";sizeBytes:number;mode?:number|null;modifiedAt?:string};
export type FileListing={path:string;entries:FileEntry[];truncated:boolean;scanned:number};
export type LifecycleResult={taskId:string;state:"pending"|"succeeded"|"failed"|"cancelled";sandboxId:string;action:string;result:Record<string,unknown>;completedAt:string|null};
export type LifecycleTask={taskId:string;get():Promise<LifecycleResult>;wait(opts?:{clientWaitTimeoutMs?:number}):Promise<LifecycleResult>};
export type ServiceEndpoint={connectUrl?:string;transport?:string;browserScripts?:boolean;expiresAt?:string;url:string;headers:Record<string,string>;port:number|null;protocol?:string;kind?:"tcp"|"terminal";ticket?:string;readOnly?:boolean;websocket:boolean;limits:Record<string,number>};
export type ServiceResponse={status:number;headers:Record<string,string>;body:Uint8Array;operationId:string};
export type Session = {
  acquireWarm(configId:string,opts?:{name?:string;metadata?:Record<string,string>;idempotencyKey?:string}):Promise<Box>;
  createContainer(o?: Options): Promise<Box>;
  createVm(o?: Options): Promise<Box>;
  createFromTemplate(o: Options): Promise<Box>;
  attachSsh(o: Options): Promise<Box>;
  attachLocal(o?: Options): Promise<Box>;
  connect(id: string): Promise<Box>;
  runOnce(
    argv: string | string[],
    opts?: { environment?: Options; opts?: RunCommandOpts },
  ): Promise<Execution>;
};
export class SandboxClient {
  receipts: { byKey(key: string): Promise<unknown> };
  sessions: { timeline(id: string,opts?:{limit?:number;cursor?:string}): Promise<unknown> };
  constructor(options: { baseUrl: string; projectId: string; token: string });
  session(id: string, opts?: { labels?: Label[] }): Session;
  listEnvironments(filters?:Record<string,string|number|Record<string,string>>):Promise<{items:Record<string,unknown>[];nextCursor:string|null}>;
  listTemplates(filters?:Record<string,string|number>):Promise<{items:Record<string,unknown>[];nextCursor:string|null}>;
  getTemplate(id:string):Promise<Record<string,unknown>>;
  publishTemplate(name:string,spec:Record<string,unknown>):Promise<Record<string,unknown>>;
  deleteTemplate(id:string):Promise<{deleted:boolean}>;
  createVolume(name:string,managerId:string,capacityGib?:number,opts?:{idempotencyKey?:string}):Promise<Record<string,unknown>>;
  listVolumes(filters?:Record<string,string|number>):Promise<{items:Record<string,unknown>[];nextCursor:string|null}>;
  getVolume(id:string):Promise<Record<string,unknown>>;
  deleteVolume(id:string):Promise<Record<string,unknown>>;
  configurePrewarm(opts:{id?:string;name:string;templateId:string;managerId:string;desired?:number;ttlMinutes?:number}):Promise<{id:string}>;
  deletePrewarm(id:string):Promise<{deleted:boolean}>;
  listPrewarm():Promise<{items:Record<string,unknown>[]}>;
  getRelease(id: string): Promise<Release>;
  byKey(key: string): Promise<unknown>;
}
export class ApiError extends Error {
  code: string;
  status: number;
}
export class ClientWaitTimeout extends Error {
  operationId?: string;
  sandboxId?: string;
  id?: string;
  snapshot?: unknown;
}
