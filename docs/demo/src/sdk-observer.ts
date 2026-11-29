export class ClientWaitTimeout<T = unknown> extends Error {
  readonly code = "ClientWaitTimeout";
  readonly snapshot: T;
  constructor(snapshot: T) {
    super("Local observation timed out; the original work continues / 本地观察超时，原任务继续运行");
    this.snapshot = snapshot;
  }
}
export interface ObserveOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}
/** An SDK-local reader. Neither deadline nor reader cancellation changes server state. */
export async function observeUntil<T>(read: () => T, settled: (value: T) => boolean, opts: ObserveOptions = {}): Promise<T> {
  const timeout = opts.timeoutMs ?? 30000;
  if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 2147483647)
    throw new Error("Invalid SDK duration / SDK 时长无效");
  const start = performance.now();
  while (true) {
    opts.signal?.throwIfAborted();
    const value = read();
    if (settled(value)) return value;
    const remaining = timeout - (performance.now() - start);
    if (remaining <= 0) throw new ClientWaitTimeout(value);
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => opts.signal?.removeEventListener("abort", abort);
      const timer = setTimeout(() => { cleanup(); resolve(); }, Math.min(250, remaining));
      const abort = () => { clearTimeout(timer); cleanup(); reject(opts.signal?.reason); };
      opts.signal?.addEventListener("abort", abort, {once:true});
    });
  }
}
