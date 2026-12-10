import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { verifyBuildContainer } from "./resources.mjs";
export function prepareGit() {
  const builder = process.env.ASB_BUILD_CONTAINER || "agentsandbox-dev-build";
  verifyBuildContainer(builder);
  execFileSync(
    "docker",
    [
      "exec",
      builder,
      "sh",
      "-c",
      `set -eu
cache=/work/target/linux/qa-tools/git-root
if ! test -x "$cache/usr/bin/git"; then
  mkdir -p "$cache/debs"
  sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
  apt-get -o Acquire::Retries=2 update -qq
  cd "$cache/debs"
  apt-get -o Acquire::Retries=2 download git libpcre2-8-0
  for package in ./*.deb; do dpkg-deb -x "$package" "$cache"; done
fi
`,
    ],
    { stdio: "inherit" },
  );
}
export function boundedGo(args, options = {}) {
  const builder = process.env.ASB_BUILD_CONTAINER || "agentsandbox-dev-build";
  verifyBuildContainer(builder);
  const go = "/work/target/linux/qa-tools/go/bin/go";
  if (
    spawnSync("docker", ["exec", builder, "test", "-x", go], {
      stdio: "ignore",
    }).status !== 0
  ) {
    execFileSync(
      "python",
      ["tests/go-tools.py", resolve("artifacts/native-tools")],
      { stdio: "inherit" },
    );
    execFileSync(
      "docker",
      [
        "exec",
        builder,
        "sh",
        "-eu",
        "-c",
        "mkdir -p /work/target/linux/qa-tools; tar xzf /work/artifacts/native-tools/go-linux.tgz -C /work/target/linux/qa-tools",
      ],
      { stdio: "inherit" },
    );
  }
  const env = {
    CGO_ENABLED: "0",
    GOMAXPROCS: "1",
    GOCACHE: "/work/target/linux/qa-tools/go-cache",
    GOMODCACHE: "/work/target/linux/qa-tools/go-modules",
    ...options.env,
  };
  execFileSync(
    "docker",
    [
      "exec",
      ...Object.entries(env).flatMap(([k, v]) => ["-e", k + "=" + v]),
      "-w",
      options.workdir || "/work",
      builder,
      go,
      ...args,
    ],
    { stdio: "inherit" },
  );
}
