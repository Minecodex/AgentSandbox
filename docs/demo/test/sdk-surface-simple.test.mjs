import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultRequest,languages} from '../src/model.ts';
import {snippet} from '../src/sdk-examples.ts';

const base={...defaultRequest('atlas-search'),task:'inspect',needsDiff:false,session:'sdk-simple'};
test('foreground examples return Execution directly and contain only the chosen invocation',()=>{
 for(const language of languages){
  const code=snippet({...base,language},true,{lifetime:'workspace'});
  assert.doesNotMatch(code,/\bjob\b|\.wait\(|\.Wait\(|session\.operation|session\.Operation/,language);
  assert.match(code,/execution|Execution/,language);
  assert.match(code,/commands(?:\(\))?\.run|Commands\.Run/,language);
  assert.doesNotMatch(code,/notes\.md|write_text|writeText|WriteText/,language+' must not add a later file write');
 }
});
test('one-shot examples are one public call with the original environment and trace context',()=>{
 for(const language of languages){
  const q={...base,language,managerId:'mgr-explicit',image:'python:3.12',metadata:{team:'search'},
   sessionLabels:[{key:'title',value:'keep title'}],labels:[{key:'phase',value:'check'}]};
  const code=snippet(q,false,{lifetime:'job'});
  assert.match(code,/run_once|runOnce|RunOnce/,language);
  assert.doesNotMatch(code,/session\.operation|session\.Operation|\.wait\(|\.Wait\(/,language);
  for(const value of ['mgr-explicit','python:3.12','team','search','keep title','phase'])assert.ok(code.includes(value),language+': '+value);
 }
});
test('command options carry distinct typed durations and keep local waiting inside the SDK',()=>{
 for(const language of languages){
  const q={...base,language,instance:'box-bound',runTimeoutMs:120000,waitTimeoutMs:0,background:true};
  const code=snippet(q,false,{lifetime:'workspace',clientWaitMs:1700});
  assert.match(code,/RunCommandOpts|clientWaitTimeoutMs/,language);
  assert.doesNotMatch(code,/asyncio\.(?:shield|create_task|wait_for)|Promise\.race|tokio::spawn|tokio::time::timeout|startupDone|startupTimer/,language);
  assert.match(code,/execution\.(?:id|ID)|execution\.Id/,language+' native ID');
  assert.doesNotMatch(code,/job\.command_id|job\.commandId|job\.CommandID/,language);
  const expected={Python:['timedelta','client_wait_timeout','queue_timeout'],Go:['time.Millisecond','ClientWaitTimeout','QueueTimeout'],Rust:['Duration::from_millis','client_wait_timeout','queue_timeout'],'Node.js':['clientWaitTimeoutMs','queueTimeoutMs','timeoutMs']}[language];
  for(const value of expected)assert.ok(code.includes(value),language+': '+value);
 }
});
test('an explicitly connected handle never becomes a disposable environment through an example toggle',()=>{
 for(const language of languages){
  const code=snippet({...base,language,instance:'user-owned-target',metadata:{team:'not-a-patch'}},false,{lifetime:'job'});
  assert.match(code,/user-owned-target/);
  assert.match(code,/[cC]onnect/);
  assert.doesNotMatch(code,/run_once|runOnce|RunOnce|kill\(|destroy\(|patch_?metadata/i);
 }
});
