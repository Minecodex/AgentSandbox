import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { initialStore } from "../src/fixtures.ts";
import { createInstance } from "../src/control.ts";
import { defaultRequest } from "../src/model.ts";
import { submitWithWait } from "../src/workspace-queue.ts";

const project="agent-lab",managerId="mgr-lab-docker",key="agent-sandbox-demo-v1:manager-state";
test("a busy sandbox can terminate from the actual offline page and exposes pending versus confirmed release without hiding the queue",async(t)=>{
  const wall=Date.now(),base={...initialStore(),runs:[],instances:[],sessions:[],providerObjects:[],queue:[],lastTickWall:wall};
  const box=createInstance(base,{project,managerId,backend:"docker",name:"Busy workspace",ttl:30});
  const q={...defaultRequest(project),managerId,instance:box.id,task:"inspect",needsDiff:false,scenario:"longRunning",session:"active-owner"};
  const active=submitWithWait(box.store,q,"active",undefined,wall);
  const queued=submitWithWait(active.store,{...q,session:"waiting-owner"},"waiting",undefined,wall);
  assert.ok(active.run&&queued.queued);
  const seed={...queued.store,managers:queued.store.managers.map(m=>m.id===managerId?{...m,state:"failed",detail:"offline"}:m)};
  const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||[
    "C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium",
  ].find(existsSync);
  const browser=await chromium.launch({executablePath,headless:true});t.after(()=>browser.close());
  const ctx=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:"reduce"});
  const p=await ctx.newPage(),faults=[];p.setDefaultTimeout(8000);
  p.on("pageerror",e=>faults.push(e.message));
  await p.route(/^https?:\/\//,r=>{faults.push(r.request().url());return r.abort();});
  await p.addInitScript(({key,seed})=>{if(!sessionStorage.getItem(key))sessionStorage.setItem(key,JSON.stringify(seed));},{key,seed});
  await p.goto(new URL("../index.html",import.meta.url).href+"#instances/"+box.id+"?project="+project);
  const ui=id=>p.getByTestId(id);
  await ui("terminate-box").waitFor();assert.equal(await ui("terminate-box").isEnabled(),true);
  await ui("terminate-box").click();
  assert.match(await p.getByRole("dialog").innerText(),/所有会话/);
  await ui("confirm-box-action").click();
  await ui("environment-release-receipt").waitFor();
  assert.match(await ui("environment-release-receipt").innerText(),/已受理，待确认/);
  await ui("environment-release-receipt").locator("summary").click();
  const receipt=JSON.parse(await ui("release-receipt-json").innerText());
  assert.equal(receipt.state,"pending");assert.equal(receipt.confirmed_at,null);
  assert.deepEqual(receipt.cancelled_queue,[queued.queued.id]);
  const before=await p.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),key);
  assert.equal(before.queue[0].state,"cancelled");
  assert.equal(before.instances[0].phase,"draining");
  await ui("query-release").click();await ui("release-query-time").waitFor();
  const after=await p.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),key);
  assert.equal(after.instances[0].release.requestedAt,before.instances[0].release.requestedAt);
  assert.equal(after.runs.length,1);assert.equal(after.providerObjects[0].commands.length,1);
  if(process.env.SDK_QA_DIR){mkdirSync(process.env.SDK_QA_DIR,{recursive:true});await p.screenshot({path:process.env.SDK_QA_DIR+"/release-pending-desktop.png",fullPage:true});}
  // Restore the same manager, then reload the saved page as a fresh client.
  await Promise.all([
    p.waitForNavigation({waitUntil:"load"}),
    p.evaluate(({key,managers})=>{const s=JSON.parse(sessionStorage.getItem(key));s.managers=managers;sessionStorage.setItem(key,JSON.stringify(s));location.reload();},{key,managers:base.managers}),
  ]);
  try {
    await p.waitForFunction(({key,id})=>typeof JSON.parse(sessionStorage.getItem(key)).instances.find(v=>v.id===id)?.release?.confirmedAt==="number",{key,id:box.id});
  } catch(error) {
    console.log("release recovery diagnostic",await p.evaluate(({key,id,managerId})=>{
      const s=JSON.parse(sessionStorage.getItem(key));
      return {clock:s.clock,lastTickWall:s.lastTickWall,manager:s.managers.find(m=>m.id===managerId),box:s.instances.find(b=>b.id===id),runs:s.runs.map(r=>({phase:r.phase,cancel:r.cancel,release:r.release,material:r.material?.status})),providers:s.providerObjects};
    },{key,id:box.id,managerId}));
    throw error;
  }
  await ui("environment-release-receipt").locator("summary").click();
  const done=JSON.parse(await ui("release-receipt-json").innerText());
  assert.equal(done.state,"confirmed");assert.equal(done.command_stop_confirmed,true);
  const store=await p.evaluate(key=>JSON.parse(sessionStorage.getItem(key)),key);
  assert.equal(store.instances[0].phase,"terminated");assert.equal(store.providerObjects[0].state,"deleted");
  assert.equal(store.providerObjects[0].commands.length,1);assert.equal(store.runs[0].phase,"cancelled");
  await ui("locale").click();await ui("theme").click();await p.setViewportSize({width:390,height:844});
  await ui("environment-release-receipt").waitFor();
  assert.match(await ui("environment-release-receipt").innerText(),/Backend release confirmed/);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.SDK_QA_DIR)await p.screenshot({path:process.env.SDK_QA_DIR+"/release-confirmed-mobile.png",fullPage:true});
  assert.deepEqual(faults,[]);
});
