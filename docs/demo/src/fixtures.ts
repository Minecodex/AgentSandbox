import {
  advance,
  captureProfile,
  defaultRequest,
  sample,
  simulatedMeasuredCapacity,
  submit,
} from "./model.ts";
import type { Backend, Blueprint, Resource, Scenario, Store } from "./model.ts";
import { submitPlatformRequest } from "./admission.ts";
import { pruneSessionHistory } from "./session-retention.ts";
import { createInstance, projectDefaults, saveSnapshot } from "./control.ts";
import { managerForProfile, sampleInfrastructure } from "./infrastructure-fixtures.ts";
import { baseDefaults, isAttached, sourceIdentity, connectionDefaults } from "./infrastructure.ts";
import type { Manager } from "./infrastructure.ts";

export function catalog(clock: number) {
  const projects = [
    {
      ...projectDefaults("atlas-search", clock),
      name: "Atlas Search",
      managerIds: ["docker", "kubernetes", "firecracker", "windows", "local", "ssh", "docker-ci"].map(
        (k) => "mgr-core-" + k,
      ),
      defaults: {
        ...baseDefaults(),
        managerId: "mgr-core-docker",
        sshHost: "build-07.example.invalid",
        sshCredentialRef: "vault/atlas/ssh",
        sshTrustRef: "trust/atlas/hosts",
      },
      owner: "Search Platform",
      description: "网页检索与证据回放",
    },
    {
      ...projectDefaults("agent-lab", clock),
      name: "Agent Lab",
      managerIds: ["mgr-lab-docker", "mgr-lab-ssh", "mgr-core-docker-ci"],
      defaults: {
        ...baseDefaults(),
        managerId: "mgr-lab-docker",
        sshHost: "lab.example.invalid",
        sshCredentialRef: "vault/lab/ssh",
        sshTrustRef: "trust/lab/hosts",
      },
      owner: "Developer Tools",
      description: "沙箱集成与 SDK 验证",
      parallel: 3,
      limit: { cpu: 12, memory: 32, disk: 120 },
    },
    {
      ...projectDefaults("release-qa", clock),
      name: "Release QA",
      managerIds: ["mgr-core-docker-release"],
      defaults: { ...baseDefaults(), managerId: "mgr-core-docker-release" },
      owner: "Release Engineering",
      description: "发布候选版本验证",
      enabled: false,
      parallel: 2,
      limit: { cpu: 8, memory: 16, disk: 96 },
    },
  ];
  const templates: Blueprint[] = [];
  for (const p of projects) {
    const examples: Array<[string, Backend, string, number[]]> =
      p.id === "atlas-search"
        ? [
            ["python-workbench", "docker", "python:3.12-slim", [8000]],
            ["linux-microvm", "firecracker", "registry.example.invalid/linux-tools:1", [8080]],
            ["node-ci", "kubernetes", "node:22-alpine", [3000]],
            ["isolated-python", "gvisor", "python:3.12-slim", []],
            ["kata-build", "kata", "debian:bookworm-slim", []],
            ["windows-dev", "windows", "dockurr/windows:latest", [8080]],
          ]
        : [["python-workbench", "docker", "python:3.12-slim", []]];
    for (const [name, backend, image, ports] of examples) {
      templates.push({
        id: "tpl-" + p.id + "-" + backend,
        project: p.id,
        name,
        backend,
        image,
        revision: 1,
        size: backend === "windows" ? { cpu: 2, memory: 4, disk: 64 } : { cpu: 1, memory: 2, disk: 4 },
        ttl: 45,
        hosts: ["fixtures.example.invalid"],
        ports,
        created: clock - 3600_000,
      });
    }
  }
  return { projects, templates };
}

function node(
  id: string,
  backend: Backend,
  address: string,
  manager: Manager,
  at: number,
  n: number,
  profiles: Backend[] = backend === "gvisor" || backend === "kata" ? ["kubernetes", backend] : [backend],
): Resource {
  const collector = backend === "ssh" && !id.startsWith("ssh-metrics") ? "ssh" : "runner";
  const seen = at - (n + 1) * 1100;
  const capacity = {
    cpu: [8, 16, 8, 4][n % 4],
    memory: [24, 32, 16, 8][n % 4],
    disk: [160, 240, 100, 64][n % 4],
  };
  return {
    id: "res-" + id,
    name: id,
    backend,
    address,
    sourceKey: sourceIdentity(manager),
    profiles,
    managerId: manager.id,
    managerRevision: 1,
    collector,
    capture: captureProfile(backend),
    admitted: true,
    seen,
    capacity,
    measuredCapacity: collector === "ssh" ? null : simulatedMeasuredCapacity(capacity),
    samples:
      collector === "ssh"
        ? []
        : Array.from({ length: 31 }, (_, i) => sample(i + n * 3, seen - (30 - i) * 60_000)),
  };
}
export function initialStore(): Store {
  const clock = Date.now();
  const infra = sampleInfrastructure(clock - 3500_000);
  const inventory: Array<[string, Backend, string, string, Backend[]?]> = [
    ["docker-build-01", "docker", "docker-desktop.local", "core"],
    ["k8s-worker-02", "kubernetes", "dev-cluster/workers", "core", ["kubernetes", "kata"]],
    ["fc-linux-01", "firecracker", "kvm-pool-a/zone-1", "core"],
    ["ssh-builder-07", "ssh", "build-07.example.invalid", "core"],
    ["gvisor-ci-01", "gvisor", "dev-cluster/runsc", "core"],
    ["windows-dev-01", "windows", "win-pool/desktop-01", "core"],
    ["kata-worker-03", "kata", "dev-cluster/kata-qemu", "core"],
    ["local-runner-01", "local", "developer-workstation.local", "core"],
    ["lab-docker-01", "docker", "lab-engine.local", "lab"],
    ["lab-ssh-01", "ssh", "lab.example.invalid", "lab"],
    ["ssh-metrics-02", "ssh", "runner-02.example.invalid", "core"],
    ["docker-build-02", "docker", "ci.example.invalid", "mgr-core-docker-ci"],
    ["qa-linux-01", "docker", "release.example.invalid", "mgr-core-docker-release"],
  ];
  const resources = inventory.map(([id, backend, address, scope, profiles], i) =>
    node(
      id,
      backend,
      address,
      infra.managers.find(
        (m) => m.id === (scope.startsWith("mgr-") ? scope : managerForProfile(scope, backend)),
      )!,
      clock,
      i,
      profiles,
    ),
  );
  resources[6].seen = clock - 8 * 60000;
  resources[6].samples = resources[6].samples.map((s) => ({ ...s, at: s.at - 8 * 60000 }));
  let store: Store = {
    version: 4,
    clock: clock - 95_000,
    serial: 100,
    resources,
    runs: [],
    providerObjects: [],
    instances: [],
    snapshots: [],
    ...catalog(clock - 3600_000),
    ...infra,
    sessions: [],
  };
  const historyWall = store.clock;
  const history: Array<[number, Scenario, string]> = [
    [4, "normal", "release-check"],
    [2, "gap", "fixture-review"],
    [3, "disconnect", "remote-build"],
    [1, "failure", "release-check"],
    [0, "normal", "fixture-review"],
    [8, "normal", "lab-review"],
  ];
  for (const [index, scenario, session] of history) {
    const r = resources[index];
    const req = {
      ...defaultRequest(index === 8 ? "agent-lab" : "atlas-search", r),
      session: {
        "fixture-review": "sess-7cf2a0",
        "release-check": "sess-282c6d",
        "remote-build": "sess-b813e2",
        "lab-review": "sess-ab81da",
      }[session]!,
      sessionLabels:
        session === "remote-build"
          ? []
          : [
              {
                key: "title",
                value:
                  session === "fixture-review"
                    ? "夹具核验"
                    : session === "release-check"
                      ? "发布复查"
                      : "实验室检查",
              },
              { key: "team", value: index === 8 ? "lab" : "search" },
            ],
      labels: [{ key: "stage", value: index === 1 ? "connectivity" : index === 4 ? "inspect" : "sync" }],
      scenario,
      task: index === 1 ? ("probe" as const) : index === 4 ? ("inspect" as const) : ("fixture" as const),
    };
    store = submit(store, req, "seed-" + index, historyWall).store;
  }
  // The fixture checks use distinct workspaces and overlap in this session.
  store = advance(store, historyWall + 5000);
  const project = store.projects.find((p) => p.id === "atlas-search")!;
  store = submitPlatformRequest(
    { ...store, clock: store.clock + 750 },
    {
      ...defaultRequest(project.id, resources[3]),
      credential: project.keys[0].id,
      session: "sess-7cf2a0",
      labels: [{ key: "stage", value: "check" }],
      task: "append",
      requiredEvidence: ["workspace_diff"],
    },
    "fixture-review/remote-check",
    undefined,
    5000,
  ).store;
  return seedWorkspaces({ ...store, clock, lastTickWall: clock });
}
function seedWorkspaces(initial: Store) {
  let store = initial;
  const workspace = createInstance(store, {
    project: "atlas-search",
    templateId: "tpl-atlas-search-docker",
    target: "res-docker-build-01",
    name: "parser-workbench",
    ttl: 45,
  });
  store = workspace.store;
  const vm = createInstance(store, {
    project: "atlas-search",
    templateId: "tpl-atlas-search-firecracker",
    managerId: "mgr-core-firecracker",
    name: "linux-fixture-vm",
    ttl: 60,
  });
  store = vm.store;
  if (workspace.id) store = saveSnapshot(store, "atlas-search", workspace.id, "parser-baseline").store;
  return store;
}

export function restoreStore(raw: string | null): Store {
  if (!raw) return initialStore();
  try {
    let old = JSON.parse(raw);
    if (
      (old?.version === 1 || old?.version === 2) &&
      Array.isArray(old.resources) &&
      Array.isArray(old.runs) &&
      Number.isFinite(old.clock)
    ) {
      const infra = sampleInfrastructure(old.clock);
      const nodes = old.resources.map(({ project, ...r }: Resource & { project?: string }) => {
        const clusterId = project === "agent-lab" ? "lab" : "core";
        const managerId = managerForProfile(clusterId, r.backend);
        if (!infra.managers.some((m) => m.id === managerId)) {
          const kind = r.backend === "kata" || r.backend === "gvisor" ? "kubernetes" : r.backend;
          infra.managers.push({
            id: managerId,
            name: kind + " · " + clusterId,
            clusterId,
            kind,
            config: connectionDefaults(kind),
            revision: 1,
            verifiedRevision: null,
            state: "draft",
            checkedAt: null,
            profiles: [],
            detail: null,
          });
        }
        return { ...r, managerId, managerRevision: 1 };
      });
      const available = catalog(old.clock);
      const binding = (id: string) => {
        const node = nodes.find((n: Resource) => n.id === id),
          manager = infra.managers.find((m) => m.id === node?.managerId);
        return {
          managerId: manager?.id ?? "",
          managerRevision: node?.managerRevision ?? 0,
          clusterId: manager?.clusterId ?? "",
        };
      };
      const runs = old.runs.map((run: Store["runs"][number]) => ({
        ...run,
        resource: { ...run.resource, ...binding(run.resource.id) },
        labels: [],
        sessionLabels: [],
      }));
      const sessions: Store["sessions"] = [];
      for (const run of runs)
        if (!sessions.some((v) => v.id === run.request.session && v.project === run.request.project))
          sessions.push({ id: run.request.session, project: run.request.project, labels: [] });
      old = {
        ...available,
        ...old,
        ...infra,
        version: 3,
        resources: nodes,
        runs,
        sessions,
        instances: (old.instances ?? []).map((i: Store["instances"][number]) => ({
          ...i,
          ...binding(i.resourceId),
        })),
        snapshots: old.snapshots ?? [],
      };
    }
    if (
      old?.version === 4 &&
      [
        old.projects,
        old.managers,
        old.clusters,
        old.resources,
        old.instances,
        old.snapshots,
        old.templates,
        old.sessions,
        old.runs,
      ].every(Array.isArray) &&
      old.projects.length &&
      old.clusters.length
    )
      return pruneSessionHistory(old);
    if (
      old?.version !== 3 ||
      !Array.isArray(old.projects) ||
      !old.projects.length ||
      !Array.isArray(old.managers) ||
      !Array.isArray(old.resources)
    )
      return initialStore();
    // Pool grants cannot prove authority over an entire manager. Keep history and require a fresh manager grant.
    const { pools: legacyPools, ...base } = old;
    const s: Store = {
      ...base,
      version: 4,
      projects: old.projects.map(({ poolIds, ...p }: { poolIds: string[]; id: string }) => ({
        ...p,
        managerIds: [],
        defaults: baseDefaults(),
      })),
      resources: old.resources.map(({ poolId, ...r }: Resource & { poolId: string }) => {
        const m: Manager | undefined = old.managers.find((v: Manager) => v.id === r.managerId);
        return { ...r, sourceKey: m ? sourceIdentity(m) : "", profiles: [r.backend] };
      }),
    };
    type LegacyBinding = {
      id: string;
      backend: Backend;
      managerId: string;
      managerRevision?: number;
      clusterId: string;
      poolId?: string;
    };
    function historical(r: LegacyBinding) {
      const m = s.managers.find((v) => v.id === r.managerId);
      return {
        managerId: r.managerId,
        managerName: m?.name ?? r.managerId,
        managerRevision: r.managerRevision ?? 0,
        clusterId: r.clusterId,
        externalId: "",
        namespace: "",
        warmPoolRef: "",
        origin: isAttached(r.backend) ? ("attached" as const) : ("created" as const),
      };
    }
    s.instances = old.instances.map(
      ({ poolId, ...i }: Store["instances"][number] & { poolId: string }) => ({
        ...i,
        ...historical(i),
      }),
    );
    s.snapshots = old.snapshots.map((snap: Store["snapshots"][number]) => {
      const tpl = s.templates.find((t) => t.id === snap.templateId);
      return { ...snap, backend: tpl?.backend ?? "docker", image: tpl?.image ?? "" };
    });
    s.runs = old.runs.map((run: Store["runs"][number]) => {
      const instance = s.instances.find((i) => i.id === run.request.instance);
      const { poolId, ...r } = run.resource as typeof run.resource & { poolId?: string };
      const { poolId: oldPool, ...q } = run.request as typeof run.request & { poolId?: string };
      return {
        ...run,
        request: q,
        resource: { ...r, ...historical(r), externalId: instance?.externalId ?? "" },
        image: instance?.image ?? "",
        expires: instance?.expires ?? run.created,
      };
    });
    return pruneSessionHistory(s);
  } catch {
    return initialStore();
  }
}
