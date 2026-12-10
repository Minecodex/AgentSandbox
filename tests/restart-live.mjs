import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resourceFlags } from "./resources.mjs";
const run = JSON.parse(readFileSync("artifacts/live/run.json"));
if (run.cleaned) throw Error("Acceptance environment is closed");
const cmd = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const name = run.prefix + "-api",
  present =
    spawnSync("docker", ["inspect", name], { stdio: "ignore" }).status === 0,
  instance = JSON.parse(
    cmd("inspect", present ? name : run.prefix + "-worker"),
  )[0];
if (instance.Config.Labels["agentsandbox.acceptance"] !== run.prefix)
  throw Error("Expected the isolated test API");
const env = instance.Config.Env.filter(
  (s) => s.startsWith("ASB_") && !s.startsWith("ASB_EXTERNAL_WORKER="),
).map(s=>s.startsWith("ASB_DATA_PUBLIC_ORIGIN=")&&process.env.ASB_TEST_DATA_ORIGIN?"ASB_DATA_PUBLIC_ORIGIN="+process.env.ASB_TEST_DATA_ORIGIN:s).flatMap((s) => ["-e", s]);
const mounts = instance.Mounts.flatMap((m) => [
  "-v",
  (m.Type === "volume" ? m.Name : m.Source) +
    ":" +
    m.Destination +
    (m.RW ? "" : ":ro"),
]);
const port = new URL(run.url).port;
const internalPort = present
  ? cmd("port", name, "8443/tcp") + ":8443"
  : "127.0.0.1::8443";
if (present) cmd("rm", "-f", name);
cmd(
  "run",
  "-d",
  "--name",
  name,
  "--label",
  "agentsandbox.acceptance=" + run.prefix,
  ...resourceFlags("api"),
  "--network",
  run.prefix,
  "--network-alias",
  "api",
  "-p",
  "127.0.0.1:" + port + ":8080",
  "-p",
  internalPort,
  ...(run.dataUrl?["-p","127.0.0.1:"+new URL(run.dataUrl).port+":8081"]:[]),
  ...mounts,
  ...env,
  "-e",
  "ASB_EXTERNAL_WORKER=1",
  instance.Config.Image,
  "/target/debug/agentsandbox-server",
);
const worker = run.prefix + "-worker";
if (spawnSync("docker", ["inspect", worker], { stdio: "ignore" }).status === 0)
  cmd("restart", worker);
else
  cmd(
    "run",
    "-d",
    "--name",
    worker,
    "--label",
    "agentsandbox.acceptance=" + run.prefix,
    ...resourceFlags("index"),
    "--network",
    run.prefix,
    ...mounts,
    ...env,
    instance.Config.Image,
    "/target/debug/agentsandbox-server",
    "worker",
  );
for (const suffix of ["runner", "local", "ssh"]) {
  const service = run.prefix + "-" + suffix;
  if (
    spawnSync("docker", ["inspect", service], { stdio: "ignore" }).status === 0
  )
    cmd("restart", service);
}
console.log(
  "Restarted this test deployment from the current compiled binaries",
);
