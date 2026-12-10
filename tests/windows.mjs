import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { verifyBuildContainer } from "./resources.mjs";

const builder = process.env.ASB_BUILD_CONTAINER || "agentsandbox-dev-build";
verifyBuildContainer(builder);
const prepare = `set -eu
cache=/work/target/linux/qa-tools/windows
mkdir -p "$cache/debs" "$cache/root"
compiler="$cache/root/usr/bin/x86_64-w64-mingw32-gcc-posix"
if ! test -x "$compiler"; then
  sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
  apt-get -o Acquire::Retries=2 update -qq
  cd "$cache/debs"
  apt-get -o Acquire::Retries=2 download binutils-mingw-w64-x86-64 gcc-mingw-w64-base gcc-mingw-w64-x86-64-posix-runtime gcc-mingw-w64-x86-64-posix mingw-w64-x86-64-dev mingw-w64-common
  for package in ./*.deb; do dpkg-deb -x "$package" "$cache/root"; done
fi
sysroot=$(rustc --print sysroot)
if ! test -d "$sysroot/lib/rustlib/x86_64-pc-windows-gnu"; then
  if test -d "$cache/rustlib/x86_64-pc-windows-gnu"; then
    ln -s "$cache/rustlib/x86_64-pc-windows-gnu" "$sysroot/lib/rustlib/x86_64-pc-windows-gnu"
  else
    rustup target add x86_64-pc-windows-gnu
    mkdir -p "$cache/rustlib"
    cp -a "$sysroot/lib/rustlib/x86_64-pc-windows-gnu" "$cache/rustlib/"
  fi
fi
export PATH="$cache/root/usr/bin:$PATH"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="$compiler"
export CC_x86_64_pc_windows_gnu="$compiler"
export AR_x86_64_pc_windows_gnu="$cache/root/usr/bin/x86_64-w64-mingw32-ar"
cd /work
cargo build --locked --offline --target x86_64-pc-windows-gnu -p agentsandbox-runner -p agentsandbox-guest -p agentsandboxctl
mkdir -p /work/artifacts/bin/windows-amd64
for name in agentsandbox-runner agentsandbox-guest agentsandboxctl; do
  "$cache/root/usr/bin/x86_64-w64-mingw32-strip" -o "/work/artifacts/bin/windows-amd64/$name.exe" "/work/target/linux/x86_64-pc-windows-gnu/debug/$name.exe"
done
`;
mkdirSync(resolve("artifacts/bin/windows-amd64"), { recursive: true });
execFileSync("docker", ["exec", builder, "sh", "-c", prepare], {
  stdio: "inherit",
});
console.log(
  "Built Windows Runner, guest and installer with the shared resource budget and cached toolchain",
);
