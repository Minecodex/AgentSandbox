import { execFileSync, spawnSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { configureResourceGroup, resourceFlags } from "./resources.mjs";
const root = process.cwd(),
  dir = resolve(root, "artifacts/live");
const stateFile = resolve(dir, "run.json");
const raw = (exe, args, options = {}) =>
  execFileSync(exe, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
const docker = (...args) => raw("docker", args);
const rust = "rust:1.97.1-slim-bookworm",
  pg = "postgres:18.6-alpine",
  sea = "chrislusf/seaweedfs:4.53";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
const hasImage = (id) =>
  spawnSync("docker", ["image", "inspect", id], { stdio: "ignore" }).status ===
  0;
const dockerRun = (state, name, role, extra, image, ...cmd) =>
  docker(
    "run",
    "-d",
    "--name",
    state.prefix + "-" + name,
    "--label",
    "agentsandbox.acceptance=" + state.prefix,
    ...resourceFlags(role),
    "--network",
    state.prefix,
    "--network-alias",
    name,
    ...extra,
    image,
    ...cmd,
  );
const rand = () => randomBytes(24).toString("hex");
function clean(state) {
  const workload = docker(
    "ps",
    "-aq",
    "--filter",
    "label=agentsandbox.owner=" + state.prefix,
  )
    .split(/\s+/)
    .filter(Boolean);
  for (const id of workload) {
    const parent = docker("inspect", "-f", "{{.HostConfig.CgroupParent}}", id);
    if (parent === "/oas-dev-budget") docker("rm", "-fv", id);
  }
  for(const volume of docker("volume","ls","--filter","label=agentsandbox.owner="+state.prefix,"--format","{{.Name}}").split(/\s+/).filter(Boolean)){
    if(docker("volume","inspect","-f",'{{index .Labels "agentsandbox.owner"}}',volume)===state.prefix)docker("volume","rm",volume);
  }
  const containers = docker(
    "ps",
    "-aq",
    "--filter",
    "label=agentsandbox.acceptance=" + state.prefix,
  )
    .split(/\s+/)
    .filter(Boolean);
  for (const id of containers) docker("rm", "-fv", id);
  if (
    spawnSync("docker", ["network", "inspect", state.prefix], {
      stdio: "ignore",
    }).status === 0
  )
    docker("network", "rm", state.prefix);
  for (const image of state.images)
    if (hasImage(image)) docker("image", "rm", image);
}
async function api(s, method, path, body, token = s.admin) {
  const res = await fetch(s.url + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw Error(path + " " + res.status + " " + (await res.text()));
  return await res.json();
}
async function up() {
  mkdirSync(dir, { recursive: true });
  configureResourceGroup();
  const s = {
    prefix: "asb-test-" + randomBytes(4).toString("hex"),
    admin: rand(),
    password: rand(),
    s3secret: rand(),
    images: hasImage(sea) ? [] : [sea],
  };
  if (existsSync(stateFile)) {
    const prior = JSON.parse(readFileSync(stateFile));
    if (!prior.cleaned)
      throw Error(
        "The previous acceptance environment must be closed with down.",
      );
  }
  writeFileSync(stateFile, JSON.stringify(s));
  try {
    raw("python", [
      "tests/test_pki.py",
      dir,
      "docker-runner",
      "local-runner",
      "kube-runner",
      "ssh-runner",
    ]);
    docker(
      "network",
      "create",
      "--label",
      "agentsandbox.acceptance=" + s.prefix,
      s.prefix,
    );
    dockerRun(
      s,
      "db",
      "db",
      [
        "-e",
        "POSTGRES_DB=asb",
        "-e",
        "POSTGRES_USER=asb",
        "-e",
        "POSTGRES_PASSWORD=" + s.password,
      ],
      pg,
    );
    dockerRun(
      s,
      "objects",
      "objects",
      [
        "-e",
        "AWS_ACCESS_KEY_ID=asb",
        "-e",
        "AWS_SECRET_ACCESS_KEY=" + s.s3secret,
        "-e",
        "S3_BUCKET=asb",
      ],
      sea,
      "mini",
      "-dir=/data",
    );
    for (let i = 0; i < 60; i++) {
      if (
        spawnSync(
          "docker",
          ["exec", s.prefix + "-db", "pg_isready", "-U", "asb"],
          { stdio: "ignore" },
        ).status === 0
      )
        break;
      await sleep(250);
    }
    const publicPort = await freePort(),
      runnerPort = await freePort();
    const dataPort=await freePort();s.dataUrl="http://127.0.0.1:"+dataPort;
    const apiOpts = [
      "-p",
      "127.0.0.1:" + publicPort + ":8080",
      "-p",
      "127.0.0.1:" + runnerPort + ":8443",
      "-p","127.0.0.1:"+dataPort+":8081",
      "-e","ASB_DATA_PUBLIC_ORIGIN="+s.dataUrl,
      "-e","ASB_DATA_BIND=0.0.0.0:8081",
      "-v",
      dir + ":/certs:ro",
      "-v",
      "agentsandbox-cargo-linux:/target:ro",
      "-v",
      resolve(root, "web") + ":/web:ro",
      "-e",
      "ASB_BIND=0.0.0.0:8080",
      "-e",
      "ASB_WEB_DIR=/web",
      "-e",
      "ASB_DATABASE_URL=postgresql://asb:" + s.password + "@db/asb",
      "-e",
      "ASB_ADMIN_TOKEN=" + s.admin,
      "-e",
      "ASB_S3_ENDPOINT=http://objects:8333",
      "-e",
      "ASB_S3_BUCKET=asb",
      "-e",
      "ASB_S3_ACCESS_KEY=asb",
      "-e",
      "ASB_S3_SECRET_KEY=" + s.s3secret,
      "-e",
      "ASB_TLS_CERT=/certs/api.crt",
      "-e",
      "ASB_TLS_KEY=/certs/api.key",
      "-e",
      "ASB_RUNNER_CA=/certs/ca.crt",
    ];
    dockerRun(
      s,
      "api",
      "api",
      [...apiOpts, "-e", "ASB_EXTERNAL_WORKER=1"],
      rust,
      "/target/debug/agentsandbox-server",
    );
    const workerOpts = [];
    for (let i = 0; i < apiOpts.length; i += 2) {
      if (apiOpts[i] === "-p") continue;
      workerOpts.push(apiOpts[i], apiOpts[i + 1]);
    }
    dockerRun(
      s,
      "worker",
      "index",
      workerOpts,
      rust,
      "/target/debug/agentsandbox-server",
      "worker",
    );
    s.url =
      "http://" + docker("port", s.prefix + "-api", "8080/tcp") + "/api/v1";
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(s.url.replace("/api/v1", "/healthz"))).ok) break;
      } catch {}
      await sleep(150);
    }
    const fp = readFileSync(resolve(dir, "docker-runner.fingerprint"), "utf8");
    await api(s, "POST", "/admin/managers", {
      id: "test-docker",
      name: "Acceptance Docker",
      kind: "docker",
      fingerprint: fp,
    });
    await api(s, "POST", "/admin/projects", {
      id: "acceptance",
      name: "Acceptance",
      config: {
        manager_ids: ["test-docker"],
        default_manager_id: "test-docker",
        parallel: 4,
      },
    });
    s.token = (
      await api(s, "POST", "/admin/projects/acceptance/keys", {})
    ).token;
    const conf = {
      id: "test-docker",
      kind: "docker",
      control_url: "https://api:8443",
      ca_file: "/certs/ca.crt",
      cert_file: "/certs/docker-runner.crt",
      key_file: "/certs/docker-runner.key",
      state_dir: "/state",
      guest_binary: "/target/debug/agentsandbox-guest",
      capacity_key: "test-docker",
      capacity: { cpu: 2, memory_gib: 2, disk_gib: 10 },
      options: {
        cgroup_parent: "/oas-dev-budget",
        pull_images: false,
        owner_tag: s.prefix,
        network: s.prefix,
      },
    };
    writeFileSync(resolve(dir, "docker.json"), JSON.stringify(conf));
    dockerRun(
      s,
      "runner",
      "api",
      [
        "-v",
        dir + ":/certs:ro",
        "-v",
        "agentsandbox-cargo-linux:/target:ro",
        "-v",
        "/var/run/docker.sock:/var/run/docker.sock",
      ],
      rust,
      "/target/debug/agentsandbox-runner",
      "/certs/docker.json",
    );
    for (let i = 0; i < 80; i++) {
      let rows = await api(s, "GET", "/admin/managers");
      if (rows.items[0]?.online) break;
      await sleep(150);
    }
    writeFileSync(stateFile, JSON.stringify(s));
    console.log(
      "Isolated control plane and mTLS Docker runner ready at " + s.url,
    );
    return s;
  } catch (e) {
    clean(s);
    writeFileSync(stateFile, JSON.stringify({ ...s, cleaned: true }));
    throw e;
  }
}
const action = process.argv[2] || "test";
if (action === "up") await up();
else if (action === "down") {
  const s = JSON.parse(readFileSync(stateFile));
  clean(s);
  writeFileSync(
    stateFile,
    JSON.stringify({
      ...s,
      cleaned: true,
      admin: null,
      password: null,
      s3secret: null,
      token: null,
    }),
  );
} else {
  const existing = action === "check";
  const s = existing ? JSON.parse(readFileSync(stateFile)) : await up();
  try {
    const env = {
      ...process.env,
      PYTHONPATH: resolve("sdks/python"),
      ASB_TEST_URL: s.url,
      ASB_TEST_TOKEN: s.token,
      ASB_TEST_IMAGE: rust,
    };
    await new Promise((yes, no) => {
      const child = spawn("python", ["tests/docker_workflow.py"], {
        env,
        stdio: "inherit",
      });
      child.on("error", no);
      child.on("exit", (code) =>
        code === 0 ? yes() : no(Error("workflow failed " + code)),
      );
    });
  } finally {
    if (!existing) {
      clean(s);
      writeFileSync(
        stateFile,
        JSON.stringify({ prefix: s.prefix, images: [], cleaned: true }),
      );
    }
  }
}
