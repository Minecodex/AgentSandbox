import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { resourceFlags, configureResourceGroup } from "./resources.mjs";
const image = process.env.ASB_BROWSER_IMAGE || "rust:1.97.1-slim-bookworm";
const live = process.argv.includes("live"),
  offline = process.argv.includes("offline");
const s = live ? JSON.parse(readFileSync("artifacts/live/run.json")) : null;
const owner = s?.prefix || "asb-offline-" + process.pid;
const name = owner + "-browser";
const docker = (...args) => execFileSync("docker", args, { stdio: "inherit" });
const exists =
  spawnSync("docker", ["inspect", name], { stdio: "ignore" }).status === 0;
const existedImage =
  spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" })
    .status === 0;
execFileSync(
  "python",
  ["tests/browser-tools.py", resolve("artifacts/native-tools")],
  { stdio: "inherit" },
);
configureResourceGroup();
try {
  if (!exists)
    docker(
      "run",
      "-d",
      "--init",
      "--name",
      name,
      "--label",
      "agentsandbox.acceptance=" + owner,
      ...resourceFlags("browser"),
      ...(s
        ? ["--network", owner, "-e", "ASB_BROWSER_URL=http://api:8080"]
        : []),
      "--shm-size=256m",
      "-v",
      resolve(".") + ":/repo:ro",
      "-v",
      "agentsandbox-browser-cache:/qa",
      "-v",
      "agentsandbox-npm-cache:/root/.npm",
      ...(!existsSync(
        resolve("docs/demo/node_modules/playwright-core/package.json"),
      )
        ? ["-v", "agentsandbox-node-linux:/repo/docs/demo/node_modules"]
        : []),
      image,
      "sleep",
      "infinity",
    );
  const setup = [
    "set -eu",
    'if ! command -v chromium >/dev/null; then sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources; apt-get -o Acquire::Retries=2 update -qq; DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 install -y -qq --no-install-recommends xz-utils chromium ca-certificates >/dev/null; fi',
    "mkdir -p /qa/node; test -x /qa/node/bin/node || tar xJf /repo/artifacts/native-tools/node-v24.10.0-linux-x64.tar.xz -C /qa/node --strip-components=1",
    "export PATH=/qa/node/bin:$PATH; cd /repo/docs/demo; test -f node_modules/playwright-core/package.json || npm ci --no-audit --no-fund",
  ].join("\n");
  docker("exec", name, "sh", "-c", setup);
  const suites = [
    ...(live ? ["node test/live-layout.mjs", "node test/visual-parity.mjs", "node test/live-inventory.mjs"] : []),
    ...(live ? ["node test/live-console.mjs"] : []),
    ...(offline ? ["node --test --test-concurrency=1 test/*.test.mjs"] : []),
  ];
  for (const [index, suite] of suites.entries()) {
    // A retained debug container can still contain browser subprocesses from a failed run.
    // Keep the installed tools and start each suite with a fresh process namespace.
    if (exists || index > 0) {
      const label = execFileSync(
        "docker",
        [
          "inspect",
          "-f",
          '{{index .Config.Labels "agentsandbox.acceptance"}}',
          name,
        ],
        { encoding: "utf8" },
      ).trim();
      if (label !== owner) throw Error("Unexpected browser fixture owner");
      docker("restart", "--time", "1", name);
    }
    docker(
      "exec",
      name,
      "sh",
      "-c",
      [
        "set -eu",
        "export PATH=/qa/node/bin:$PATH PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium",
        "cd /repo/docs/demo",
        suite,
      ].join("\n"),
    );
  }
} finally {
  if (!process.env.ASB_KEEP_BROWSER_FOR_DEBUG) {
    spawnSync("docker", ["rm", "-fv", name], { stdio: "ignore" });
    if (!existedImage)
      spawnSync("docker", ["image", "rm", image], { stdio: "ignore" });
  }
}
