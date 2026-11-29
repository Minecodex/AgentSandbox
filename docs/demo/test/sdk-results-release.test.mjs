import assert from "node:assert/strict";
import { test } from "node:test";
import { initialStore, restoreStore } from "../src/fixtures.ts";
import { advanceToSshCheck, changeInstance, createInstance, expireInstances, tick } from "../src/control.ts";
import { advance, allocated, defaultRequest, holdsLease, languages } from "../src/model.ts";
import { submitWithWait } from "../src/workspace-queue.ts";
import { submitPlatformRequest } from "../src/admission.ts";
import { getSdkExecution } from "../src/sdk-contract.ts";
import { executionOutputs } from "../src/sdk-outputs.ts";
import { ClientWaitTimeout } from "../src/sdk-observer.ts";
import { sdkEnvironment } from "../src/sdk-lifecycle.ts";
import { getEnvironmentRelease } from "../src/environment-release.ts";
import { finishOutputUpload, outputDigest, pendingOutputUploads } from "../src/operation-outputs.ts";
import { createShellSession } from "../src/shell-sessions.ts";
import { snippet } from "../src/sdk-examples.ts";
import { pruneSessionHistory } from "../src/session-retention.ts";

const project="agent-lab", managerId="mgr-lab-docker", wall=1_000_000;
const fresh=()=>({...initialStore(),runs:[],instances:[],providerObjects:[],queue:[],sessions:[],lastTickWall:wall});
const req=(extra={})=>({...defaultRequest(project),managerId,task:"inspect",needsDiff:false,...extra});
function workspace() {
  const created=createInstance(fresh(),{project,managerId,name:"release target",backend:"docker",ttl:30});
  assert.ok(created.id,created.error);
  return {s:created.store,id:created.id,q:req({instance:created.id})};
}
const key=s=>s.projects.find(p=>p.id===project).keys.find(k=>k.active).id;

test("confirmed nonzero is an Execution result; SSH policy exit 1 retains unknown-remote provenance",()=>{
  const {s,q}=workspace();
  const started=submitWithWait(s,{...q,scenario:"failure"},"nonzero",undefined,wall);
  const read=getSdkExecution(advance(started.store,wall+6000),project,started.run.id);
  assert.equal(read.state,"ready");
  assert.equal(read.value.exitCode,1);
  assert.equal(read.value.error.source,"executor");
  assert.equal(read.value.error.remoteExitConfirmed,true);
  assert.equal(read.value.error.remoteExitCode,1);
  assert.ok(read.value.logs.stdout.length);
  const ssh=submitWithWait(fresh(),req({backend:"ssh",managerId:"mgr-lab-ssh",scenario:"disconnect",
    connection:{host:"lab.example.invalid",credentialRef:"vault/lab/ssh",trustRef:"trust/lab/hosts"}}),"ssh",undefined,wall);
  assert.ok(ssh.run,ssh.error);
  let state=tick(ssh.store,wall+1700);
  for(let i=0;i<12&&state.runs[0].phase==="unknown";i++)state=advanceToSshCheck(state,ssh.run.id,wall+1700);
  const policy=getSdkExecution(state,project,ssh.run.id).value;
  assert.equal(policy.exitCode,1);
  assert.equal(policy.error.code,"ssh_retries_exhausted");
  assert.equal(policy.error.source,"policy");
  assert.equal(policy.error.remoteExitConfirmed,false);
  assert.equal(policy.error.remoteExitCode,null);
  assert.match(policy.error.message,/remote process outcome is unknown/);
  assert.doesNotMatch(policy.error.message,/original command failed/);
});

test("outputs wait settles every declared file and a failed first item cannot hide ready siblings after cleanup",async()=>{
  const s=fresh(),credential=key(s);
  const result=submitPlatformRequest(s,req({credential,outputs:[{path:"missing.bin",required:true},{path:"notes.md",required:true}]}),"outputs",undefined,wall);
  let state=advance(result.store,wall+6000);
  const handle=executionOutputs(()=>state,project,result.run.id,credential);
  assert.equal(state.runs[0].exitCode,0);
  assert.equal(state.providerObjects[0].state,"deleted");
  assert.equal(handle.list().state,"failed");
  assert.equal(handle.list().settled,false,"known required failure does not hide an upload still pending");
  const before=JSON.stringify(state);
  await assert.rejects(handle.wait({timeoutMs:0}),e=>e instanceof ClientWaitTimeout&&e.snapshot.files.length===2);
  assert.equal(JSON.stringify(state),before);
  for(const job of pendingOutputUploads(state))state=finishOutputUpload(state,job,await outputDigest(job.base64));
  const report=await handle.wait({timeoutMs:0});
  assert.equal(report.state,"failed");assert.equal(report.settled,true);
  assert.deepEqual(report.files.map(f=>f.status),["missing","ready"]);
  const downloads=[];
  for(const file of report.files)downloads.push(await handle.download(file.path));
  assert.equal(downloads[0].downloadStatus,"unavailable");
  assert.equal(downloads[1].downloadStatus,"downloaded");
  assert.ok(downloads[1].bytes instanceof Uint8Array);
  const tampered={...state,outputBlobs:state.outputBlobs.map(b=>({...b,base64:"AA=="}))};
  const bad=await executionOutputs(()=>tampered,project,result.run.id,credential).download("notes.md");
  assert.equal(bad.downloadStatus,"failed");assert.equal(bad.reason,"integrity");
  assert.throws(()=>executionOutputs(()=>state,"atlas-search",result.run.id,credential).list(),/credential/);
  state={...state,clock:state.clock+8*24*60*60*1000};
  await assert.rejects(handle.wait(),/expired/);
});

test("box kill drains foreground and background across sessions, cancels the queue atomically, and releases capacity only on confirmation",()=>{
  const {s,id,q}=workspace(),box=s.instances[0];
  const bg=submitWithWait(s,{...q,background:true,scenario:"longRunning",session:"background-owner"},"background",undefined,wall);
  const fg=submitWithWait(bg.store,{...q,scenario:"longRunning",session:"foreground-owner"},"foreground",undefined,wall+10);
  assert.ok(bg.run&&fg.run,fg.error);
  const queued=submitWithWait(fg.store,{...q,session:"queued-owner",waitTimeoutMs:30000},"queued",undefined,wall+20);
  assert.ok(queued.queued,queued.error);
  const result=changeInstance(queued.store,project,id,"terminate");
  assert.equal(result.error,undefined);assert.equal(result.release.state,"pending");
  assert.equal(result.store.queue.find(w=>w.id===queued.queued.id).state,"cancelled");
  assert.equal(result.store.instances[0].phase,"draining");
  assert.deepEqual(allocated(result.store,box.resourceId),box.size);
  assert.equal(result.store.runs.filter(r=>r.receipt.cancel==="requested").length,2);
  assert.deepEqual(new Set(result.release.affectedOperations),new Set([bg.run.id,fg.run.id]));
  assert.ok(submitWithWait(result.store,q,"new",undefined,wall+30).error);
  const count=result.store.providerObjects[0].commands.length;
  let done=tick(result.store,wall+1000);done=tick(done,wall+1200);
  const receipt=getEnvironmentRelease(done,project,id);
  assert.equal(receipt.state,"confirmed");assert.ok(receipt.confirmedAt>=receipt.requestedAt);
  assert.equal(receipt.commandStopConfirmed,true);
  assert.equal(done.instances[0].phase,"terminated");
  assert.deepEqual(allocated(done,box.resourceId),{cpu:0,memory:0,disk:0});
  assert.equal(done.providerObjects[0].commands.length,count,"no queued or replacement command is dispatched");
  assert.equal(done.runs.some(holdsLease),false);
  const again=changeInstance(done,project,id,"terminate");
  assert.equal(again.store,done);assert.deepEqual(again.release,receipt);
  assert.equal(getEnvironmentRelease(done,"atlas-search",id),null);
});

test("offline foreground release survives reload, retains Shell state until proof, and retries only the original binding",()=>{
  const {s,id,q}=workspace();
  const shell=createShellSession(s,project,id);
  const seeded={...shell.store,shellSessions:shell.store.shellSessions.map(row=>({...row,env:{KEEP:"original"}}))};
  const started=submitWithWait(seeded,{...q,task:"shell",shellSessionId:shell.id,shellCommand:'echo "$KEEP"',scenario:"longRunning"},"shell",undefined,wall);
  const offline={...started.store,managers:started.store.managers.map(m=>m.id===managerId?{...m,state:"failed"}:m)};
  const release=changeInstance(offline,project,id,"terminate");
  assert.equal(release.release.state,"pending");assert.equal(release.release.reason,"backend_unavailable");
  assert.equal(release.store.shellSessions[0].phase,"closing");
  assert.deepEqual(release.store.shellSessions[0].env,{KEEP:"original"});
  const reloaded=restoreStore(JSON.stringify(release.store));
  const recovered={...reloaded,managers:s.managers};
  const replaced={...recovered,providerObjects:recovered.providerObjects.map(o=>({...o,creationKey:"foreign-instance"}))};
  const wrong=changeInstance(replaced,project,id,"terminate");
  assert.equal(wrong.release.state,"pending");assert.equal(wrong.release.reason,"identity_mismatch");
  assert.equal(wrong.store.providerObjects[0].commands[0].state,"running");
  let done=tick(recovered,wall+1000);done=tick(done,wall+2000);
  assert.equal(getEnvironmentRelease(done,project,id).state,"confirmed");
  assert.equal(done.shellSessions[0].phase,"closed");assert.deepEqual(done.shellSessions[0].env,{});
});

test("destroy always closes local resources, release waits are read-only and bounded, and close alone leaves the box alive",async()=>{
  const {s,id,q}=workspace();let state=s;
  const local=sdkEnvironment(()=>state,x=>{state=x;},project,id);
  local.close();assert.equal(local.closed,true);assert.equal(state,s);
  const started=submitWithWait(state,{...q,scenario:"longRunning"},"active",undefined,wall);
  state={...started.store,managers:started.store.managers.map(m=>m.id===managerId?{...m,state:"failed"}:m)};
  const owner=sdkEnvironment(()=>state,x=>{state=x;},project,id),receipt=owner.destroy();
  assert.equal(owner.closed,true);assert.equal(receipt.state,"pending");
  const before=JSON.stringify(state);
  await assert.rejects(receipt.wait({timeoutMs:0}),e=>e instanceof ClientWaitTimeout&&e.snapshot.state==="pending");
  assert.equal(JSON.stringify(state),before);
  state=tick({...state,managers:s.managers},wall+1000);state=tick(state,wall+2000);
  assert.equal((await receipt.wait({timeoutMs:0})).state,"confirmed","receipt remains observable through the control plane after local close");
  const fail=sdkEnvironment(()=>state,()=>{throw new Error("transport failed");},project,id);
  assert.throws(()=>fail.destroy(),/transport failed/);assert.equal(fail.closed,true);
});

test("pure SSH release confirms only detachment after policy settlement, without claiming a remote exit or deleting a host",()=>{
  const created=createInstance(fresh(),{project,managerId:"mgr-lab-ssh",backend:"ssh",name:"user host",ttl:30,
    connection:{host:"lab.example.invalid",credentialRef:"vault/lab/ssh",trustRef:"trust/lab/hosts"}});
  assert.ok(created.id,created.error);
  const started=submitWithWait(created.store,req({instance:created.id,managerId:"mgr-lab-ssh",backend:"ssh",scenario:"disconnect"}),"ssh-release",undefined,wall);
  assert.ok(started.run,started.error);
  let state=tick(started.store,wall+1700);
  const asked=changeInstance(state,project,created.id,"terminate");
  assert.equal(asked.release.state,"pending");state=asked.store;
  for(let n=0;n<12&&state.runs[0].phase==="unknown";n++)state=advanceToSshCheck(state,started.run.id,wall+1700);
  const receipt=getEnvironmentRelease(state,project,created.id);
  assert.equal(receipt.state,"confirmed");assert.equal(receipt.action,"detach");
  assert.equal(receipt.commandStopConfirmed,false);
  assert.equal(state.providerObjects[0].state,"detached");
  assert.equal(state.runs[0].supervision.remoteExitConfirmed,false);
});

test("all language snippets use Execution.outputs and expose explicit release receipts without first-failure aborts",()=>{
  for(const language of languages){
    const code=snippet(req({language,outputs:[{path:"missing.bin",required:true},{path:"notes.md",required:true}]}),false,{lifetime:"workspace",lifecycleExample:true});
    assert.match(code,/execution\.[oO]utputs(?:\(\))?\.[wW]ait/);
    assert.match(code,/execution\.[oO]utputs(?:\(\))?\.[dD]ownload/);
    assert.doesNotMatch(code,/client\.[oO]perations|[Ww]ait[Ff]orOutputs|[Dd]elivery failed|required delivery failed/);
    assert.match(code,/release[^\n]*[kK]ill/);assert.match(code,/release\.[wW]ait/);
  }
});

test("box-wide release leaves other sandboxes and their pending queues alone",()=>{
  const {s,id,q}=workspace();
  const other=createInstance(s,{project,managerId,backend:"docker",name:"other",ttl:30});
  const a=submitWithWait(other.store,{...q,scenario:"longRunning"},"a",undefined,wall);
  const b=submitWithWait(a.store,{...q,instance:other.id,scenario:"longRunning"},"b",undefined,wall);
  const w=submitWithWait(b.store,{...q,instance:other.id},"other-queue",undefined,wall);
  assert.ok(w.queued);
  const stopped=changeInstance(w.store,project,id,"terminate");
  assert.equal(stopped.store.runs.find(r=>r.id===b.run.id).receipt.cancel,"none");
  assert.equal(stopped.store.queue.find(row=>row.id===w.queued.id).state,"waiting");
  assert.equal(stopped.store.instances.find(i=>i.id===other.id).phase,"running");
  assert.deepEqual(stopped.release.affectedOperations,[a.run.id]);
});

test("release bookkeeping drops an expired queue owner's IDs without ending another session's active release",()=>{
  const {s,id,q}=workspace();
  const active=submitWithWait(s,{...q,session:"still-active",scenario:"longRunning"},"active",undefined,wall);
  const wait=submitWithWait(active.store,{...q,session:"cancelled-owner"},"cancelled",undefined,wall);
  const offline={...wait.store,managers:wait.store.managers.map(m=>m.id===managerId?{...m,state:"failed"}:m)};
  const closing=changeInstance(offline,project,id,"terminate").store;
  assert.equal(closing.instances[0].release.cancelledQueue.length,1);
  const later=pruneSessionHistory({...closing,clock:closing.clock+8*24*60*60*1000});
  assert.equal(later.queue.length,0);assert.equal(later.runs[0].id,active.run.id);
  assert.deepEqual(later.instances[0].release.cancelledQueue,[]);
  assert.equal(getEnvironmentRelease(later,project,id).state,"pending");
});

test("explicit kill upgrades a naturally draining foreground workspace to original-command interruption",()=>{
  const {s,id,q}=workspace();
  const active=submitWithWait(s,{...q,scenario:"longRunning"},"ttl",undefined,wall);
  const draining=expireInstances({...active.store,clock:active.store.instances[0].expires});
  assert.equal(draining.instances[0].release.cause,"expire");
  assert.equal(draining.runs[0].receipt.cancel,"none");
  const asked=changeInstance(draining,project,id,"terminate");
  assert.equal(asked.store.instances[0].release.cause,"terminate");
  assert.equal(asked.store.runs[0].receipt.cancel,"requested");
  assert.equal(asked.release.state,"pending");
});
