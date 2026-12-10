"""Native lifecycle acceptance for self-developed harnesses; all created resources are scoped and released."""
import asyncio, json, uuid, base64, os
from pathlib import Path
from datetime import timedelta
from agentsandbox import SandboxClient, ApiError, RunCommandOpts
from urllib.request import Request,urlopen

run=json.loads(Path(os.environ.get('ASB_TEST_STATE','artifacts/live/run.json')).read_text())
client=SandboxClient(base_url=run['url'],project_id='acceptance',token=run['token'])
def api(path):
    with urlopen(Request(run['url']+path,headers={'Authorization':'Bearer '+run['token']})) as r:return json.load(r)

async def until(read,check,seconds=60):
    async def loop():
        while True:
            value=await read()
            if check(value):return value
            await asyncio.sleep(.25)
    return await asyncio.wait_for(loop(),seconds)

async def main():
    suffix=uuid.uuid4().hex[:10]
    session=client.session('runtime-'+suffix,labels=[{'key':'title','value':'Harness runtime acceptance'},{'key':'suite','value':'runtime'}])
    box=None; volume=None; warm=None; boxes=[];template=None
    base=dict(manager_id='test-docker',image='rust:1.97.1-slim-bookworm',cpu=.25,memory_gib=.15,disk_gib=1)
    try:
        volume=await client.create_volume('workspace-'+suffix,'test-docker',.25,idempotency_key='volume-'+suffix)
        assert (await client.create_volume('workspace-'+suffix,'test-docker',.25,idempotency_key='volume-'+suffix)).id==volume.id
        await client.wait_volume(volume.id)
        box=await session.create_container(**base,workspace_volume={'id':volume.id},initialization={'commands':[{'type':'exec','argv':['sh','-c','printf initialized > ready.txt']}],'timeout_ms':10000})
        boxes.append(box)
        assert (await box.get_info()).initialization.state=='ready'
        assert await box.files.read_text('ready.txt')=='initialized'
        await box.files.write_text('ready.txt','changed-after-init')
        snapshot=await box.create_snapshot('persist-'+suffix);await snapshot.wait()
        clone=await session.create_from_template(template_id=snapshot.task_id);boxes.append(clone)
        assert await clone.files.read_text('ready.txt')=='changed-after-init'
        assert not (await clone.get_info()).get('workspace_volume')
        await(await clone.kill()).wait();boxes.remove(clone)
        await box.files.write_text('ready.txt','initialized')
        try:await client.delete_volume(volume.id)
        except ApiError as e:assert e.code=='VolumeInUse'
        else:raise AssertionError('in-use volume deleted')
        terminal=await box.open_terminal(opts=RunCommandOpts(idempotency_key='terminal-'+suffix))
        await terminal.connect();await terminal.resize(101,37);await terminal.write("test -t 0 && stty size && printf 'PTY-OK\\n'\n")
        async def read_marker(t,marker):
            output=b''
            async for event in t.events():
                output+=event.get('data',b'')
                if marker in output:return output
            raise AssertionError('terminal closed before marker')
        output=await asyncio.wait_for(read_marker(terminal,b'37 101'),15)
        assert b'37 101' in output
        cursor=terminal.cursor;await terminal.disconnect()
        assert (await box.commands.get_command_status(terminal.id)).running
        await terminal.connect(cursor=cursor);await terminal.write("printf 'RECONNECTED\\n'\n")
        assert b'RECONNECTED' in await asyncio.wait_for(read_marker(terminal,b'RECONNECTED'),15)
        await terminal.close()
        await until(lambda:box.commands.get_command_status(terminal.id),lambda v:not v.running)
        await (await box.kill()).wait();boxes.remove(box)
        box=await session.create_container(**base,workspace_volume={'id':volume.id})
        boxes.append(box);assert await box.files.read_text('ready.txt')=='initialized'
        await (await box.kill()).wait();boxes.remove(box)
        readonly=await session.create_container(**base,workspace_volume={'id':volume.id,'read_only':True});boxes.append(readonly)
        assert await readonly.files.read_text('ready.txt')=='initialized'
        assert (await readonly.commands.run(['sh','-c','echo bad > ready.txt'])).exit_code!=0
        await (await readonly.kill()).wait();boxes.remove(readonly)
        await client.delete_volume(volume.id);await client.wait_volume(volume.id,state='deleted');volume=None
        template=await client.publish_template('warm-'+suffix,{'runtime':'docker','manager_id':'test-docker','artifact':{'kind':'image','ref':base['image']},'resources':{'cpu':.25,'memory_gib':.15,'disk_gib':1},'initialization':{'commands':[{'type':'exec','argv':['sh','-c','printf warm > ready.txt']}],'timeout_ms':10000}})
        warm=await client.configure_prewarm(name='warm-'+suffix,template_id=template.id,manager_id='test-docker',desired=1,ttl_minutes=5)
        await until(client.list_prewarm,lambda v:any(w.id==warm.id and w.ready==1 for w in v["items"]))
        acquired=await session.acquire_warm(warm.id,idempotency_key='warm-'+suffix);boxes.append(acquired)
        assert (await session.acquire_warm(warm.id,idempotency_key='warm-'+suffix)).id==acquired.id
        assert await acquired.files.read_text('ready.txt')=='warm'
        await acquired.files.write_text('ready.txt','dirty')
        await (await acquired.kill()).wait();boxes.remove(acquired)
        await until(client.list_prewarm,lambda v:any(w.id==warm.id and w.ready==1 for w in v["items"]))
        second=await session.acquire_warm(warm.id);boxes.append(second);assert second.id!=acquired.id
        assert await second.files.read_text('ready.txt')=='warm'
        print('PASS native PTY, disconnect/reconnect, dimensions, stop; initialized persistent and read-only volumes; atomic single-use prewarm')
    finally:
        if warm:
            await client.delete_prewarm(warm.id)
        for box in boxes:
            await (await box.kill()).wait()
        if volume:
            await client.delete_volume(volume.id);await client.wait_volume(volume.id,state='deleted')
        if template: await client.delete_template(template.id)
        await client.close()

asyncio.run(main())
