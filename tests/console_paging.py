"""Real admin API paging, filters, immutable read activity and full-session summaries."""
import hashlib,json,time,uuid,subprocess
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.parse import urlencode,quote
from urllib.error import HTTPError
s=json.loads(Path('artifacts/live/run.json').read_text(encoding='utf8'))
def api(path,body=None,token=None):
 req=Request(s['url']+path,data=None if body is None else json.dumps(body).encode(),headers={'Authorization':'Bearer '+(token or s['admin']),'Content-Type':'application/json'})
 with urlopen(req,timeout=20)as r:return json.load(r)
def browse(**q):return api('/admin/console-data?'+urlencode(q))
one=browse(view='traces',project='acceptance',size=5,page=1);two=browse(view='traces',project='acceptance',size=5,page=2)
assert len(one['ops'])==len(two['ops'])==5 and one['page']['total']>=10
assert not set(o['operation_id'] for o in one['ops'])&set(o['operation_id'] for o in two['ops'])
assert one['stats']['operations']==two['stats']['operations'] and one['stats']['operations']>5
pending=browse(view='traces',project='acceptance',evidence='pending',size=250)
assert all(o.get('state')not in ['blocked','timedOut','waiting','cancelled']for o in pending['ops'])
assert all(o['sdk']=='Python' for o in browse(view='traces',project='acceptance',sdk='Python')['ops'])
assert browse(view='traces',project='acceptance',q='absent-'+uuid.uuid4().hex)['page']['total']==0
try:api('/admin/console-data?view=traces',token=s['token'])
except HTTPError as e:assert e.code==403
else:raise AssertionError('Project key accessed admin inventory')
sessions=browse(view='traces',project='acceptance',tab='sessions',size=5)
assert sessions['sessions'] and all(v['operation_count']>0 for v in sessions['sessions'])
tag=[{'key':'suite','value':'native-harness'}]
matched=browse(view='traces',project='acceptance',sessionTags=json.dumps(tag))
assert matched['ops'] and all(any(l==tag[0] for l in o['session_labels']) for o in matched['ops'])
detail=browse(view='traces',record=one['ops'][0]['operation_id'],project='acceptance')
assert len(detail['ops'])==1
attention=browse(view='traces',project='acceptance',tab='attention',size=100)
assert all(o.get('execution',{}).get('state',o.get('state')) in ['failed','error','unknown','blocked','timedOut'] or o.get('evidence',{}).get('delivery_state') in ['pending','gap','conflict'] for o in attention['ops'])
session=matched['ops'][0]['session_id'];root='/projects/acceptance/sessions/'+quote(session,safe='')+'/timeline'
page=api(root+'?limit=5');before=page['retention']['last_activity_at'];summary=page['summary'];seen=set();events=[]
while True:
 assert page['summary']==summary and len(page['items'])<=5
 for item in page['items']:
  record=item['receipt'];key=record.get('operation_id',record.get('request_id'));assert key not in seen;seen.add(key)
 events.extend(page['events'])
 if not page['next_cursor']:break
 page=api(root+'?'+urlencode({'limit':5,'cursor':page['next_cursor']}))
assert len(seen)==summary['requests'] and any(e.get('event',{}).get('kind')=='service' for e in events)
assert api(root+'?limit=1')['retention']['last_activity_at']==before
prefix='paging-'+uuid.uuid4().hex[:12];projects=[prefix+'-p-'+str(i)for i in range(13)];managers=[prefix+'-m-'+str(i)for i in range(13)]
try:
 for project,manager in zip(projects,managers):
  api('/admin/projects',{'id':project,'name':project,'config':{'owner':prefix}})
  api('/admin/managers',{'id':manager,'name':manager,'kind':'local','enabled':False,'fingerprint':hashlib.sha256(manager.encode()).hexdigest()})
 for view in ['projects','managers']:
  first=browse(view=view,q=prefix,size=5);second=browse(view=view,q=prefix,size=5,page=2)
  assert first['page']['total']==second['page']['total']==13
  assert len(first['list_ids'])==len(second['list_ids'])==5 and not set(first['list_ids'])&set(second['list_ids'])
finally:
 for table,ids in [('asb_projects',projects),('asb_managers',managers)]:
  sql='DELETE FROM '+table+' WHERE id=ANY(ARRAY['+','.join("'"+v+"'"for v in ids)+']);'
  subprocess.run(['docker','exec','-i',s['prefix']+'-db','psql','-U','asb','-d','asb','-v','ON_ERROR_STOP=1'],input=sql,text=True,check=True,stdout=subprocess.DEVNULL)
print('Console: bounded pages, global counts, source filters, task/session timeline pagination and read-only retention passed')
