"""End-to-end HTTP streaming, WebSocket upgrades and scoped data tickets against native Docker."""
import asyncio,json,uuid,time
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from agentsandbox import SandboxClient
from websockets.exceptions import ConnectionClosed
run=json.loads(Path('artifacts/live/run.json').read_text())
client=SandboxClient(base_url=run['url'],project_id='acceptance',token=run['token'])
def read(url,headers=None):
    with urlopen(Request(url,headers=headers or {}),timeout=30)as r:return r.read(),dict(r.headers)
async def main():
    session=client.session('stream-'+uuid.uuid4().hex[:12],labels=[{'key':'title','value':'Streaming harness services'}])
    box=await session.create_container(manager_id='test-docker',image='rust:1.97.1-slim-bookworm',cpu=.25,memory_gib=.2,disk_gib=1)
    try:
        await box.files.write_bytes('http-server',Path('artifacts/bin/harness-http-server').read_bytes(),mode=0o755)
        command=await box.commands.run(['./http-server','8080'],opts={'background':True})
        endpoint=await box.open_channel(port=8080,labels=[{"key":"stage","value":"stream-acceptance"}])
        assert endpoint.transport=='stream' and endpoint.headers=={} and run['token']not in endpoint.url
        for _ in range(20):
            try:await asyncio.to_thread(read,endpoint.url);break
            except HTTPError:await asyncio.sleep(.2)
        body,headers=await asyncio.to_thread(read,endpoint.url.rstrip('/')+'/stream-large')
        assert body==bytes([0x83])*(10*1024*1024)
        def sse():
            started=time.monotonic()
            with urlopen(endpoint.url.rstrip('/')+'/sse',timeout=10)as r:
                first=r.readline();elapsed=time.monotonic()-started;rest=r.read()
            return first,elapsed,rest
        first,elapsed,rest=await asyncio.to_thread(sse)
        assert b'event-0'in first and b'event-4'in rest and elapsed<1.1,(first,elapsed)
        headers_body,_=await asyncio.to_thread(read,endpoint.url.rstrip('/')+'/headers',{'Authorization':'Bearer secret','Cookie':'asb_console=secret','X-ASB-Private':'secret'})
        assert b'Bearer secret'not in headers_body and b'asb_console'not in headers_body and b'X-ASB-Private'not in headers_body
        _,headers=await asyncio.to_thread(read,endpoint.url.rstrip('/')+'/html')
        assert 'sandbox' in headers.get('content-security-policy',headers.get('Content-Security-Policy',''))
        socket=await box.connect_service(8080,'/ws')
        await socket.send('harness-websocket');assert await asyncio.wait_for(socket.recv(),10)=='harness-websocket'
        for count in(1,4,16,64,100):
            binary=bytes(range(256))*count;started=time.monotonic();await socket.send(binary);echo=await asyncio.wait_for(socket.recv(),10);assert echo==binary,(count,len(echo));print('WebSocket bytes',len(binary),'seconds',round(time.monotonic()-started,3),flush=True)
        await socket.close()
        record=await client.transport.json('GET','/sessions/'+session.id+'/access')
        assert len(record['items'])>=5 and all(v['trace']['trace_id']for v in record['items'])
        assert len({v['trace']['span_id']for v in record['items']})==len(record['items'])
        assert any(v.get('labels')==[{'key':'stage','value':'stream-acceptance'}]for v in record['items'])
        socket=await box.connect_service(8080,'/ws')
        await(await box.kill()).wait()
        try:await asyncio.wait_for(socket.recv(),10)
        except ConnectionClosed:pass
        else:raise AssertionError('released environment still had an open service channel')
        try:await asyncio.to_thread(read,endpoint.url)
        except HTTPError as e:assert e.code in(403,404,503)
        else:raise AssertionError('stale ticket accessed deleted sandbox')
        print('PASS 10 MiB streaming, first SSE event before completion, bidirectional WebSocket, header isolation, access trace, release revocation')
    finally:
        await(await box.kill()).wait();await client.close()
asyncio.run(main())
