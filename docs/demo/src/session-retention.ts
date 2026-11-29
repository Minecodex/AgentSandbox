import type { Store, Run, Instance, Quantity } from "./model.ts";
import type { RejectedRequest } from "./admission.ts";
import type { ProviderObject } from "./provider-ledger.ts";
import {
  fileWriteVersion,
  filesForInstance,
  filesForTarget,
  workspaceText,
  notePath,
  revisionOf,
  type DirectoryCheckpoint,
} from "./workspace-source.ts";

export const sessionRetentionMs = 7 * 24 * 60 * 60 * 1000;
export interface RetentionWindow {
  lastActivityAt: number | null;
  expiresAt: number | null;
  active: boolean;
}
interface ClockEntry {
  project: string;
  session: string;
  lastActivityAt: number;
  active: boolean;
}
export interface NativeReservation {
  project: string;
  sandboxId: string;
  managerId: string;
  nodeId: string;
  sourceKey: string | null;
  externalId: string;
  size: Quantity;
  unconfirmedCommand: boolean;
}
const key = (project: string, id: string) => JSON.stringify([project, id]);
const validTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
function latest(...values: (number | undefined | null)[]) {
  let last = 0;
  for (const v of values) if (validTime(v)) last = Math.max(last, v);
  return last;
}
function activeRun(r: Run) {
  return r.phase === "running" || r.phase === "provisioning" || r.phase === "unknown";
}
function runActivity(r: Run) {
  const v = r.supervision,
    receipt = r.receipt;
  let at = latest(
    r.created,
    r.started,
    r.ended,
    r.confirmedAt,
    r.lastArrival,
    r.evidenceActivityAt,
    r.material?.verifiedAt,
    receipt?.objectCreatedAt,
    receipt?.readyAt,
    receipt?.recoveredAt,
    receipt?.releaseRequestedAt,
    receipt?.releasedAt,
    v?.cancelRequestedAt,
    v?.cancelConfirmedAt,
    v?.ssh?.lateReceipt?.observedAt,
  );
  for (const o of r.deliveries ?? [])
    at = Math.max(at, latest(o.stagedAt, o.readyAt, (o as { settledAt?: number }).settledAt));
  return at;
}
const cached = new WeakMap<Store, Map<string, ClockEntry>>();
function index(s: Store) {
  const known = cached.get(s);
  if (known) return known;
  const map = new Map<string, ClockEntry>();
  function add(project: string, session: string, at: number, active = false) {
    if (!session || !validTime(at)) return;
    const k = key(project, session),
      v = map.get(k);
    if (v) {
      v.lastActivityAt = Math.max(v.lastActivityAt, at);
      v.active ||= active;
    } else map.set(k, { project, session, lastActivityAt: at, active });
  }
  for (const session of s.sessions)
    if (validTime(session.lastActivityAt)) add(session.project, session.id, session.lastActivityAt);
  for (const r of s.runs) add(r.request.project, r.request.session, runActivity(r), activeRun(r));
  for (const w of s.queue ?? [])
    add(w.request.project, w.request.session, latest(w.created, w.finishedAt), w.state === "waiting");
  for (const r of s.rejections ?? []) add(r.project, r.session, r.at);
  cached.set(s, map);
  return map;
}
export function retentionWindow(s: Store, project: string, session: string): RetentionWindow {
  const v = session ? index(s).get(key(project, session)) : undefined;
  return v
    ? {
        lastActivityAt: v.lastActivityAt,
        expiresAt: v.lastActivityAt + sessionRetentionMs,
        active: v.active,
      }
    : { lastActivityAt: null, expiresAt: null, active: false };
}
export function sessionExpired(s: Store, project: string, session: string) {
  const w = retentionWindow(s, project, session);
  return !w.active && w.expiresAt !== null && s.clock >= w.expiresAt;
}
export function rejectionExpired(s: Store, r: RejectedRequest) {
  return r.session ? sessionExpired(s, r.project, r.session) : s.clock >= r.at + sessionRetentionMs;
}
function terminalAt(i: Instance) {
  return i.history?.at(-1)?.at ?? i.created;
}
function contributes(r: Run, i: Instance) {
  return (
    r.request.project === i.project &&
    (r.sandbox === i.id ||
      !!(i.workspaceSource?.targetKey && r.workspaceSource?.targetKey === i.workspaceSource.targetKey))
  );
}
export function snapshotSessions(s: Store, i: Instance, at = s.clock) {
  const ids = new Set<string>(i.historySession ? [i.historySession] : []);
  for (const r of s.runs) if (contributes(r, i) && r.created <= at) ids.add(r.request.session);
  return [...ids];
}
/** Remains in the capacity ledger only. It carries no historical request key, session, evidence or file content. */
function orphanReservation(s: Store, r: Run): NativeReservation | undefined {
  if (
    r.request.instance ||
    r.resource.origin !== "created" ||
    !(r.receipt?.release === "pending" || r.receipt?.release === "held")
  )
    return;
  const o = s.providerObjects?.find((x) => x.project === r.request.project && x.sandboxId === r.sandbox);
  const node = s.resources.find((n) => n.id === r.resource.id && n.managerId === r.resource.managerId);
  const matches =
    !!o &&
    o.creationKey === r.key &&
    o.managerId === r.resource.managerId &&
    o.nodeId === r.resource.id &&
    o.externalId === r.resource.externalId &&
    o.origin === "created" &&
    (!node || o.sourceKey === node.sourceKey);
  if (matches && o.state === "deleted") return;
  return {
    project: r.request.project,
    sandboxId: r.sandbox,
    managerId: r.resource.managerId,
    nodeId: r.resource.id,
    externalId: r.resource.externalId,
    sourceKey: node?.sourceKey ?? (matches ? o.sourceKey : null),
    size: { ...r.request.size },
    unconfirmedCommand: !matches || o.commands.some((c) => c.state === "running"),
  };
}
function scrubProvider(o: ProviderObject, ids: Set<string>): ProviderObject {
  const commands = o.commands.filter((c) => !ids.has(key(o.project, c.operationId)));
  const markers = o.markers.filter((id) => !ids.has(key(o.project, id)));
  const sshChannels = o.sshChannels?.filter((c) => !ids.has(key(o.project, c.operationId)));
  if (
    commands.length === o.commands.length &&
    markers.length === o.markers.length &&
    sshChannels?.length === o.sshChannels?.length
  )
    return o;
  return { ...o, commands, markers, ...(sshChannels && { sshChannels }) };
}
function changed<T>(after: T[], before: T[] | undefined) {
  return after.length !== (before?.length ?? 0) || after.some((v, i) => v !== before?.[i]);
}

/** Physical deletion and reference cleanup across a whole project/session. Reads never move the clock. */
export function pruneSessionHistory(s: Store): Store {
  const windows = index(s),
    expired = new Set<string>();
  for (const [id, w] of windows)
    if (!w.active && s.clock >= w.lastActivityAt + sessionRetentionMs) expired.add(id);
  const expiredSession = (p: string, id: string) => expired.has(key(p, id));
  const sessions = s.sessions.flatMap((record) => {
    const k = key(record.project, record.id),
      w = windows.get(k);
    if (!w || expired.has(k)) return [];
    const end = w.lastActivityAt + sessionRetentionMs;
    return [
      record.lastActivityAt === w.lastActivityAt && record.retentionExpiresAt === end
        ? record
        : { ...record, lastActivityAt: w.lastActivityAt, retentionExpiresAt: end },
    ];
  });
  const removed = s.runs.filter((r) => expiredSession(r.request.project, r.request.session));
  const goneIds = new Set(removed.map((r) => key(r.request.project, r.id)));
  const goneBoxes = new Set(removed.map((r) => key(r.request.project, r.sandbox)));
  const runs = removed.length
    ? s.runs.filter((r) => !goneIds.has(key(r.request.project, r.id)))
    : s.runs;
  const queue = (s.queue ?? []).filter((w) => !expiredSession(w.request.project, w.request.session));
  for (const w of s.queue ?? [])
    if (expiredSession(w.request.project, w.request.session)) goneIds.add(key(w.request.project, w.id));
  const rejections = (s.rejections ?? []).filter(
    (r) => !(r.session ? expiredSession(r.project, r.session) : s.clock >= r.at + sessionRetentionMs),
  );
  const survivingBoxes = new Set([
    ...runs.map((r) => key(r.request.project, r.sandbox)),
    ...queue.map((w) => key(w.request.project, w.sandbox)),
  ]);
  const goneTargets = new Map<string, string>();
  for (const r of removed)
    if (r.workspaceSource?.targetKey) goneTargets.set(r.workspaceSource.targetKey, r.request.project);

  const versions = new Map<string, [string, string]>();
  function checkpointVersion(project: string, sandbox: string, target?: string) {
    const previous = fileWriteVersion(s, project, sandbox, target);
    const next = goneIds.has(key(project, previous))
      ? "current-" + s.clock.toString(36) + "-" + s.serial.toString(36)
      : previous;
    versions.set(key(project, target ?? sandbox), [previous, next]);
    return next;
  }
  const directoryCheckpoints: DirectoryCheckpoint[] = [...(s.directoryCheckpoints ?? [])];
  for (const [targetKey, project] of goneTargets) {
    const cp: DirectoryCheckpoint = {
      targetKey,
      project,
      files: filesForTarget(s, project, targetKey),
      noteVersion: checkpointVersion(project, "", targetKey),
      absorbed: runs
        .filter(
          (r) =>
            r.phase === "succeeded" &&
            r.request.project === project &&
            r.workspaceSource?.targetKey === targetKey,
        )
        .map((r) => r.id),
    };
    const n = directoryCheckpoints.findIndex((x) => x.project === project && x.targetKey === targetKey);
    if (n === -1) directoryCheckpoints.push(cp);
    else directoryCheckpoints[n] = cp;
  }
  const snapshots = s.snapshots.filter((snap) => {
    const i = s.instances.find((v) => v.project === snap.project && v.id === snap.source);
    const owners = snap.historySessions ?? (i ? snapshotSessions(s, i, snap.created) : []);
    if (
      owners.some(
        (id) =>
          expiredSession(snap.project, id) ||
          (!windows.has(key(snap.project, id)) && s.clock >= snap.created + sessionRetentionMs),
      )
    )
      return false;
    return owners.length > 0 || s.clock < snap.created + sessionRetentionMs;
  });
  const keptSnaps = new Set(snapshots.map((x) => key(x.project, x.id)));
  const instances = s.instances.flatMap((i) => {
    if (i.release && [...i.release.affectedOperations,...i.release.cancelledQueue].some(id => goneIds.has(key(i.project,id))))
      i = {...i,release:{...i.release,
        affectedOperations:i.release.affectedOperations.filter(id => !goneIds.has(key(i.project,id))),
        cancelledQueue:i.release.cancelledQueue.filter(id => !goneIds.has(key(i.project,id)))}};
    const id = key(i.project, i.id);
    const touched =
      goneBoxes.has(id) ||
      !!(i.historySession && expiredSession(i.project, i.historySession)) ||
      !!(i.workspaceSource?.targetKey && goneTargets.has(i.workspaceSource.targetKey));
    // Older saved working-copy checkpoints predate the explicit ownership-free marker.
    const compacted =
      i.retentionHistoryExpired ||
      i.checkpointRuns !== undefined ||
      i.workspaceSource?.baselineId === "";
    if (
      i.phase === "terminated" &&
      !survivingBoxes.has(id) &&
      (touched || compacted || s.clock >= terminalAt(i) + sessionRetentionMs)
    ) {
      goneBoxes.add(id);
      return [];
    }
    const snapshotGone = !!i.sourceSnapshot && !keptSnaps.has(key(i.project, i.sourceSnapshot));
    if (!touched && !snapshotGone) return [i];
    const owner =
      i.historySession ??
      s.runs
        .filter((r) => r.request.project === i.project && r.sandbox === i.id)
        .reduce<
          Run | undefined
        >((first, r) => (!first || r.created < first.created ? r : first), undefined)?.request.session;
    const sourceExpired = owner
      ? expiredSession(i.project, owner)
      : s.clock >= i.created + sessionRetentionMs;
    const current = touched ? filesForInstance(s, i) : undefined;
    return [
      {
        ...i,
        ...(snapshotGone && { sourceSnapshot: "" }),
        ...(touched && {
          retentionHistoryExpired: true,
          ...(i.historySession &&
            expiredSession(i.project, i.historySession) && { historySession: undefined }),
          ...(i.workspaceSource &&
            sourceExpired && { workspaceSource: { ...i.workspaceSource, files: {}, baselineId: "" } }),
          baseNote: workspaceText(current!, notePath) ?? "",
          baseRevision: revisionOf(current!) ?? 0,
          ...(!i.workspaceSource?.targetKey && {
            initialFiles: current,
            checkpointNoteVersion: checkpointVersion(i.project, i.id),
            checkpointRuns: runs
              .filter((r) => r.phase === "succeeded" && contributes(r, i))
              .map((r) => r.id),
          }),
        }),
      },
    ];
  });
  const keptInstances = new Set(instances.map((i) => key(i.project, i.id)));
  const shellSessions = (s.shellSessions ?? []).filter(row => keptInstances.has(key(row.project, row.sandboxId)));
  const holds = [...(s.pendingNativeReleases ?? [])];
  for (const r of removed) {
    const hold = orphanReservation(s, r);
    if (hold && !holds.some((h) => h.project === hold.project && h.sandboxId === hold.sandboxId))
      holds.push(hold);
  }
  const providerObjects = (s.providerObjects ?? []).flatMap((o) => {
    const id = key(o.project, o.sandboxId);
    if (!goneBoxes.has(id) && !o.commands.some((c) => goneIds.has(key(o.project, c.operationId))))
      return [o];
    if (survivingBoxes.has(id) || keptInstances.has(id)) return [scrubProvider(o, goneIds)];
    const hold = holds.find((h) => h.project === o.project && h.sandboxId === o.sandboxId);
    if (hold) {
      const scrubbed = scrubProvider(o, goneIds);
      if (
        o.managerId !== hold.managerId ||
        o.nodeId !== hold.nodeId ||
        o.sourceKey !== hold.sourceKey ||
        o.externalId !== hold.externalId ||
        o.origin !== "created"
      )
        return [scrubbed];
      return [
        {
          ...scrubbed,
          creationKey: "",
          markers: [],
          commands: [],
          sshChannels: undefined,
          sshConnectionKey: undefined,
        },
      ];
    }
    return [];
  });
  const outputBlobs = (s.outputBlobs ?? []).filter((b) => !goneIds.has(key(b.project, b.operation)));
  const waits = queue.map((w) => {
    const blockedBy =
      w.blockedBy && goneIds.has(key(w.request.project, w.blockedBy)) ? null : w.blockedBy;
    let version = w.writeVersion;
    if (version && goneIds.has(key(w.request.project, version))) {
      const target = s.instances.find((i) => i.project === w.request.project && i.id === w.sandbox)
        ?.workspaceSource?.targetKey;
      const change = versions.get(key(w.request.project, target ?? w.sandbox));
      version = change && change[0] === version ? change[1] : "expired-version";
    }
    return blockedBy === w.blockedBy && version === w.writeVersion
      ? w
      : { ...w, blockedBy, ...(version !== undefined && { writeVersion: version }) };
  });
  if (
    !changed(sessions, s.sessions) &&
    !removed.length &&
    !changed(waits, s.queue) &&
    !changed(rejections, s.rejections) &&
    !changed(snapshots, s.snapshots) &&
    !changed(instances, s.instances) &&
    !changed(shellSessions, s.shellSessions) &&
    !changed(outputBlobs, s.outputBlobs) &&
    !changed(providerObjects, s.providerObjects) &&
    !changed(holds, s.pendingNativeReleases) &&
    !goneTargets.size
  )
    return s;
  return {
    ...s,
    ...(changed(sessions, s.sessions) && { sessions }),
    ...(removed.length && { runs }),
    ...(changed(instances, s.instances) && { instances }),
    ...(changed(shellSessions, s.shellSessions) && { shellSessions }),
    ...(changed(snapshots, s.snapshots) && { snapshots }),
    ...(changed(waits, s.queue) && { queue: waits }),
    ...(changed(rejections, s.rejections) && { rejections }),
    ...(changed(outputBlobs, s.outputBlobs) && { outputBlobs }),
    ...(changed(providerObjects, s.providerObjects) && { providerObjects }),
    ...(changed(holds, s.pendingNativeReleases) && { pendingNativeReleases: holds }),
    ...(goneTargets.size && { directoryCheckpoints }),
  };
}
