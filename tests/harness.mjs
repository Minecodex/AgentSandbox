import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import {prepareHttpFixture} from "./harness-fixture.mjs";
prepareHttpFixture();
const run=(command,args,env={})=>execFileSync(command,args,{stdio:"inherit",env:{...process.env,...env}});
run(process.env.ASB_PYTHON||"python",["tests/harness_workflow.py"],{PYTHONPATH:resolve("sdks/python"),PYTHONUTF8:"1"});
