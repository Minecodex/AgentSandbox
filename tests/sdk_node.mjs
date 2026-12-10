import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { SandboxClient } from "../sdks/node/index.mjs";
const c = new SandboxClient({
  baseUrl: process.env.ASB_TEST_URL,
  projectId: "acceptance",
  token: process.env.ASB_TEST_TOKEN,
});
const s = c.session("node-sdk", {
  labels: [{ key: "title", value: "Node SDK" }],
});
const result = await s.runOnce(
  ["sh", "-c", "echo node-output > result.txt; echo failed >&2; exit 7"],
  {
    environment: {
      managerId: "test-docker",
      image: process.env.ASB_TEST_IMAGE,
      cpu: 0.25,
      memoryGib: 0.125,
      diskGib: 1,
    },
    opts: {
      outputs: [
        { path: "missing.txt", required: true },
        { path: "result.txt", required: true },
      ],
    },
  },
);
assert.equal(result.exitCode, 7);
assert.equal(result.error.source, "executor");
assert.match(result.logs.stderr[0].text, /failed/);
const files = await result.outputs.wait();
assert.equal(files.state, "failed");
assert.equal(files.settled, true);
assert.equal(
  files.files.find((f) => f.path === "missing.txt").status,
  "missing",
);
assert.equal(
  (await result.outputs.download("result.txt")).bytes.toString(),
  "node-output\n",
);
console.log("Node SDK verified real exit, stderr and delivered bytes");

const box = await s.createContainer({
  managerId: "test-docker",
  image: process.env.ASB_TEST_IMAGE,
  cpu: 0.25,
  memoryGib: 0.125,
  diskGib: 1,
});
try {
  await box.patchMetadata({ team_name: "node", "remove-me": null });
  const other = await c.session("node-second-session").connect(box.id);
  const key = "node-" + box.id;
  await other.files.writeText("notes.md", "sdk");
  const opts = {
    idempotencyKey: key,
    traceparent: "00-0123456789abcdef0123456789abcdef-76543210abcdef01-01",
  };
  const first = await other.commands.run(["cat", "notes.md"], opts);
  const repeat = await other.commands.run(["cat", "notes.md"], opts);
  assert.equal(first.operationId, repeat.operationId);
  assert.equal((await other.files.readBytes("notes.md")).toString(), "sdk");
  await other.files.mkdir("native/deep",{parents:true});
  await other.files.writeFiles([{path:"native/deep/a.txt",data:"a"},{path:"native/deep/b.txt",data:Buffer.from([0,255,1])}],{idempotencyKey:key+"-batch"});
  assert.equal((await other.files.search("*.txt","native")).entries.length,2);
  assert.deepEqual(await other.files.readBytes("native/deep/b.txt",{offset:1,limit:1}),Buffer.from([255]));
  await other.files.rename("native/deep/a.txt","native/deep/c.txt");
  await other.files.chmod("native/deep/c.txt",0o755);
  assert.equal((await other.files.stat("native/deep/c.txt")).mode,0o755);
  const environment=await other.commands.run(["sh","-c","printf \"$CUSTOM\""],{envs:{CUSTOM:"node"}});assert.equal(environment.logs.stdout[0].text,"node");
  const paused=await other.pause();assert.equal((await paused.wait()).environmentState,"paused");
  const pausedHandle=await c.session("node-paused-reconnect").connect(other.id);assert.equal((await (await pausedHandle.resume()).wait()).environmentState,"running");
  const snapshot=await other.createSnapshot("node-native");await snapshot.wait();assert.equal((await c.getTemplate(snapshot.taskId)).kind,"snapshot");
  await c.deleteTemplate(snapshot.taskId);
  await other.renew(60000);assert.ok((await other.getCapabilities()).capabilities.httpService);await other.getMetrics();
  await other.files.writeBytes("native-server",readFileSync(process.env.ASB_HTTP_FIXTURE),{mode:0o755});
  const server=await other.commands.run(["./native-server","8080"],{background:true});
  assert.equal((await other.requestService(8080,{path:"/health"})).body.toString(),"harness-ok");
  const endpoint=await other.getEndpoint(8080);const proxied=await fetch(endpoint.url+"/health",{headers:endpoint.headers});assert.equal(proxied.status,200);await proxied.text();
  const ws=await other.connectService(8080,"/ws");const echoed=new Promise((yes,no)=>{ws.addEventListener("message",e=>yes(e.data),{once:true});ws.addEventListener("error",no,{once:true});});ws.send("node-websocket");assert.equal(await echoed,"node-websocket");ws.close();
  const terminal=await other.openTerminal({argv:["sh","-c","test -t 0 && printf node-pty; sleep 20"]});await terminal.connect();let terminalOut="";for await(const event of terminal.events()){if(event.data)terminalOut+=event.data.toString();if(terminalOut.includes("node-pty"))break;}assert.match(terminalOut,/node-pty/);await terminal.close();
  await other.commands.interrupt(server.id);
  for(let i=0;i<70&&(await other.commands.getCommandStatus(server.id)).running;i++)await new Promise(r=>setTimeout(r,150));
  await other.files.remove("native",{recursive:true});
  await assert.rejects(
    other.commands.run(["echo", "different"], opts),
    (e) => e.status === 409,
  );
  const shell = await other.commands.createSession();
  await other.commands.runInSession(shell, "export FOO=node");
  assert.equal(
    (await other.commands.runInSession(shell, 'echo "$FOO"')).logs.stdout[0]
      .text,
    "node",
  );
  await other.commands.deleteSession(shell);
  const bg = await other.commands.run(["sleep", "25"], { background: true });
  assert.equal((await other.commands.getCommandStatus(bg.id)).running, true);
  await other.commands.interrupt(bg.id);
} finally {
  assert.equal((await (await box.destroy()).wait()).state, "confirmed");
}

const defaultsClient = new SandboxClient({
  baseUrl: process.env.ASB_TEST_URL,
  projectId: "sdk-defaults",
  token: process.env.ASB_DEFAULTS_TOKEN,
});
const copied = await defaultsClient.session("node-source").createContainer({
  cpu: 0.125,
  workspaceSource: {
    kind: "git",
    repository: process.env.ASB_SOURCE_PATH,
    commit: process.env.ASB_SOURCE_COMMIT,
  },
});
try {
  const actual = await defaultsClient.json("GET", "/environments/" + copied.id);
  assert.equal(actual.resources.memoryGib, 0.15);
  assert.equal(actual.resources.diskGib, 2);
  assert.equal(
    (await copied.commands.run(["./run.sh"])).logs.stdout[0].text,
    "SDK-SOURCE",
  );
} finally {
  await (await copied.destroy()).wait();
}
console.log("Node defaults and executable Git source verified");
