"""Original binding, initialization concurrency, volume quota and ticket revocation regressions."""
import asyncio,json,uuid
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from websockets.exceptions import ConnectionClosed
from agentsandbox import SandboxClient,ApiError
run=json.loads(Path('artifacts/live/run.json').read_text());project='runtime-policy-'+uuid.uuid4().hex[:8]
def admin(method,path,body=None):
    req=Request(run['url']+path,method=method,data=None if body is None else json.dumps(body).encode(),headers={'Authorization':'Bearer '+run['admin'],'Content-Type':'application/json'})
    with urlopen(req,timeout=20)as r:return json.load(r)
async def poll(read,check):
    async def loop():
        while True:
            v=await read()
            if check(v):return v
            await asyncio.sleep(.2)
    return await asyncio.wait_for(loop(),60)
async def main():
    admin('POST','/admin/projects',{'id':project,'name':'Runtime policy regression','config':{'manager_ids':['test-docker'],'default_manager_id':'test-docker','parallel':1,'persistent_storage_gib':1,'stream_parallel':1}})
    key=admin('POST','/admin/projects/'+project+'/keys',{})
    client=SandboxClient(base_url=run['url'],project_id=project,token=key['token']);root=SandboxClient(base_url=run['url'],project_id=project,token=run['admin']);session=client.session('policy-session');volumes=[];ids=[]
    spec={'runtime':'docker','manager_id':'test-docker','artifact':{'kind':'image','ref':'rust:1.97.1-slim-bookworm'},'resources':{'cpu':.25,'memory_gib':.2,'disk_gib':1}}
    try:
        v=await client.create_volume('quota-volume','test-docker',.75);volumes.append(v.id);await client.wait_volume(v.id)
        try:await client.create_volume('over-quota','test-docker',.5)
        except ApiError as e:assert e.code=='VolumeQuotaExceeded'
        else:raise AssertionError('persistent quota bypassed')
        manager=next(m for m in admin('GET','/admin/managers')['items'] if m['id']=='test-docker')
        config=manager['config'];changed={**config,'node_stats_proxy':not config.get('node_stats_proxy',False)}
        fingerprint=Path('artifacts/live/docker-runner.fingerprint').read_text().strip()
        def update_manager(c):return admin('POST','/admin/managers',{'id':manager['id'],'name':manager['name'],'kind':'docker','fingerprint':fingerprint,'config':c})
        original=await client.get_volume(v.id);update_manager(changed)
        async def manager_online():return next(m for m in admin('GET','/admin/managers')['items']if m['id']=='test-docker')
        await poll(manager_online,lambda m:m['online'])
        rotated=await client.get_volume(v.id);assert rotated.native_uid==original.native_uid and rotated.revision>original.revision
        try:update_manager({**changed,'endpoint':'https://replacement.invalid'})
        except HTTPError as e:assert e.code==409
        else:raise AssertionError('retained volume moved to an unrelated endpoint')
        update_manager(config);await poll(manager_online,lambda m:m['online'])
        waiting=await session.create_container(**{'manager_id':'test-docker','image':spec['artifact']['ref'],'cpu':.25,'memory_gib':.2,'disk_gib':1});ids.append(waiting.id)
        initialized=await client.transport.json('POST','/environments',{'name':'slow-init','session_id':session.id,'environment':{**spec,'initialization':{'commands':[{'type':'exec','argv':['sh','-c','sleep 6; printf ready']}],'timeout_ms':10000}}},key='slow-init');ids.append(initialized.sandbox_id)
        try:await client.transport.json('POST','/environments',{'name':'parallel-init','environment':{**spec,'initialization':{'commands':[{'type':'exec','argv':['pwd']}]}}},key='parallel-init')
        except ApiError as e:assert e.code=='ConcurrencyLimit'
        else:raise AssertionError('initialization bypassed concurrency')
        try:await waiting.commands.run(['pwd'])
        except ApiError as e:assert e.code=='ConcurrencyLimit'
        else:raise AssertionError('normal command bypassed initialization reservation')
        await poll(lambda:client.transport.json('GET','/environments/'+initialized.sandbox_id),lambda v:v.state=='running')
        await(await(await session.connect(initialized.sandbox_id)).kill()).wait();ids.remove(initialized.sandbox_id)
        await waiting.files.write_bytes('http-server',Path('artifacts/bin/harness-http-server').read_bytes(),mode=0o755)
        job=await waiting.commands.run(['./http-server','8080'],opts={'background':True})
        ticket=await waiting.open_channel(port=8080)
        socket=await waiting.connect_service(8080,'/ws')
        def get(url):
            with urlopen(url,timeout=20)as r:return r.read()
        try:await asyncio.to_thread(get,ticket.url+'/health')
        except HTTPError as e:assert e.code==429
        else:raise AssertionError('stream concurrency limit bypassed')
        admin('DELETE','/admin/projects/'+project+'/keys/'+key['id'])
        try:await asyncio.wait_for(socket.recv(),10)
        except ConnectionClosed:pass
        else:raise AssertionError('revoked credential left channel open')
        try:await asyncio.to_thread(get,ticket.url+'/health')
        except HTTPError as e:assert e.code==403
        else:raise AssertionError('revoked credential ticket accepted')
        box=await root.session(session.id).connect(waiting.id);await(await box.kill()).wait();ids.remove(waiting.id)
        failed=await root.transport.json('POST','/environments',{'name':'failed-init','session_id':session.id,'environment':{**spec,'initialization':{'commands':[{'type':'exec','argv':['sh','-c','exit 17']}],'timeout_ms':10000}}},key='failed-init');ids.append(failed.sandbox_id)
        done=await poll(lambda:root.transport.json('GET','/environments/'+failed.sandbox_id),lambda v:v.state=='terminated')
        assert done.initialization.state=='failed' and done.failure.code=='InitializationFailed'
        assert done.initialization.steps[0].receipt.exit_code==17
        print('PASS initialization concurrency, ordinary command admission, storage quota, stream limits, credential revocation and failed-init original cleanup')
    finally:
        for id in ids:
            value=await root.transport.json('GET','/environments/'+id)
            if value.state=='running':await(await(await root.session('cleanup').connect(id)).kill()).wait()
            elif value.state!='terminated':await root.transport.json('DELETE','/environments/'+id)
        for id in volumes:await root.delete_volume(id);await root.wait_volume(id,state='deleted')
        await client.close();await root.close()
asyncio.run(main())
