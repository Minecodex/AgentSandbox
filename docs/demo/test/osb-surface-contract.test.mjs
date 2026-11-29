import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const spec = () => readFile(new URL('../../contracts/execution.openapi.json',import.meta.url),'utf8').then(JSON.parse);
test('command recovery contract uses sandbox and native command ID with incremental background logs',async()=>{
  const api=await spec(), schemas=api.components.schemas;
  const exec=schemas.Call.oneOf.find(call=>call.properties?.type?.const==='exec');
  assert.equal(exec.properties.background?.type,'boolean','background execution is an ordinary command mode');
  assert.ok(exec.properties.command&&exec.properties.argv,'shell text and native argv are explicit modes');
  const base='/projects/{projectId}/environments/{sandboxId}/commands/{commandId}';
  assert.ok(api.paths[base+'/status']?.get,'query the original command');
  assert.ok(api.paths[base+'/logs']?.get.parameters.some(param=>param.name==='cursor'));
  assert.ok(api.paths[base+'/logs'].get.responses['200'].headers['EXECD-COMMANDS-TAIL-CURSOR']);
  assert.ok(api.paths[base+'/interrupt']?.post,'interrupt never starts another command');
  assert.ok(schemas.Execution.properties.command_id,'the native command is available to reconnect');
});
test('metadata and native Shell sessions are separate from business labels and sessions',async()=>{
  const api=await spec(), schemas=api.components.schemas;
  assert.ok(schemas.Environment.properties.metadata,'sandbox metadata persists on its own object');
  assert.deepEqual(schemas.MetadataPatch.additionalProperties.type,['string','null']);
  const root='/projects/{projectId}/environments/{sandboxId}';
  assert.ok(api.paths[root+'/metadata']?.patch);
  assert.ok(api.paths[root+'/shell-sessions']?.post);
  assert.ok(api.paths[root+'/shell-sessions/{shellSessionId}']?.delete);
  const call=schemas.Call.oneOf.find(call=>call.properties?.type?.const==='shell.run');
  assert.ok(call.required.includes('shell_session_id'));
  assert.ok(call.required.includes('command'));
  assert.ok(schemas.Operation.properties.shell_session_id);
  assert.ok(schemas.Operation.properties.sandbox_metadata);
});
