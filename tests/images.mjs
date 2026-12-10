import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  resourceFlags,
  configureResourceGroup,
  ensureImageBuilder,
  imageBuilder,
  verifyBuildContainer,
} from "./resources.mjs";
const bin = resolve("artifacts/bin");
mkdirSync(bin, { recursive: true });
const docker = (...args) => execFileSync("docker", args, { stdio: "inherit" });
configureResourceGroup();
verifyBuildContainer("agentsandbox-dev-build");
docker(
  "exec",
  "agentsandbox-dev-build",
  "cargo",
  "build",
  "--locked",
  "--workspace",
);
docker(
  "exec",
  "agentsandbox-dev-build",
  "sh",
  "-c",
  'arch=$(rustc -vV | sed -n "s/^host: //p"); cargo rustc --locked --offline -p agentsandbox-guest --target "$arch" -- -Ctarget-feature=+crt-static',
);
docker("exec", "agentsandbox-dev-build", "sh", "/work/tests/export-runtime.sh");
const runtime = resolve("artifacts/runtime-root");
mkdirSync(runtime, { recursive: true });
docker(
  "cp",
  "agentsandbox-dev-build:/work/target/linux/asb-runtime/.",
  runtime,
);
for (const file of [
  "agentsandbox-server",
  "agentsandbox-runner",
  "agentsandbox-guest",
  "agentsandboxctl",
])
  docker(
    "cp",
    "agentsandbox-dev-build:/work/target/linux/asb-dist/" + file,
    resolve(bin, file),
  );
const suffix = process.env.ASB_IMAGE_TAG || "dev-" + Date.now().toString(36);
const record = "artifacts/owned-builder.json";
const builderContainer="buildx_buildkit_"+imageBuilder+"0";
const builderId=()=>{const v=spawnSync("docker",["inspect","--format","{{.Id}}",builderContainer],{encoding:"utf8"});return v.status===0?v.stdout.trim():null;};
const beforeBuilder=builderId();
const priorBuilder=existsSync(record)?JSON.parse(readFileSync(record)):{};
const alreadyOwned=priorBuilder.created===true&&!!priorBuilder.container_id&&priorBuilder.container_id===beforeBuilder;
ensureImageBuilder();
writeFileSync(record,JSON.stringify({created:!beforeBuilder||alreadyOwned,container_id:builderId()}));
const owned = "artifacts/owned-images.json";
const prior = existsSync(owned) ? JSON.parse(readFileSync(owned)) : [];
writeFileSync(
  owned,
  JSON.stringify([
    ...new Set([
      ...prior,
      ...["server", "guest"].map(
        (target) => "agentsandbox/" + target + ":" + suffix,
      ),
    ]),
  ]),
);
for (const target of ["server", "guest"])
  docker(
    "buildx",
    "build",
    "--builder",
    imageBuilder,
    "--load",
    "--build-context",
    "bin=" + bin,
    "--build-context",
    "runtime=" + runtime,
    "--target",
    target,
    "-f",
    "deploy/prebuilt.Dockerfile",
    "-t",
    "agentsandbox/" + target + ":" + suffix,
    ".",
  );
writeFileSync(
  "artifacts/images.json",
  JSON.stringify({
    server: "agentsandbox/server:" + suffix,
    guest: "agentsandbox/guest:" + suffix,
  }),
);
