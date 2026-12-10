"""Real SDK tool loop: inspect, edit, test, serve, observe, snapshot, resume and release."""
import asyncio, hashlib, json, os, subprocess, time, uuid
from pathlib import Path
from datetime import timedelta
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from agentsandbox import SandboxClient, RunCommandOpts, ApiError

run=json.loads(Path('artifacts/live/run.json').read_text(encoding='utf8'))
base=run['url']; project='acceptance'
client=SandboxClient(base_url=base,project_id=project,token=run['token'])
def api(method,path,body=None,admin=True):
    req=Request(base+path,method=method,headers={'Authorization':'Bearer '+(run['admin'] if admin else run['token']),'Content-Type':'application/json'},data=None if body is None else json.dumps(body).encode())
    with urlopen(req,timeout=30) as res:return json.load(res)

async def main():
    session_id='harness-'+uuid.uuid4().hex[:12]
    session=client.session(session_id,labels=[{'key':'title','value':'Self-developed harness tool loop'},{'key':'suite','value':'native-harness'}])
    box=await session.create_container(manager_id='test-docker',image='rust:1.97.1-slim-bookworm',cpu=.25,memory_gib=.25,disk_gib=1,envs={'BASE':'sandbox'})
    original_deadline=(await box.get_info()).expires_at
    try:
        assert (await box.get_capabilities())['capabilities']['http_service']
        await box.files.write_files([
            {'path':'src/app.sh','data':'printf broken','mode':0o755,'parents':True},
            {'path':'test.sh','data':'test "$(sh src/app.sh)" = repaired','mode':0o755},
        ],RunCommandOpts(idempotency_key=session_id+'-batch'))
        before=await box.commands.run(['sh','test.sh'])
        assert before.exit_code==1
        assert 'broken' in await box.files.read_text('/workspace/src/app.sh')
        info=await box.files.stat('src/app.sh')
        assert info.mode==0o755
        await box.files.write_text('src/app.sh','printf repaired',expected_version=info.version)
        assert (await box.files.stat('src/app.sh')).mode==0o755
        after=await box.commands.run(['sh','test.sh'],opts=RunCommandOpts(labels=[{'key':'stage','value':'test-repaired'}]))
        assert after.exit_code==0
        try: await box.files.write_text('src/app.sh','stale',expected_version=info.version)
        except ApiError as e: assert e.code=='ExecutorError'
        else: raise AssertionError('Stale file version was accepted')
        assert (await box.files.search('*.sh')).entries
        assert len((await box.files.list_directory('src')).entries)==1
        await box.files.rename('src/app.sh','src/main.sh')
        await box.files.chmod('src/main.sh',0o700)
        assert (await box.files.stat('src/main.sh')).mode==0o700
        await box.files.mkdir('tmp/deep',parents=True)
        binary=bytes(range(256))*9000
        await box.files.write_bytes('tmp/deep/data.bin',binary)
        assert await box.files.read_bytes('tmp/deep/data.bin')==binary
        assert await box.files.read_bytes('tmp/deep/data.bin',offset=1048500,limit=100)==binary[1048500:1048600]
        await box.files.remove('tmp',recursive=True)
        try:await box.files.read_text('../outside')
        except ValueError:pass
        else:raise AssertionError('Path traversal accepted')
        env=await box.commands.run(['sh','-c','printf "%s/%s" "$BASE" "$CALL"'],opts=RunCommandOpts(envs={'CALL':'step'}))
        assert env.logs.stdout[0].text=='sandbox/step'
        shell=await box.commands.create_session()
        assert (await box.commands.run_in_session(shell,'printf "$BASE"')).logs.stdout[0].text=='sandbox'
        assert (await box.commands.run_in_session(shell,'printf "$CALL"',RunCommandOpts(envs={'CALL':'temporary'}))).logs.stdout[0].text=='temporary'
        assert not (await box.commands.run_in_session(shell,'printf "$CALL"')).logs.stdout
        fixture=Path('artifacts/bin/harness-http-server').read_bytes()
        await box.files.write_bytes('http-server',fixture,mode=0o755)
        background=await box.commands.run(['./http-server','8080'],opts=RunCommandOpts(background=True))
        for _ in range(15):
            try:
                response=await box.request_service(8080,path='/health')
                if response.status==200: break
            except ApiError: await asyncio.sleep(.15)
        else:raise AssertionError('Background service never became healthy')
        assert response.body==b'harness-ok'
        assert (await box.request_service(8080,path='/missing')).status==404
        assert (await box.request_service(8080,method='POST',path='/echo',body=b'\x00\xffabc')).body==b'\x00\xffabc'
        endpoint=await box.get_endpoint(8080)
        with urlopen(Request(endpoint.url+'/headers',headers=endpoint.headers),timeout=65) as res:
            body=res.read();assert run['token'].encode() not in body;assert res.headers.get('X-ASB-Access-ID') or res.headers.get('X-ASB-Operation-ID');assert not res.headers.get('Set-Cookie')
        with urlopen(Request(endpoint.url+'/html',headers=endpoint.headers),timeout=65) as res:
            assert 'sandbox' in res.headers['Content-Security-Policy'];assert res.headers['X-Content-Type-Options']=='nosniff'
        await box.commands.interrupt(background.id)
        for _ in range(70):
            if not (await box.commands.get_command_status(background.id)).running:break
            await asyncio.sleep(.15)
        else:raise AssertionError('Background command did not stop')
        pause=await box.pause();assert (await pause.wait()).environment_state=='paused'
        reconnect_client=SandboxClient(base_url=base,project_id=project,token=run['token'])
        try:
            connected=await reconnect_client.session(session_id).connect(box.id)
            resume=await connected.resume();assert (await resume.wait()).environment_state=='running'
        finally:await reconnect_client.close()
        assert (await box.commands.run_in_session(shell,'printf "$BASE"')).logs.stdout[0].text=='sandbox'
        await box.commands.delete_session(shell)
        for _ in range(70):
            if (await session.t.json('GET',box.path+'/shell-sessions/'+shell)).state=='closed':break
            await asyncio.sleep(.15)
        await box.commands.run(['ln','-s','src/main.sh','ignored-link'])
        rejected=await box.create_snapshot('unsupported-link')
        try:await rejected.wait()
        except ApiError as e:assert e.code=='LifecycleFailed'
        else:raise AssertionError('Unsupported snapshot content was not reported')
        assert (await box.get_info()).state=='running'
        peer=await client.session(session_id+'-peer').connect(box.id)
        await peer.commands.run(['sh','-c','true'])
        runner=run['prefix']+'-runner'
        subprocess.run(['docker','pause',runner],check=True,stdout=subprocess.DEVNULL)
        try:
            snap=await box.create_snapshot('harness-source',exclude=['ignored-link'])
            sql="UPDATE asb_sessions SET touched=now()-interval '8 days' WHERE project='acceptance' AND id='"+session_id+"';"
            subprocess.run(['docker','exec','-i',run['prefix']+'-db','psql','-U','asb','-d','asb','-v','ON_ERROR_STOP=1'],input=sql,text=True,check=True,stdout=subprocess.DEVNULL)
            assert (await session.t.json('GET','/operations/'+after.operation_id)).operation_id==after.operation_id
            assert (await client.sessions.timeline(session_id))['retention']['active']
        finally:
            subprocess.run(['docker','unpause',runner],check=True,stdout=subprocess.DEVNULL)

        frozen=await snap.wait();assert frozen.result.template_id==snap.task_id
        template=await client.get_template(snap.task_id);assert template.kind=='snapshot'
        owner=subprocess.check_output(['docker','exec',run['prefix']+'-db','psql','-U','asb','-d','asb','-Atc',"SELECT session FROM asb_sources WHERE id='"+snap.task_id+"'"],text=True).strip()
        assert owner==session_id

        restored=await session.create_from_template(template_id=snap.task_id,cpu=.25,memory_gib=.25,disk_gib=1)
        try:assert await restored.files.read_text('src/main.sh')=='printf repaired'
        finally:await (await restored.destroy()).wait()
        renewed=await box.renew(timedelta(minutes=1));assert renewed.expires_at>original_deadline
        assert (await client.list_environments(limit=1)).next_cursor
        assert (await client.list_templates(limit=1))['items']
        published=await client.publish_template(session_id,{'runtime':'docker','manager_id':'test-docker','artifact':{'kind':'image','ref':'rust:1.97.1-slim-bookworm'},'envs':{'FROM_TEMPLATE':'yes'}})
        created=await session.create_from_template(template_id=published.id,cpu=.25,memory_gib=.125,disk_gib=1)
        try:assert (await created.commands.run(['sh','-c','printf "$FROM_TEMPLATE"'])).logs.stdout[0].text=='yes'
        finally:await (await created.destroy()).wait()
        await client.delete_template(published.id)
        for _ in range(70):
            op=await session.t.json('GET','/operations/'+after.operation_id)
            if op.evidence.delivery_state=='complete':break
            await asyncio.sleep(.15)
        assert op.evidence.delivery_state=='complete' and op.evidence.coverage_state=='limited'
        expired=session_id+'-expired'
        sql="INSERT INTO asb_sessions(project,id,touched) VALUES('acceptance','"+expired+"',now()-interval '8 days');"
        subprocess.run(['docker','exec','-i',run['prefix']+'-db','psql','-U','asb','-d','asb','-v','ON_ERROR_STOP=1'],input=sql,text=True,check=True,stdout=subprocess.DEVNULL)
        active=await client.session(expired).connect(box.id)
        parallel=await asyncio.gather(active.commands.run(['sh','-c','printf one']),active.commands.run(['sh','-c','printf two']))
        assert all(r.exit_code==0 for r in parallel)
        for record in parallel:assert (await active.session.t.json('GET','/operations/'+record.operation_id)).operation_id==record.operation_id
        assert op.timings.phases and any(p.name=='native_execution' and p.duration_ms is not None for p in op.timings.phases)
        timeline=await client.sessions.timeline(session_id)
        assert any(e.get('event',{}).get('kind')=='service' for e in timeline.events)
        print('Native harness: inspect/edit/test, atomic and ranged files, envs, Bash, background HTTP endpoint, pause/resume, snapshot restore, renew, and evidence phases passed')
    finally:
        await (await box.destroy()).wait();await client.close()

asyncio.run(main())
