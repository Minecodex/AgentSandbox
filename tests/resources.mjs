// Local development/test limits. This group never includes persistent services.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

export const cargoJobs = 1;
export const resourceParent = "/oas-dev-budget";
export const imageBuilder = "oas-low-resource";
const sharedTaskLimit = 1536;
const rust = "rust:1.97.1-slim-bookworm";
const roles = {
  cluster: ["1.5", "3g", 1024],
  build: ["1.5", "3g", 512],
  api: ["0.75", "768m", 256],
  browser: ["1.5", "2g", 1024],
  db: ["0.5", "384m", 256],
  index: ["0.5", "256m", 128],
  hot: ["0.25", "64m", 128],
  objects: ["0.5", "256m", 256],
  web: ["0.25", "64m", 128],
};
export function resourceFlags(role) {
  const limits = roles[role];
  if (!limits) throw Error("Unknown resource budget role: " + role);
  const [cpu, memory, pids] = limits;
  return [
    "--cgroup-parent=" + resourceParent,
    "--cpus=" + cpu,
    "--memory=" + memory,
    "--memory-swap=" + memory,
    "--pids-limit=" + pids,
    "--label",
    "oas.resource-budget=bounded",
  ];
}
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();

// Linux's PID controller counts threads as well as processes. Preserve the
// counters, not just a later live count, because a crashed child frees its TIDs.
const runtimeScript = [
  "set -eu",
  "task_cgroup=$1",
  "task_peak=null",
  'if test -r "$task_cgroup/pids.peak"; then task_peak=$(cat "$task_cgroup/pids.peak"); fi',
  'task_current=$(cat "$task_cgroup/pids.current")',
  'task_limit=$(cat "$task_cgroup/pids.max")',
  'task_denied=$(awk \'$1=="max" {print $2}\' "$task_cgroup/pids.events")',
  'task_oom=$(awk \'$1=="oom_kill" {print $2}\' "$task_cgroup/memory.events")',
  "task_local=false",
  'if test -r "$task_cgroup/pids.events.local"; then task_local=true; fi',
  "task_mount_local=false",
  'if grep -q "cgroup2.*pids_localevents" /proc/mounts; then task_mount_local=true; fi',
  'task_inode=$(stat -c %i "$task_cgroup")',
  'printf \'{"current":%s,"limit":%s,"peak":%s,"denied":%s,"oom_kill":%s,"local_events":%s,"mount_local_events":%s,"cgroup_inode":"%s"}\\n\' "$task_current" "$task_limit" "$task_peak" "$task_denied" "$task_oom" "$task_local" "$task_mount_local" "$task_inode"',
].join("\n");
function runtimeRecord(raw) {
  const value = JSON.parse(raw);
  value.hierarchical_events =
    value.local_events === true && value.mount_local_events === false;
  return value;
}
export function readBrowserRuntime(name, run = docker) {
  return runtimeRecord(
    run(
      "exec",
      name,
      "sh",
      "-c",
      runtimeScript,
      "oas-budget",
      "/sys/fs/cgroup",
    ),
  );
}
export function readDevelopmentRuntime(run = docker) {
  return runtimeRecord(
    run(
      "run",
      "--rm",
      ...resourceFlags("hot"),
      "--read-only",
      "--network",
      "none",
      "--cgroupns=host",
      "--mount",
      "type=bind,source=/sys/fs/cgroup,target=/budget,readonly",
      "--entrypoint",
      "sh",
      rust,
      "-c",
      runtimeScript,
      "oas-budget",
      "/budget" + resourceParent,
    ),
  );
}
function validRuntime(value) {
  return (
    [value.current, value.limit, value.denied, value.oom_kill].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) && value.limit > 0
  );
}
export function verifyBrowserRuntime(value) {
  if (!validRuntime(value) || value.limit !== roles.browser[2])
    throw Error("Browser PID policy could not be verified");
  if (value.denied !== 0)
    throw Error("Firefox hit its task limit during acceptance");
  if (value.oom_kill !== 0)
    throw Error("Firefox hit its memory limit during acceptance");
}
export function recordBrowserRuntime(name, event, options = {}) {
  const value = (options.read || readBrowserRuntime)(name),
    file = options.file || process.env.OAS_RUNTIME_FILE;
  if (file)
    appendFileSync(
      file,
      JSON.stringify({
        suite: options.suite || process.env.OAS_RUNTIME_SUITE,
        container: name,
        event,
        observed_at: new Date().toISOString(),
        ...value,
      }) + "\n",
    );
  verifyBrowserRuntime(value);
  return value;
}
export async function withRuntimeVerification(work, verify, report = () => {}) {
  let failed = false,
    primary,
    value;
  try {
    value = await work();
  } catch (error) {
    failed = true;
    primary = error;
  }
  try {
    await verify();
  } catch (error) {
    if (!failed) {
      failed = true;
      primary = error;
    } else
      try {
        report(error);
      } catch {} // A reporting failure cannot erase the first error.
  }
  if (failed) throw primary;
  return value;
}
export function verifyDevelopmentRuntime(before, after) {
  if (
    !validRuntime(before) ||
    !validRuntime(after) ||
    before.limit !== sharedTaskLimit ||
    after.limit !== sharedTaskLimit
  )
    throw Error("Shared PID policy could not be verified");
  if (
    before.hierarchical_events !== after.hierarchical_events ||
    before.cgroup_inode !== after.cgroup_inode
  )
    throw Error("Shared PID counter mode or cgroup changed during acceptance");
  if (after.denied !== before.denied)
    throw Error("A development service hit its task limit during acceptance");
  if (after.oom_kill !== before.oom_kill)
    throw Error("A development service hit its memory limit during acceptance");
}

export function verifyBuildContainer(name) {
  const item = JSON.parse(docker("inspect", name))[0],
    h = item.HostConfig;
  if (
    h.CgroupParent !== resourceParent ||
    h.NanoCpus <= 0 ||
    h.NanoCpus > 1500000000 ||
    h.Memory <= 0 ||
    h.Memory > 3 * 1024 ** 3 ||
    h.MemorySwap !== h.Memory
  )
    throw Error(
      "Build container is missing the bounded CPU/memory/swap policy: " + name,
    );
  const fs = docker(
    "exec",
    name,
    "stat",
    "-f",
    "-c",
    "%T",
    "/work/target/linux",
  );
  if (["9p", "drvfs", "fuseblk"].includes(fs))
    throw Error(
      "Build artifacts must use a Linux cache volume so disk limits can be enforced",
    );
  if (
    item.Mounts.some((m) => m.Destination === "/previous-target") &&
    spawnSync(
      "docker",
      ["exec", name, "test", "-e", "/work/target/linux/.oas-import-complete"],
      { stdio: "ignore" },
    ).status !== 0
  )
    throw Error(
      "The throttled cache import has not finished; wait before compiling",
    );
}

export function configureResourceGroup() {
  // /etc/hosts is a file on Docker's data disk, even when / is overlayfs.
  const raw = docker(
    "run",
    "--rm",
    "--read-only",
    "--network",
    "none",
    "--cpus=0.25",
    "--memory=64m",
    "--memory-swap=64m",
    "--entrypoint",
    "stat",
    rust,
    "-c",
    "%d",
    "/etc/hosts",
  );
  const dev = BigInt(raw),
    major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn),
    minor = (dev & 0xffn) | ((dev >> 12n) & ~0xffn);
  const device = major + ":" + minor;
  const script = [
    "set -eu",
    "mkdir -p /budget" + resourceParent,
    "test -f /budget" + resourceParent + "/io.max",
    'printf "200000 100000\\n" > /budget' + resourceParent + "/cpu.max",
    'printf "4294967296\\n" > /budget' + resourceParent + "/memory.max",
    'printf "0\\n" > /budget' + resourceParent + "/memory.swap.max",
    'printf "' +
      sharedTaskLimit +
      '\\n" > /budget' +
      resourceParent +
      "/pids.max",
    'printf "' +
      device +
      ' rbps=41943040 wbps=20971520 riops=1000 wiops=1000\\n" > /budget' +
      resourceParent +
      "/io.max",
    'printf "+cpu +memory +io +pids\\n" > /budget' +
      resourceParent +
      "/cgroup.subtree_control",
    "cat /budget" +
      resourceParent +
      "/cpu.max /budget" +
      resourceParent +
      "/memory.max /budget" +
      resourceParent +
      "/memory.swap.max /budget" +
      resourceParent +
      "/io.max",
  ].join("\n");
  const evidence = docker(
    "run",
    "--rm",
    "--privileged",
    "--read-only",
    "--network",
    "none",
    "--cgroupns=host",
    "--cpus=0.25",
    "--memory=64m",
    "--memory-swap=64m",
    "--mount",
    "type=bind,source=/sys/fs/cgroup,target=/budget",
    "--entrypoint",
    "sh",
    rust,
    "-c",
    script,
  );
  if (
    !evidence.includes("rbps=41943040 wbps=20971520") ||
    !evidence.includes("4294967296")
  )
    throw Error("Disk/memory resource policy was not applied");
  const runtime = readDevelopmentRuntime();
  verifyDevelopmentRuntime(runtime, runtime);
  return {
    parent: resourceParent,
    device,
    cpu: 2,
    memory_gib: 4,
    swap: false,
    read_mib_s: 40,
    write_mib_s: 20,
    iops_each: 1000,
    evidence,
    runtime,
  };
}

export function ensureImageBuilder(run = docker) {
  let exists = true;
  try {
    run("buildx", "inspect", imageBuilder);
  } catch {
    exists = false;
  }
  if (!exists) {
    run(
      "buildx",
      "create",
      "--name",
      imageBuilder,
      "--driver",
      "docker-container",
      "--buildkitd-config",
      resolve("tests/buildkitd.toml"),
      "--driver-opt",
      "cpu-quota=150000,cpu-period=100000,memory=3g,memory-swap=3g,cgroup-parent=" +
        resourceParent +
        ",default-load=true,restart-policy=no",
    );
  }
  // Bootstrap separately; never select or reconfigure the user's default builder.
  let ready = "";
  // Docker Desktop can finish bootstrapping after the first inspect has already
  // captured a stale daemon timeout. Reinspect the same bounded builder only.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      ready = run("buildx", "inspect", imageBuilder, "--bootstrap");
    } catch (error) {
      if (attempt === 2) throw error;
    }
    if (/Status:\s+running/.test(ready)) break;
    if (attempt < 2)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  process.stdout.write(ready);
  if (!/Status:\s+running/.test(ready))
    throw Error("The bounded BuildKit worker is not ready");
  const h = JSON.parse(
    run("inspect", "buildx_buildkit_" + imageBuilder + "0"),
  )[0].HostConfig;
  if (
    h.CgroupParent !== resourceParent ||
    h.MemorySwap !== h.Memory ||
    h.Memory <= 0 ||
    h.Memory > 3 * 1024 ** 3 ||
    h.CpuQuota <= 0 ||
    h.CpuPeriod <= 0 ||
    h.CpuQuota / h.CpuPeriod > 1.5
  )
    throw Error("Image builder is not subject to the resource policy");
}
