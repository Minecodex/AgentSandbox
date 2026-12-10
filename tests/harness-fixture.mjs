import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {verifyBuildContainer} from "./resources.mjs";
export function prepareHttpFixture(){
  verifyBuildContainer("agentsandbox-dev-build");
  execFileSync("docker",["exec","agentsandbox-dev-build","rustc","--edition=2024","-C","strip=symbols","-C","opt-level=1","/work/tests/fixtures/http-server.rs","-o","/work/target/linux/qa-tools/harness-http-server"],{stdio:"inherit"});
  const file=resolve("artifacts/bin/harness-http-server");
  execFileSync("docker",["cp","agentsandbox-dev-build:/work/target/linux/qa-tools/harness-http-server",file],{stdio:"inherit"});return file;
}
