import { boundedGo, prepareGit } from "./toolchain.mjs";
import {prepareHttpFixture} from "./harness-fixture.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resourceFlags, verifyBuildContainer } from "./resources.mjs";
const run = JSON.parse(readFileSync("artifacts/live/run.json"));
if (run.cleaned) throw Error("Start the isolated acceptance environment.");
const image = "rust:1.97.1-slim-bookworm";
if (process.argv.slice(2).some((v) => v === "go" || v === "rust")) prepareGit();
const call = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
const fixture = JSON.parse(
  execFileSync("python", ["tests/source_fixture.py"], { encoding: "utf8" }),
);
const post = async (path, body) => {
  const r = await fetch(run.url + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + run.admin,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error("SDK fixture setup failed " + r.status);
  return r.json();
};
await post("/admin/projects", {
  id: "sdk-defaults",
  name: "SDK default contracts",
  config: {
    manager_ids: ["test-docker"],
    default_manager_id: "test-docker",
    default_runtime: "docker",
    image,
    resources: { cpu: 0.25, memory_gib: 0.15, disk_gib: 2 },
    parallel: 4,
  },
});
const defaultsToken = (await post("/admin/projects/sdk-defaults/keys", {}))
  .token;
const env = {
  ASB_HTTP_FIXTURE:prepareHttpFixture(),
  ...process.env,
  ASB_TEST_URL: run.url,
  ASB_TEST_TOKEN: run.token,
  ASB_TEST_IMAGE: image,
  ASB_DEFAULTS_TOKEN: defaultsToken,
  ASB_SOURCE_PATH: fixture.directory,
  ASB_SOURCE_COMMIT: fixture.commit,
};
const inner = [
  "-e","ASB_HTTP_FIXTURE=/target/qa-tools/harness-http-server",
  "-e",
  "ASB_TEST_URL=http://api:8080/api/v1",
  "-e",
  "ASB_TEST_TOKEN",
  "-e",
  "ASB_TEST_IMAGE",
  "-e",
  "ASB_DEFAULTS_TOKEN",
  "-e",
  "ASB_SOURCE_COMMIT",
  "-e",
  "ASB_SOURCE_PATH=/sdk-source",
  "-v",
  fixture.directory + ":/sdk-source:ro",
  "--network",
  run.prefix,
  "-e",
  "PATH=/target/qa-tools/git-root/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "-e",
  "GIT_EXEC_PATH=/target/qa-tools/git-root/usr/lib/git-core",
  "-e",
  "GIT_TEMPLATE_DIR=/target/qa-tools/git-root/usr/share/git-core/templates",
  "-e",
  "LD_LIBRARY_PATH=/target/qa-tools/git-root/usr/lib/x86_64-linux-gnu",
];
let internalData=false;
try{
for (const lang of process.argv.slice(2)) {
  if((lang==="go"||lang==="rust")&&!internalData&&run.dataUrl){call(process.execPath,["tests/restart-live.mjs"],{env:{...process.env,ASB_TEST_DATA_ORIGIN:"http://api:8081"}});internalData=true;}
  if (lang === "node") call(process.execPath, ["tests/sdk_node.mjs"], { env });
  if (lang === "go") {
    boundedGo(
      [
        "test",
        "-c",
        "-p=1",
        "-o",
        "/work/target/linux/qa-tools/go-acceptance",
        ".",
      ],
      { workdir: "/work/sdks/go" },
    );
    call(
      "docker",
      [
        "run",
        "--rm",
        ...resourceFlags("api"),
        ...inner,
        "-v",
        "agentsandbox-cargo-linux:/target:ro",
        image,
        "/target/qa-tools/go-acceptance",
        "-test.v",
      ],
      { env },
    );
  }
  if (lang === "rust") {
    verifyBuildContainer("agentsandbox-dev-build");
    call("docker", [
      "exec",
      "agentsandbox-dev-build",
      "cargo",
      "build",
      "--offline",
      "-p",
      "agentsandbox",
      "--example",
      "acceptance",
    ]);
    call(
      "docker",
      [
        "run",
        "--rm",
        ...resourceFlags("api"),
        ...inner,
        "-v",
        "agentsandbox-cargo-linux:/target:ro",
        image,
        "/target/debug/examples/acceptance",
      ],
      { env },
    );
  }
}

}finally{if(internalData)call(process.execPath,["tests/restart-live.mjs"],{env:{...process.env,ASB_TEST_DATA_ORIGIN:run.dataUrl}});}
