import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve, dirname, basename } from "node:path";
const root = resolve("artifacts");
// Deployment artifacts describe retained runtime images, distinct from test fixtures.
const retainedImages=new Set();
const deploymentImages=resolve(root,"local-k8s/images.json");
if(existsSync(deploymentImages))for(const image of Object.values(JSON.parse(readFileSync(deploymentImages)))){
 if(!/^agentsandbox\/(server|guest|runner):[\w.-]+$/.test(image))throw Error("Unexpected retained deployment image");
 retainedImages.add(image);
}
const docker = (args) =>
  spawnSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
function removeImage(name) {
  if(retainedImages.has(name))return;
  const result = docker(["image", "inspect", name]);
  if (!result.status)
    execFileSync("docker", ["image", "rm", name], { stdio: "inherit" });
}
if (existsSync(resolve(root, "live/run.json"))) {
  const run = JSON.parse(readFileSync(resolve(root, "live/run.json")));
  if (!run.cleaned)
    execFileSync(process.execPath, ["tests/live.mjs", "down"], {
      stdio: "inherit",
    });
}
if (existsSync(resolve(root, "images.json"))) {
  for (const image of Object.values(
    JSON.parse(readFileSync(resolve(root, "images.json"))),
  )) {
    if (!/^agentsandbox\/(server|guest):[\w.-]+$/.test(image))
      throw Error("Unexpected image outside this project");
    removeImage(image);
  }
}
if (existsSync(resolve(root, "owned-images.json"))) {
  for (const name of JSON.parse(
    readFileSync(resolve(root, "owned-images.json")),
  )) {
    if (!/^agentsandbox\/(server|guest):[\w.-]+$/.test(name))
      throw Error("Unexpected test image name");
    removeImage(name);
  }
  writeFileSync(resolve(root, "owned-images.json"), "[]");
}
execFileSync(process.execPath, ["tests/dev.mjs", "stop"], { stdio: "inherit" });
if (
  existsSync(resolve(root, "owned-builder.json")) &&
  JSON.parse(readFileSync(resolve(root, "owned-builder.json"))).created === true
) {
  const name = "oas-low-resource";
  const owner=JSON.parse(readFileSync(resolve(root,"owned-builder.json")));
  const current=docker(["inspect","--format","{{.Id}}","buildx_buildkit_"+name+"0"]);
  if (owner.container_id && current.status===0 && current.stdout.trim()===owner.container_id && !docker(["buildx", "inspect", name]).status)
    execFileSync("docker", ["buildx", "rm", "--keep-state", name], {
      stdio: "inherit",
    });
  writeFileSync(
    resolve(root, "owned-builder.json"),
    JSON.stringify({ created: false }),
  );
}
// Remove private credentials and cluster client certificates from this disposable deployment.
for (const [dir, files] of Object.entries({
  live: [
    "ca.key",
    "api.key",
    "docker-runner.key",
    "local-runner.key",
    "kube-runner.key",
    "ssh-runner.key",
    "fixture_host",
    "fixture_client",
  ],
  kube: ["admin.yaml", "internal.yaml", "workload.yaml"],
  "kube/installed-pki": ["ca.key", "runner.key"],
})) {
  const parent = resolve(root, dir);
  for (const file of files) {
    const path = resolve(parent, file);
    if (dirname(path) !== parent || basename(path) !== file)
      throw Error("Invalid fixture path");
    rmSync(path, { force: true });
  }
}
console.log(
  "Removed the acceptance workloads, project images, build container and disposable private credentials. Linux build caches are retained.",
);
