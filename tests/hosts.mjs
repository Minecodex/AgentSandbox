import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { resourceFlags } from "./resources.mjs";
const dir = resolve("artifacts/live"),
  s = JSON.parse(readFileSync(resolve(dir, "run.json"))),
  image = "rust:1.97.1-slim-bookworm";
async function api(path, body) {
  const r = await fetch(s.url + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + s.admin,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Error(await r.text());
  return r.json();
}
if (!existsSync(resolve(dir, "fixture_host")))
  execFileSync("python", ["tests/host_keys.py", dir]);
const managers = ["test-docker", "test-local", "test-ssh"];
await api("/admin/projects", {
  id: "acceptance",
  name: "Acceptance",
  config: {
    manager_ids: managers,
    default_manager_id: "test-docker",
    parallel: 4,
  },
});
for (const kind of ["local", "ssh"]) {
  const id = "test-" + kind;
  const fp = readFileSync(resolve(dir, kind + "-runner.fingerprint"), "utf8");
  await api("/admin/managers", { id, name: id, kind, fingerprint: fp });
  const opts =
    kind === "local"
      ? { workspace_root: "/workspaces", work_uid: 65534 }
      : {
          hosts: {
            fixture: {
              hostname: "127.0.0.1",
              user: "fixture",
              port: 2222,
              credential_ref: "fixture-client",
              trust_ref: "fixture-host",
              key_file: "/state/client",
              known_hosts: "/certs/known_hosts",
              workspace: "/home/fixture",
            },
          },
        };
  writeFileSync(
    resolve(dir, kind + ".json"),
    JSON.stringify({
      id,
      kind,
      control_url: "https://api:8443",
      ca_file: "/certs/ca.crt",
      cert_file: "/certs/" + kind + "-runner.crt",
      key_file: "/certs/" + kind + "-runner.key",
      state_dir: "/state",
      guest_binary: "/target/debug/agentsandbox-guest",
      capacity_key: id,
      capacity: { cpu: 1, memory_gib: 1, disk_gib: 2 },
      options: opts,
    }),
  );
  const name = s.prefix + "-" + kind;
  if (
    spawnSync("docker", ["inspect", name], { stdio: "ignore" }).status !== 0
  ) {
    execFileSync("docker", [
      "run",
      "-d",
      "--name",
      name,
      "--label",
      "agentsandbox.acceptance=" + s.prefix,
      ...resourceFlags("api"),
      "--network",
      s.prefix,
      "-v",
      dir + ":/certs:ro",
      "-v",
      "agentsandbox-cargo-linux:/target:ro",
      "-v",
      resolve("tests/sshd_fixture.sh") + ":/sshd_fixture.sh:ro",
      image,
      "sh",
      "-c",
      kind === "local"
        ? "mkdir -p /workspaces /state && exec /target/debug/agentsandbox-runner /certs/local.json"
        : "sh /sshd_fixture.sh",
    ]);
  }
}
const end = Date.now() + 180000;
while (true) {
  const items = (await api("/admin/managers")).items;
  if (managers.every((k) => items.some((m) => m.id === k && m.online))) break;
  if (Date.now() > end) throw Error("SSH / local registration timeout");
  await new Promise((r) => setTimeout(r, 500));
}
execFileSync("python", ["tests/hosts_workflow.py"], {
  stdio: "inherit",
  env: {
    ...process.env,
    PYTHONPATH: resolve("sdks/python"),
    ASB_TEST_URL: s.url,
    ASB_TEST_TOKEN: s.token,
  },
});
