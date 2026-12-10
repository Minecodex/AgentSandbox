"""Crash recovery never repeats initialization, and a reconnect observes the original PTY."""
import asyncio,json,subprocess,uuid
from pathlib import Path
from agentsandbox import SandboxClient
run=json.loads(Path('artifacts/live/run.json').read_text());client=SandboxClient(base_url=run['url'],project_id='acceptance',token=run['token'])
async def poll(read,check,seconds=75):
    async def loop():
        while True:
            try:
                value=await read()
                if check(value):return value
            except Exception:pass
            await asyncio.sleep(.25)
    return await asyncio.wait_for(loop(),seconds)
async def main():
    sid='init-recovery-'+uuid.uuid4().hex[:10];session=client.session(sid,labels=[{'key':'title','value':'Recover original initialization'}]);key='create-'+sid
    body={'name':sid,'session_id':sid,'session_labels':session.labels,'environment':{'runtime':'docker','manager_id':'test-docker','artifact':{'kind':'image','ref':'rust:1.97.1-slim-bookworm'},'resources':{'cpu':.25,'memory_gib':.2,'disk_gib':1},'initialization':{'commands':[{'type':'exec','argv':['sh','-c','printf once >> init.txt; sleep 8']}],'timeout_ms':20000}}}
    value=await client.transport.json('POST','/environments',body,key=key);id=value.sandbox_id;box=None
    try:
        async def info():return await client.transport.json('GET','/environments/'+id)
        await poll(info,lambda v:v.initialization.state=='running')
        await asyncio.to_thread(subprocess.run,['node','tests/restart-live.mjs'],check=True)
        ready=await poll(info,lambda v:v.state=='running')
        box=await session.connect(id);assert await box.files.read_text('init.txt')=='once'
        assert ready.create_session_id==sid and ready.initialization.trace.trace_id
        assert ready.initialization.steps[0].trace.parent_span_id==ready.initialization.trace.span_id
        assert (await client.transport.json('POST','/environments',body,key=key)).sandbox_id==id
        terminal=await box.open_terminal(argv=['sh','-c','test -t 0; printf before; sleep 60'])
        await terminal.connect()
        async def marker():
            async for e in terminal.events():
                if b'before'in e.get('data',b''):return
        await asyncio.wait_for(marker(),10);cursor=terminal.cursor
        await asyncio.to_thread(subprocess.run,['node','tests/restart-live.mjs'],check=True)
        await poll(lambda:box.commands.get_command_status(terminal.id),lambda v:v.running)
        await terminal.connect(cursor=cursor)
        assert terminal.cursor==cursor
        await terminal.close()
        initialization=await client.transport.json('GET','/sessions/'+sid+'/initializations');assert initialization['items'][0].sandbox_id==id
        print('PASS server/Runner restart: initialization once only, original PTY survives, fresh ticket resumes cursor, trace and session binding retained')
    finally:
        if box:await(await box.kill()).wait()
        else:await client.transport.json('DELETE','/environments/'+id)
        await client.close()
asyncio.run(main())
