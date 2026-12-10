import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { boundedGo } from "./toolchain.mjs";
const root = process.cwd(),
  python = process.env.ASB_PYTHON || "python",
  node = process.execPath;
const env = {
  ...process.env,
  PYTHONPATH: resolve("sdks/python"),
  PYTHONUTF8: "1",
};
const run = (program, args, extra = {}) =>
  execFileSync(program, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...env, ...extra },
  });
const js = (path, ...args) => run(node, [path, ...args]);
const resume = process.argv.includes("--resume");
try {
  js("tests/sdk_draft.mjs");
  run(python, ["-m", "unittest", "discover", "-s", "sdks/python/tests"]);
  if (!resume) {
    js("tests/dev.mjs", "start");
    js("tests/dev.mjs", "cargo", "test", "--workspace", "--locked");
    js("docs/demo/build.mjs");
    js("tests/images.mjs");
    js("tests/live.mjs", "up");
  } else {
    js("tests/restart-live.mjs");
    js(
      "tests/dev.mjs",
      "cargo",
      "test",
      "--workspace",
      "--locked",
      "--offline",
    );
  }
  js("tests/live.mjs", "check");
  run(python, ["tests/console_inventory.py"]);
  run(python, ["tests/console_auth.py"]);
  js("tests/languages.mjs", "node", "go", "rust");
  js("tests/harness.mjs");
  run(python,["tests/runtime_workflow.py"]);
  run(python,["tests/runtime_recovery.py"]);
  run(python,["tests/runtime_policies.py"]);
  run(python,["tests/runtime_tls.py"]);
  run(python,["tests/streams_workflow.py"]);
  run(python,["tests/runtime_contracts.py"]);
  run(python, ["tests/console_paging.py"]);
  js("tests/hosts.mjs");
  run(python, ["tests/defaults_sources.py"]);
  run(python, ["tests/recovery.py"]);
  run(python, ["tests/evidence_lifecycle.py"]);
  run(python, ["tests/workload_metrics.py"]);
  run(python, ["tests/server_regressions.py"]);
  run(python, ["tests/dispatch_lifecycle.py"]);
  run(python, ["tests/dispatch_native.py"]);
  run(python, ["tests/latency.py"]);
  js("tests/kubernetes.mjs");
  run(node, ["tests/browser.mjs", "live", ...(resume ? [] : ["offline"])], {
    ASB_KEEP_BROWSER_FOR_DEBUG: "1",
  });
  const state = JSON.parse(readFileSync("artifacts/live/run.json"));
  run("docker", [
    "exec",
    "-w",
    "/repo",
    state.prefix + "-browser",
    "/qa/node/bin/node",
    "/repo/tests/sequence-proof.mjs",
  ]);
  run(python, ["tests/check_contracts.py", "--live"]);
  run(python, ["tests/packages.py"]);
  boundedGo(
    [
      "mod",
      "download",
      "-json",
      "github.com/Minecodex/AgentSandbox/sdks/go@v0.1.0",
    ],
    {
      workdir: "/tmp",
      env: {
        GOPROXY: "file:///work/artifacts/packages/go-proxy",
        GONOSUMDB: "github.com/Minecodex/AgentSandbox/*",
        GOTOOLCHAIN: "local",
      },
    },
  );
  js(
    "tests/dev.mjs",
    "cargo",
    "package",
    "--offline",
    "--locked",
    "--allow-dirty",
    "-p",
    "agentsandbox",
  );
  run("docker", [
    "cp",
    "agentsandbox-dev-build:/work/target/linux/package/agentsandbox-0.1.0.crate",
    resolve("artifacts/packages/agentsandbox-0.1.0.crate"),
  ]);
  console.log("All selected native acceptance stages passed.");
} finally {
  if (!process.env.ASB_KEEP_RUN_FOR_DEBUG) js("tests/finish.mjs");
}
