import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cargoJobs,
  configureResourceGroup,
  resourceFlags,
  verifyBuildContainer,
} from "./resources.mjs";
const root = fileURLToPath(new URL("../", import.meta.url)).replace(
  /[\\/]$/,
  "",
);
const container = process.env.ASB_BUILD_CONTAINER || "agentsandbox-dev-build";
const cache = "agentsandbox-cargo-linux";
const docker = (...args) => execFileSync("docker", args, { stdio: "inherit" });
const present = () =>
  spawnSync("docker", ["inspect", container], { stdio: "ignore" }).status === 0;
function start() {
  configureResourceGroup();
  if (!present()) {
    docker(
      "volume",
      "create",
      "--label",
      "agentsandbox.purpose=cargo-cache",
      cache,
    );
    const registry = resolve(homedir(), ".cargo/registry");
    docker(
      "run",
      "-d",
      "--name",
      container,
      "--label",
      "agentsandbox.purpose=development",
      ...resourceFlags("build"),
      "-v",
      root + ":/work",
      "-v",
      cache + ":/work/target/linux",
      ...(existsSync(registry)
        ? ["-v", registry + ":/usr/local/cargo/registry"]
        : []),
      "-e",
      "CARGO_TARGET_DIR=/work/target/linux",
      "-e",
      "CARGO_BUILD_JOBS=" + cargoJobs,
      "-w",
      "/work",
      "rust:1.97.1-slim-bookworm",
      "sleep",
      "infinity",
    );
  }
  verifyBuildContainer(container);
}
const [action, ...args] = process.argv.slice(2);
if (action === "start") start();
else if (action === "stop") {
  if (
    present() &&
    execFileSync(
      "docker",
      [
        "inspect",
        "-f",
        '{{index .Config.Labels "agentsandbox.purpose"}}',
        container,
      ],
      { encoding: "utf8" },
    ).trim() === "development"
  )
    docker("rm", "-f", container);
} else if (action === "cargo") {
  verifyBuildContainer(container);
  docker("exec", container, "cargo", ...args);
} else throw Error("Usage: node tests/dev.mjs start | cargo <args> | stop");
