import {test} from 'node:test';
import assert from 'node:assert/strict';
import {connectionDefaults,connectionIssue,declaredProfiles} from '../src/infrastructure.ts';
import {providerPolicy,providerLaunchIssue} from '../src/provider-policy.ts';
test('native managers advertise configured isolated container handlers independently',()=>{
 const config={...connectionDefaults('docker'),gvisorHandler:'runsc',kataHandler:'kata'};
 const m={kind:'docker',name:'native',clusterId:'core',config};
 assert.equal(connectionIssue(m),null);assert.deepEqual(declaredProfiles(m),['docker','gvisor','kata']);
 assert.equal(providerLaunchIssue(m,{backend:'windows'}),'managerRuntime');
});
test('legacy external lifecycle endpoints cannot silently become native managers',()=>{
 const m={kind:'windows',config:{...connectionDefaults('windows'),adapter:'external',mode:'lifecycle'}};
 assert.equal(connectionIssue(m),'mode');assert.deepEqual(providerPolicy(m).runtimes,[]);
 const native={kind:'windows',config:connectionDefaults('windows')};
 assert.equal(providerLaunchIssue(native,{backend:'windows',image:'imported-vhdx',size:{cpu:1,memory:2,disk:8}}),null);
});
