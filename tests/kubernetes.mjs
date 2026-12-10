import { boundedGo } from "./toolchain.mjs";
import { spawnSync, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { resolve, delimiter } from "node:path";
import { randomBytes } from "node:crypto";
import { configureResourceGroup, resourceFlags } from "./resources.mjs";
const root = process.cwd(),
  dir = resolve("artifacts/kube"),
  tools = resolve("artifacts/native-tools"),
  shim = resolve(tools, "shim");
for (const path of [dir, tools, shim]) mkdirSync(path, { recursive: true });
const images = JSON.parse(readFileSync("artifacts/images.json"));
const opts = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
const raw = (cmd, args, more = {}) =>
    execFileSync(cmd, args, { ...opts, ...more }).trim(),
  docker = (...args) => raw("docker", args);
const log = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { stdio: "inherit", ...options });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const name = "asb-kube-" + randomBytes(4).toString("hex"),
  node = name + "-control-plane",
  network = name + "-net";
const tag = "kindest/node:v1.36.1",
  base = images.guest,
  rust = "rust:1.97.1-slim-bookworm",
  ns = "asb-acceptance";
const cleanupImages = [tag, base].filter(
  (x) =>
    spawnSync("docker", ["image", "inspect", x], { stdio: "ignore" }).status,
);
const win = process.platform === "win32",
  ext = win ? ".exe" : "",
  kind = resolve(tools, "kind" + ext),
  real = win
    ? raw("where.exe", ["docker.exe"]).split(/\r?\n/)[0]
    : raw("sh", ["-c", "command -v docker"]);
const kc = resolve(dir, "admin.yaml"),
  env = {
    ...process.env,
    PATH: shim + delimiter + process.env.PATH,
    ASB_REAL_DOCKER: real,
    ASB_KIND_BUDGET_FLAGS: resourceFlags("cluster").join("\n"),
    KUBECONFIG: kc,
    KIND_EXPERIMENTAL_DOCKER_NETWORK: network,
  };
if (win) {
  delete env.Path;
  env.Path = env.PATH;
}
const k = (...args) => raw("kubectl", ["--kubeconfig", kc, ...args]);
const safe = (program, argv, options = {}) =>
  spawnSync(program, argv, { stdio: "ignore", timeout: 90000, ...options });
const role = (...args) =>
  docker(
    "run",
    "--rm",
    ...resourceFlags("api"),
    "--network",
    network,
    "-v",
    root + ":/repo:ro",
    "-v",
    dir + ":/kube",
    "-v",
    tools + ":/tools:ro",
    "-v",
    "agentsandbox-cargo-linux:/target:ro",
    "-e",
    "KUBECONFIG=/kube/internal.yaml",
    "-e",
    "PATH=/tools:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    rust,
    ...args,
  );
function ctl(action) {
  return role(
    "/target/debug/agentsandboxctl",
    "--config",
    "/kube/install.yaml",
    action,
  );
}
async function importPlatformImage(image, node) {
  const saved = spawn(
    real,
    ["image", "save", "--platform", "linux/amd64", image],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const imported = spawn(
    real,
    [
      "exec",
      "-i",
      node,
      "ctr",
      "-n",
      "k8s.io",
      "images",
      "import",
      "--platform",
      "linux/amd64",
      "--snapshotter=overlayfs",
      "-",
    ],
    { stdio: ["pipe", "inherit", "inherit"] },
  );
  saved.stdout.pipe(imported.stdin);
  imported.stdin.on("error", () => {});
  const exit = (child) =>
    new Promise((ok, fail) => {
      child.on("error", fail);
      child.on("exit", (code) =>
        code === 0
          ? ok()
          : fail(Error("Image transfer failed: " + image + " (" + code + ")")),
      );
    });
  await Promise.all([exit(saved), exit(imported)]);
}
let created = false;
let forwarded;
async function eventually(check, ms = 30000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch {}
    await sleep(200);
  }
  throw Error("Installed control plane did not reach its expected state");
}
async function forwardService(kubeconfig, namespace, publicPort = "") {
  forwarded = spawn(
    "kubectl",
    [
      "--kubeconfig",
      kubeconfig,
      "-n",
      namespace,
      "port-forward",
      "service/asb-api",
      publicPort + ":8080",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Service port-forward timed out")),
      20000,
    );
    let text = "";
    forwarded.stdout.on("data", (chunk) => {
      text += chunk.toString();
      const match = text.match(/Forwarding from 127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + match[1]);
      }
    });
    forwarded.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    forwarded.on("exit", (code) => {
      clearTimeout(timer);
      reject(Error("Service port-forward exited " + code));
    });
  });
}
try {
  configureResourceGroup();
  log("python", ["tests/kind-tools.py", tools]);
  const shimFile = resolve(shim, "docker" + ext);
  if (!existsSync(shimFile))
    boundedGo(
      [
        "build",
        "-p=1",
        "-trimpath",
        "-o",
        "/work/artifacts/native-tools/shim/docker" + ext,
        "/work/tests/kind-shim/main.go",
      ],
      { env: { GOOS: win ? "windows" : "linux", GOARCH: "amd64" } },
    );
  docker(
    "network",
    "create",
    "--label",
    "agentsandbox.acceptance=" + name,
    network,
  );
  writeFileSync(
    resolve(dir, "kind.yaml"),
    "kind: Cluster\napiVersion: kind.x-k8s.io/v1alpha4\nnodes:\n  - role: control-plane\n",
  );
  created = true;
  log(
    kind,
    [
      "create",
      "cluster",
      "--name",
      name,
      "--image",
      tag,
      "--config",
      resolve(dir, "kind.yaml"),
      "--kubeconfig",
      kc,
      "--wait",
      "180s",
    ],
    { env },
  );
  const budget = JSON.parse(docker("inspect", node))[0].HostConfig;
  if (
    budget.CgroupParent !== "/oas-dev-budget" ||
    budget.Memory <= 0 ||
    budget.Memory > 3 * 1024 ** 3 ||
    budget.MemorySwap !== budget.Memory ||
    budget.NanoCpus > 1.5e9
  )
    throw Error("kind node not bounded by the test budget");
  const kube = raw("docker", ["exec", node, "sh", "-c", "command -v kubectl"]);
  docker("cp", "-L", node + ":" + kube, resolve(tools, "kubectl"));
  if (!existsSync(resolve(tools, "helm"))) {
    const { copyFileSync } = await import("node:fs");
    copyFileSync(resolve(tools, "helm-linux"), resolve(tools, "helm"));
  }
  if (!win) {
    chmodSync(resolve(tools, "kubectl"), 0o755);
    chmodSync(resolve(tools, "helm"), 0o755);
  }
  writeFileSync(
    resolve(dir, "internal.yaml"),
    readFileSync(kc, "utf8").replace(
      /server: https:\/\/[^\s]+/,
      "server: https://" + node + ":6443",
    ),
  );
  if (
    spawnSync("docker", ["image", "inspect", base], { stdio: "ignore" }).status
  )
    docker("pull", base);
  for (const img of [
    images.server,
    images.guest,
    "postgres:18.6-alpine",
    "chrislusf/seaweedfs:4.53",
  ])
    await importPlatformImage(img, node);

  const image = images.server.split(":");
  writeFileSync(
    resolve(dir, "values.yaml"),
    "image:\n  repository: " +
      image[0] +
      "\n  tag: " +
      image[1] +
      "\n  pullPolicy: Never\n",
  );
  writeFileSync(
    resolve(dir, "install.yaml"),
    "release: asb\nnamespace: " +
      ns +
      "\nchart: /repo/deploy/helm/agentsandbox\nvalues: /kube/values.yaml\ntimeout: 6m\n",
  );
  console.log(ctl("preflight"));
  const plan = ctl("plan");
  if (!plan.includes("Deployment") || plan.includes("PRIVATE KEY-----"))
    throw Error("invalid installation plan");
  console.log(ctl("install"));
  console.log(ctl("verify"));
  console.log("Helm status:", JSON.parse(ctl("status")).info.status);
  const pv = k(
    "-n",
    ns,
    "get",
    "pvc",
    "asb-postgres",
    "-o",
    "jsonpath={.spec.volumeName}",
  );
  // The native Runner uses a namespace-scoped identity and the freshly installed control plane.
  k("create", "namespace", "workloads");
  k("apply", "-f", resolve("deploy/examples/kubernetes-runner-rbac.yaml"));
  const scoped = JSON.parse(
    k("config", "view", "--minify", "--raw", "-o", "json"),
  );
  scoped.clusters[0].cluster.server = "https://" + node + ":6443";
  scoped.users = [
    {
      name: "workload-runner",
      user: {
        token: k(
          "-n",
          "workloads",
          "create",
          "token",
          "agentsandbox-runner",
          "--duration=20m",
        ),
      },
    },
  ];
  scoped.contexts[0].context.user = "workload-runner";
  scoped.contexts[0].context.namespace = "workloads";
  writeFileSync(resolve(dir, "workload.yaml"), JSON.stringify(scoped));
  if (
    spawnSync(
      "kubectl",
      [
        "--kubeconfig",
        kc,
        "auth",
        "can-i",
        "delete",
        "namespaces",
        "--as=system:serviceaccount:workloads:agentsandbox-runner",
      ],
      { stdio: "ignore" },
    ).status === 0
  )
    throw Error("Workload runner has excessive cluster permissions");

  // Expose the installed Service from within this disposable kind node for the native Runner.
  const installedUrl = await forwardService(kc, ns);
  const installedAdmin = ctl("admin-token");
  const installedApi = async (path, method = "GET", body) => {
    const response = await fetch(installedUrl + "/api/v1" + path, {
      method,
      headers: {
        Authorization: "Bearer " + installedAdmin,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw Error(
        "Installed API " + response.status + " " + (await response.text()),
      );
    return response.json();
  };
  const certDir = resolve(dir, "installed-pki");
  mkdirSync(certDir, { recursive: true });
  // Issue a real leaf from the issuer installed by this Chart.
  const crypto = role(
    "/target/debug/agentsandboxctl",
    "--config",
    "/kube/install.yaml",
    "admin-token",
  );
  if (crypto !== installedAdmin)
    throw Error("Administrator credential changed unexpectedly");
  const issuer = JSON.parse(
    k("-n", ns, "get", "secret", "asb-issuer", "-o", "json"),
  ).data;
  for (const file of ["ca.crt", "ca.key"])
    writeFileSync(resolve(certDir, file), Buffer.from(issuer[file], "base64"));
  log("python", ["tests/runner_certificate.py", certDir, "installed-kube"]);
  const fingerprint = readFileSync(
    resolve(certDir, "runner.fingerprint"),
    "utf8",
  );
  await installedApi("/admin/managers", "POST", {
    id: "installed-kube",
    name: "Installed Kubernetes",
    kind: "kubernetes",
    fingerprint,
  });
  await installedApi("/admin/projects", "POST", {
    id: "installed",
    name: "Installed project",
    config: {
      manager_ids: ["installed-kube"],
      default_manager_id: "installed-kube",
      parallel: 4,
    },
  });
  const projectKey = (
    await installedApi("/admin/projects/installed/keys", "POST", {})
  ).token;
  const nodeIp = JSON.parse(docker("inspect", node))[0].NetworkSettings
    .Networks[network].IPAddress;
  const serverName = "asb-api." + ns + ".svc";
  const serviceIp = k(
    "-n",
    ns,
    "get",
    "service",
    "asb-api",
    "-o",
    "jsonpath={.spec.clusterIP}",
  );
  writeFileSync(
    resolve(dir, "runner-hosts"),
    "127.0.0.1 localhost\n" +
      serviceIp +
      " " +
      serverName +
      "\n" +
      nodeIp +
      " " +
      node +
      "\n",
  );
  writeFileSync(
    resolve(dir, "installed-runner.json"),
    JSON.stringify({
      id: "installed-kube",
      kind: "kubernetes",
      control_url: "https://" + serverName + ":8443",
      ca_file: "/kube/installed-pki/ca.crt",
      cert_file: "/kube/installed-pki/runner.crt",
      key_file: "/kube/installed-pki/runner.key",
      state_dir: "/state",
      guest_binary: "/target/debug/agentsandbox-guest",
      capacity_key: name,
      capacity: { cpu: 1, memory_gib: 1, disk_gib: 4 },
      options: {
        namespace: "workloads",
        kubectl: "/tools/kubectl",
        kubeconfig: "/kube/workload.yaml",
        guest_image: images.guest,
      },
    }),
  );
  docker(
    "run",
    "-d",
    "--name",
    name + "-runner",
    "--label",
    "agentsandbox.acceptance=" + name,
    ...resourceFlags("api"),
    "--network",
    "container:" + node,
    "-v",
    resolve(dir, "runner-hosts") + ":/etc/hosts:ro",
    "-v",
    resolve(dir, "installed-runner.json") + ":/kube/installed-runner.json:ro",
    "-v",
    resolve(dir, "workload.yaml") + ":/kube/workload.yaml:ro",
    "-v",
    certDir + ":/kube/installed-pki:ro",
    "-v",
    tools + ":/tools:ro",
    "-v",
    "agentsandbox-cargo-linux:/target:ro",
    rust,
    "/target/debug/agentsandbox-runner",
    "/kube/installed-runner.json",
  );
  await eventually(async () =>
    (await installedApi("/admin/managers")).items.some(
      (m) => m.id === "installed-kube" && m.online,
    ),
  );
  const installedEnv = {
    ...process.env,
    PYTHONPATH: resolve("sdks/python"),
    ASB_TEST_URL: installedUrl + "/api/v1",
    ASB_TEST_TOKEN: projectKey,
    ASB_KUBE_IMAGE: base,
    ASB_INSTALLED_STATE: resolve(dir, "installed-state.json"),
  };
  const phase = (phase) =>
    log("python", ["tests/installed_workflow.py"], {
      env: { ...installedEnv, ASB_PHASE: phase },
    });
  phase("before");
  const restartAt = Date.now();
  const oldServerPods = JSON.parse(
    k("-n", ns, "get", "pods", "-l", "app=asb-server", "-o", "json"),
  ).items.map((p) => p.metadata.name);
  k(
    "-n",
    ns,
    "rollout",
    "restart",
    "deployment/asb-server",
    "deployment/asb-worker",
  );
  console.log(ctl("upgrade"));
  for (const pod of oldServerPods)
    k("-n", ns, "wait", "--for=delete", "pod/" + pod, "--timeout=90s");
  // kubectl port-forward binds a specific Pod. Reconnect this local test adapter after rollout.
  forwarded.kill();
  await new Promise((resolve) =>
    forwarded.exitCode !== null ? resolve() : forwarded.once("exit", resolve),
  );
  await forwardService(kc, ns, new URL(installedUrl).port);
  await eventually(async () =>
    (await installedApi("/admin/managers")).items.some(
      (m) =>
        m.id === "installed-kube" &&
        m.online &&
        Date.parse(m.heartbeat) > restartAt,
    ),
  );
  if (
    k(
      "-n",
      ns,
      "get",
      "pvc",
      "asb-postgres",
      "-o",
      "jsonpath={.spec.volumeName}",
    ) !== pv
  )
    throw Error("Upgrade replaced PostgreSQL volume");
  // Fail the asynchronous dependency through the real Helm Service and its readiness probe.
  k("-n", ns, "scale", "deployment/asb-objects", "--replicas=0");
  try {
    await eventually(async () => {
      const r = await fetch(installedUrl + "/dependenciesz");
      return r.status === 503;
    });
    await sleep(35000);
    const pods = JSON.parse(
      k("-n", ns, "get", "pods", "-l", "app=asb-server", "-o", "json"),
    ).items;
    if (
      !pods.every((p) =>
        p.status.conditions.some(
          (c) => c.type === "Ready" && c.status === "True",
        ),
      )
    )
      throw Error("S3 outage removed the execution Service endpoint");
    const endpointSlices = JSON.parse(
      k(
        "-n",
        ns,
        "get",
        "endpointslices",
        "-l",
        "kubernetes.io/service-name=asb-api",
        "-o",
        "json",
      ),
    ).items;
    if (
      !endpointSlices.some((s) =>
        s.endpoints.some((e) => e.conditions.ready === true),
      )
    )
      throw Error("Execution Service has no ready endpoint");
    const ready = JSON.parse(
      docker(
        "exec",
        node,
        "curl",
        "--fail",
        "--silent",
        "--max-time",
        "10",
        "http://" + serviceIp + ":8080/readyz",
      ),
    );
    if (ready.ready !== true)
      throw Error("Execution ClusterIP unavailable during S3 outage");
    phase("outage");
  } finally {
    k("-n", ns, "scale", "deployment/asb-objects", "--replicas=1");
    k("-n", ns, "rollout", "status", "deployment/asb-objects", "--timeout=60s");
  }
  phase("after");
  if (k("-n", "workloads", "get", "pod", "-o", "name").trim())
    throw Error("Pod survived confirmed release");
  console.log(ctl("uninstall"));
  if (!k("-n", ns, "get", "pvc", "asb-postgres", "-o", "name"))
    throw Error("uninstall discarded data");
  console.log(
    "Verified installed Helm Service execution, upgrade with original credentials and artifacts, S3 outage, Pod deletion and retained PVC",
  );
} catch (error) {
  spawnSync("docker", ["logs", "--tail", "35", name + "-runner"], {
    stdio: "inherit",
  });
  throw error;
} finally {
  forwarded?.kill();
  safe("docker", ["rm", "-fv", name + "-runner"]);
  if (created && existsSync(kind))
    safe(kind, ["delete", "cluster", "--name", name, "--kubeconfig", kc], {
      env,
    });
  safe("docker", ["network", "rm", network]);
  for (const img of cleanupImages) safe("docker", ["image", "rm", img]);
  for (const file of ["ca.key", "runner.key"])
    rmSync(resolve(dir, "installed-pki", file), { force: true });
}
