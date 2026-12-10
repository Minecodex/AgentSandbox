"""Owned runtime fixture used by the real browser acceptance suite."""
import asyncio,json,sys,uuid
from pathlib import Path
from agentsandbox import SandboxClient
run=json.loads(Path('artifacts/live/run.json').read_text());state=Path('artifacts/live/runtime-ui.json')
client=SandboxClient(base_url=run['url'],project_id='acceptance',token=run['token'])
async def main():
    if sys.argv[1]=='down':
        data=json.loads(state.read_text())
        if data.get('cleaned'):return
        if data.get('warm'):await client.delete_prewarm(data['warm'])
        if data.get('box'):
            box=await client.session(data['session']).connect(data['box'])
            await(await box.kill()).wait()
        if data.get('volume'):await client.delete_volume(data['volume']);await client.wait_volume(data['volume'],state='deleted')
        if data.get('template'):await client.delete_template(data['template'])
        data['cleaned']=True;state.write_text(json.dumps(data));await client.close();return
    suffix=uuid.uuid4().hex[:8];session=client.session('ui-runtime-'+suffix,labels=[{'key':'title','value':'Harness runtime UI'},{'key':'suite','value':'runtime-ui'}])
    data={'session':session.id,'cleaned':False};state.write_text(json.dumps(data))
    volume=await client.create_volume('ui-workspace-'+suffix,'test-docker',.25);data.update(volume=volume.id,volume_name=volume.name);state.write_text(json.dumps(data));await client.wait_volume(volume.id)
    box=await session.create_container(name='Harness UI '+suffix,manager_id='test-docker',image='rust:1.97.1-slim-bookworm',cpu=.25,memory_gib=.2,disk_gib=1,workspace_volume={'id':volume.id},initialization={'commands':[{'type':'exec','argv':['sh','-c','printf ui-ready > ui.txt']}],'timeout_ms':10000});data['box']=box.id;state.write_text(json.dumps(data))
    terminal=await box.open_terminal(argv=['sh','-c','test -t 0 && printf terminal-ui-ready; sleep 240']);data['terminal']=terminal.id;state.write_text(json.dumps(data))
    template=await client.publish_template('ui-template-'+suffix,{'runtime':'docker','manager_id':'test-docker','artifact':{'kind':'image','ref':'rust:1.97.1-slim-bookworm'},'resources':{'cpu':.25,'memory_gib':.15,'disk_gib':1},'initialization':{'commands':[{'type':'exec','argv':['pwd']}]}});data['template']=template.id
    warm=await client.configure_prewarm(name='ui-warm-'+suffix,template_id=template.id,manager_id='test-docker',desired=1,ttl_minutes=5);data.update(warm=warm.id,warm_name='ui-warm-'+suffix);state.write_text(json.dumps(data));await client.close();print('Owned runtime browser fixture ready')
asyncio.run(main())
