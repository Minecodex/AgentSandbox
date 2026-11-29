import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright-core';
const entry=new URL('../index.html',import.meta.url).href;
test('SDK foreground and run_once examples match the rendered direct Execution contract',async(t)=>{
 const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||[
  'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium',
 ].find(existsSync);
 const browser=await chromium.launch({executablePath,headless:true});
 t.after(()=>browser.close());
 const context=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'});
 const p=await context.newPage(),faults=[];p.setDefaultTimeout(7000);
 p.on('pageerror',e=>faults.push(e.message));
 await p.route(/^https?:\/\//,r=>{faults.push(r.request().url());return r.abort();});
 const ui=id=>p.getByTestId(id);
 await p.goto(entry+'#sdk?project=atlas-search&session=sdk-surface-check');
 await ui('sdk-project').waitFor();
 for(const language of ['Python','Node.js','Go','Rust']){
  await ui('lang-'+language).click();
  const code=await ui('sdk-code').innerText();
  assert.doesNotMatch(code,/\bjob\b|\.wait\(|\.Wait\(/);
  assert.match(code,/execution|Execution/);
 }
 await ui('sdk-lifecycle-example').click();
 assert.match(await ui('sdk-code').innerText(),/close|Close/);
 assert.match(await ui('sdk-code').innerText(),/destroy|Destroy/);
 await ui('sdk-lifetime').selectOption('job');
 for(const language of ['Python','Node.js','Go','Rust']){
  await ui('lang-'+language).click();
  const code=await ui('sdk-code').innerText();
  assert.match(code,/run_once|runOnce|RunOnce/);
  assert.doesNotMatch(code,/session\.operation|session\.Operation|\.wait\(|\.Wait\(/);
 }
 assert.equal(await ui('sdk-lifecycle-example').count(),0);
 await ui('dispatch').click();
 await ui('behavior-result').locator('.sb-succeeded').waitFor();
 await ui('sdk-execution-result').locator('summary').click();
 const data=JSON.parse(await ui('sdk-execution-json').innerText());
 const store=await p.evaluate(()=>JSON.parse(sessionStorage.getItem('agent-sandbox-demo-v1:manager-state')));
 const run=store.runs.find(r=>r.request.session==='sdk-surface-check');
 assert.equal(data.id,run.receipt.commandId);
 assert.equal(data.operation_id,run.id);
 assert.notEqual(data.id,data.operation_id);
 assert.equal(data.exit_code,0);
 assert.equal(data.background,false);
 await ui('locale').click();await ui('theme').click();
 await p.setViewportSize({width:390,height:844});
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 if(process.env.SDK_QA_DIR)await p.screenshot({path:process.env.SDK_QA_DIR+'/sdk-direct-execution-mobile.png',fullPage:true});
 assert.deepEqual(faults,[]);
});
