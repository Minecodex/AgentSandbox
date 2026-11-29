import type { Evidence, Run, Store } from "./model.ts";
import {sealedSources} from "./operation-protocol.ts";
import {
  closeProviderObject,
  inspectProviderObject,
  originalSshChannel,
  providerReachable,
  sameSshIdentity,
  sshConnectionIdentity,
  sshIdentity,
  storeObject,
  type ProviderObject,
  type SshIdentity,
  type SshExitReceipt,
} from "./provider-ledger.ts";

export const minRunTimeoutMs = 1000;
export const maxRunTimeoutMs = 24 * 60 * 60 * 1000;
export const sshBackoffMs: readonly number[] = [1000, 2000, 4000, 8000, 16000];
export const sshProbeTimeoutMs = 1000;
export type CancelCause = "run_timeout" | "operator" | "workspace_ttl";
export interface SshProbe {
  number: number;
  startedAt: number;
  deadline: number;
  finishedAt: number | null;
  outcome: "checking" | "timedOut" | "found";
}
export interface SshRecovery {
  channelId: string;
  lostAt: number;
  nextAt: number | null;
  attempts: SshProbe[];
  lateReceipt?: { exitCode: number; observedAt: number; channelId: string };
}
export interface ExecutionSupervision {
  commandStartedAt: number | null;
  anchorWall: number;
  anchorAt: number;
  runDeadlineAt: number | null;
  deadlineReachedAt: number | null;
  cancelRequestedAt: number | null;
  cancelConfirmedAt: number | null;
  cancelCause: CancelCause | null;
  terminalSource: "executor" | "ssh_receipt" | "policy" | null;
  reason: "ssh_retries_exhausted" | null;
  remoteExitCode: number | null;
  remoteExitConfirmed: boolean;
  sshIdentity?: SshIdentity;
  ssh?: SshRecovery;
}
export function validRunTimeout(value: unknown) {
  return (
    value === undefined ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      value >= minRunTimeoutMs &&
      value <= maxRunTimeoutMs)
  );
}
export function supervisionAtDispatch(
  r: Run,
  o: ProviderObject,
  wall: number,
  commandStartedAt: number | null,
): ExecutionSupervision {
  return {
    commandStartedAt,
    anchorAt: r.started,
    anchorWall: wall,
    runDeadlineAt:
      r.request.runTimeoutMs !== undefined && commandStartedAt !== null
        ? commandStartedAt + r.request.runTimeoutMs
        : null,
    deadlineReachedAt: null,
    cancelRequestedAt: null,
    cancelConfirmedAt: null,
    cancelCause: null,
    terminalSource: null,
    reason: null,
    remoteExitCode: null,
    remoteExitConfirmed: false,
    ...(r.resource.collector === "ssh" && { sshIdentity: sshIdentity(o, r) }),
  };
}
export function supervisionNow(s: Store, r: Run, wall: number) {
  const v = r.supervision;
  return v && Number.isFinite(wall)
    ? Math.max(s.clock, v.anchorAt + Math.max(0, wall - v.anchorWall))
    : s.clock;
}
export function missingSshReceipt(r: Run, at: number): Run {
  const v = r.supervision;
  if (!v?.sshIdentity || v.ssh) return r.phase === "unknown" ? r : { ...r, phase: "unknown" };
  return {
    ...r,
    phase: "unknown",
    supervision: {
      ...v,
      ssh: {
        channelId: v.sshIdentity.channelId,
        lostAt: at,
        nextAt: at + sshBackoffMs[0],
        attempts: [],
      },
    },
  };
}
/** Start supervising an older pending channel without inventing an old exit packet or launch receipt. */
export function trackMissingLegacy(s: Store, r: Run, wall: number): Run {
  if (r.phase !== "unknown" || r.resource.collector !== "ssh" || r.supervision?.ssh) return r;
  if (r.supervision?.sshIdentity) return missingSshReceipt(r, s.clock);
  const o = inspectProviderObject(s, r);
  const exact =
    !!o &&
    o.managerId === r.resource.managerId &&
    o.nodeId === r.resource.id &&
    o.origin === r.resource.origin &&
    o.externalId === r.resource.externalId;
  const now = s.clock;
  const v: ExecutionSupervision = {
    anchorAt: now,
    anchorWall: wall,
    commandStartedAt: null,
    runDeadlineAt: null,
    deadlineReachedAt: null,
    cancelRequestedAt: null,
    cancelConfirmedAt: null,
    cancelCause: null,
    terminalSource: null,
    reason: null,
    remoteExitConfirmed: false,
    remoteExitCode: null,
    ...(exact && { sshIdentity: sshIdentity(o, r) }),
    ssh: {
      lostAt: now,
      channelId: "ssh-channel/" + r.attempt,
      nextAt: now + sshBackoffMs[0],
      attempts: [],
    },
  };
  return { ...r, supervision: v };
}

/** Retire the platform attachment only, even when its remote process outcome is still unknown. */
export function retireSshHandle(s: Store, r: Run, at: number) {
  const o = inspectProviderObject(s, r),
    c = originalSshChannel(o, r);
  let store = s,
    detached = false;
  if (o && c && o.origin === "attached") {
    const closed = closeProviderObject(o, at);
    store = storeObject(s, closed);
    detached = closed.state === "detached";
  }
  if (r.request.instance) {
    const i = store.instances.find((i) => i.id === r.sandbox && i.project === r.request.project);
    if (
      i &&
      i.phase !== "terminated" &&
      i.origin === "attached" &&
      i.managerId === r.resource.managerId &&
      i.resourceId === r.resource.id &&
      i.externalId === r.resource.externalId &&
      sshConnectionIdentity(i.connection) === r.supervision?.sshIdentity?.connectionKey &&
      (i.createKey ?? "instance/" + i.id) === r.supervision?.sshIdentity?.creationKey
    ) {
      store = {
        ...store,
        instances: store.instances.map((v) =>
          v !== i ? v : { ...i, phase: "terminated",
            ...(i.release && detached && {release:{...i.release,confirmedAt:at,commandStopConfirmed:false}}),
            history: [...i.history, { at, action: "detach" }] },
        ),
      };
    }
  }
  return { store, detached };
}

/** A policy terminal is not a remote process exit. Only the original SSH receipt can produce an exit event. */
export function sshTerminal(s:Store,r:Run,at:number,receipt:SshExitReceipt|undefined,journal:Evidence[]) {
  const code=receipt?.exitCode??1, exhausted=!receipt;
  const release=exhausted?retireSshHandle(s,r,at):{store:s,detached:false};
  const run:Run={...r,phase:code===0?"succeeded":"failed",exitCode:code,ended:null,confirmedAt:at,manual:false,
    supervision:{...r.supervision!,terminalSource:exhausted?"policy":"ssh_receipt",
      reason:exhausted?"ssh_retries_exhausted":null,remoteExitCode:receipt?.exitCode??null,remoteExitConfirmed:!!receipt},
    receipt:{...r.receipt!,release:release.detached?"detached":r.request.instance&&!exhausted?"retained":"pending",
      releaseRequestedAt:r.request.instance&&!exhausted?null:at,releasedAt:release.detached?at:null,
      releaseDueAt:release.detached||r.request.instance?null:0},
    outbox:journal,sourceTails:sealedSources(r,journal),finalSeq:journal.length,published:false,publishAt:0};
  return {store:release.store,run};
}

/** Simulation delivery switch. It exposes only the original connector's stored exit-status frame. */
export function scheduleSshReceipt(s: Store, id: string, on: number | "late"): Store {
  const r = s.runs.find((item) => item.id === id);
  if (!r || r.resource.collector !== "ssh" || !r.supervision?.sshIdentity) return s;
  const o = inspectProviderObject(s, r),
    c = originalSshChannel(o, r);
  if (!o || !c || !providerReachable(s, o)) return s;
  if (on === "late") {
    if (r.supervision.reason !== "ssh_retries_exhausted" || r.supervision.ssh?.lateReceipt) return s;
  } else {
    if (
      !Number.isInteger(on) ||
      on < 1 ||
      on > sshBackoffMs.length ||
      (r.phase !== "unknown" && r.phase !== "running")
    )
      return s;
    const previous = r.supervision.ssh?.attempts.find((a) => a.number === on);
    if (previous && previous.outcome !== "checking") return s;
  }
  if (c.visibleOn === on) return s;
  return storeObject(s, {
    ...o,
    sshChannels: o.sshChannels!.map((ch) =>
      ch === c ? { ...ch, visibleOn: on, visibilitySetAt: s.clock } : ch,
    ),
  });
}
interface SshStep {
  run: Run;
  observedAt?: number;
  receipt?: SshExitReceipt;
  exhausted?: boolean;
}
export function inspectSshRecovery(s: Store, r: Run, now: number): SshStep {
  const v = r.supervision,
    current = v?.ssh;
  if (!v || !current) return { run: r };
  const o = inspectProviderObject(s, r),
    c = originalSshChannel(o, r);
  const receipt =
    c?.receipt &&
    sameSshIdentity(c, c.receipt) &&
    Number.isFinite(c.receipt.receivedAt) && c.receipt.receivedAt >= c.openedAt &&
    Number.isInteger(c.receipt.exitCode) &&
    c.receipt.exitCode >= 0 &&
    c.receipt.exitCode <= 255 &&
    o &&
    providerReachable(s, o)
      ? c.receipt
      : undefined;
  const readableAt =
    receipt && c
      ? Math.max(
          receipt.receivedAt,
          c.visibilitySetAt,
          s.managers.find((m) => m.id === r.resource.managerId)?.checkedAt ?? 0,
        )
      : Infinity;
  if (r.phase === "failed" && v.reason === "ssh_retries_exhausted") {
    if (!receipt || c?.visibleOn !== "late" || current.lateReceipt || readableAt > now)
      return { run: r };
    return {
      run: {
        ...r,
        supervision: {
          ...v,
          ssh: {
            ...current,
            lateReceipt: { exitCode: receipt.exitCode, observedAt: now, channelId: receipt.channelId },
          },
        },
      },
    };
  }
  if (r.phase !== "unknown" || current.nextAt === null) return { run: r };
  const previous = current.attempts.at(-1);
  let open: SshProbe, attempts: SshProbe[];
  if (previous?.outcome === "checking") {
    open = previous;
    attempts = current.attempts;
    if (now >= open.deadline) {
      // The request really existed, but no timely receipt was observed. Scheduled work during
      // a suspended tab is not a provider event: start the next backoff at this observation.
      const done: SshProbe = { ...open, outcome: "timedOut", finishedAt: now };
      const delay = sshBackoffMs[open.number];
      const ssh = {
        ...current,
        attempts: [...attempts.slice(0, -1), done],
        nextAt: delay === undefined ? null : now + delay,
      };
      return {
        run: { ...r, supervision: { ...v, ssh } },
        ...(delay === undefined && { exhausted: true, observedAt: now }),
      };
    }
  } else {
    if (now < current.nextAt) return { run: r };
    open = {
      number: current.attempts.length + 1,
      startedAt: now,
      deadline: now + sshProbeTimeoutMs,
      finishedAt: null,
      outcome: "checking",
    };
    attempts = [...current.attempts, open];
  }
  if (receipt && typeof c?.visibleOn === "number" && open.number >= c.visibleOn && readableAt <= now) {
    const found: SshProbe = { ...open, outcome: "found", finishedAt: now };
    const ssh = { ...current, nextAt: null, attempts: [...attempts.slice(0, -1), found] };
    return { run: { ...r, supervision: { ...v, ssh } }, receipt, observedAt: now };
  }
  if (attempts === current.attempts) return { run: r };
  return { run: { ...r, supervision: { ...v, ssh: { ...current, attempts, nextAt: open.deadline } } } };
}
