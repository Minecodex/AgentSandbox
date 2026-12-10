"""Runtime contract extension and regression validation. --update synchronizes OpenAPI."""
import copy,json,sys,re
from pathlib import Path
from jsonschema import Draft202012Validator
path=Path('docs/contracts/execution.openapi.json'); api=json.loads(path.read_text(encoding='utf8')); original=copy.deepcopy(api);s=api['components']['schemas']
ref=lambda name:{'$ref':'#/components/schemas/'+name}
obj=lambda properties,required=():{'type':'object','properties':properties,'required':list(required),'additionalProperties':False}
string={'type':'string'};integer={'type':'integer'};boolean={'type':'boolean'};nullable={'type':['string','null']}
s['WorkspaceVolume']=obj({'id':string,'read_only':{'type':'boolean','default':False}},['id'])
s['Initialization']=obj({'commands':{'type':'array','maxItems':16,'items':s['Call']['oneOf'][0]},'timeout_ms':{'type':'integer','minimum':1000,'maximum':300000,'default':300000}},['commands'])
s['Initialization']['properties']['commands']['items']=copy.deepcopy(s['Initialization']['properties']['commands']['items']);s['Initialization']['properties']['commands']['items']['properties']['background']={'const':False}
terminal=obj({'type':{'const':'terminal.open'},'argv':{'type':['array','null'],'items':string,'minItems':1,'maxItems':128},'background':{'const':True},'cwd':string,'envs':ref('EnvironmentVariables'),'labels':ref('Labels')},['type','background'])
s['Call']['oneOf']=[v for v in s['Call']['oneOf']if v['properties']['type'].get('const')!='terminal.open']+[terminal]
for name in ['Target','SdkSandboxSpec']:
    spec=s[name]['oneOf'][0]if name=='Target'else s[name]
    spec['properties'].update(initialization=ref('Initialization'),workspace_volume=ref('WorkspaceVolume'))
s['SdkSandboxSpec']['properties']['envs']=ref('EnvironmentVariables')
s['CreateEnvironment']['properties'].update(session_id=string,session_labels={'oneOf':[ref('Labels'),{'type':'null'}]})
s['Environment']['properties']['failure']['properties']['cause']={'type':['string','object','null']}
s['Environment']['properties'].update(create_session_id=nullable,initialization={'type':'object'},workspace_volume=ref('WorkspaceVolume'),prewarm={'type':'object'})
s['ChannelRequest']=obj({'labels':ref('Labels'),'kind':{'enum':['tcp','terminal'],'default':'tcp'},'port':{'type':'integer','minimum':1,'maximum':65535},'terminal_id':string,'session_id':string,'session_labels':{'oneOf':[ref('Labels'),{'type':'null'}]},'cursor':{'type':'integer','minimum':0,'maximum':9223372036854775807,'default':0},'read_only':{'type':'boolean','default':False}})
s['DataTicket']=obj({'url':{'type':'string','format':'uri'},'connect_url':{'type':'string','format':'uri'},'headers':{'type':'object'},'ticket':{'type':'string','pattern':'^[a-f0-9]{60}$'},'expires_at':{'type':'string','format':'date-time'},'sandbox_id':string,'port':{'type':['integer','null']},'kind':{'enum':['tcp','terminal']},'transport':{'const':'stream'},'websocket':{'const':True},'browser_scripts':boolean,'read_only':boolean,'limits':{'type':'object'}},['url','ticket','expires_at','sandbox_id','kind','transport','websocket','headers','limits'])
old=s['ServiceEndpoint'];s['AuditedServiceEndpoint']=old if 'oneOf'not in old else s['AuditedServiceEndpoint'];s['ServiceEndpoint']={'oneOf':[ref('AuditedServiceEndpoint'),ref('DataTicket')]}
s['VolumeCreate']=obj({'name':{'type':'string','minLength':1,'maxLength':160},'manager_id':string,'capacity_gib':{'type':'number','exclusiveMinimum':0,'maximum':1048576}},['name','manager_id','capacity_gib'])
s['WorkspaceVolumeRecord']={'type':'object','properties':{'id':string,'project':string,'manager':string,'revision':integer,'name':string,'state':{'enum':['creating','ready','deleting','deleted']},'capacity_gib':{'type':'number'},'kind':string,'native':nullable,'native_uid':nullable,'in_use':boolean,'last_error':{'type':['object','null']}},'required':['id','project','manager','state','capacity_gib','in_use']}
s['PrewarmConfig']=obj({'id':string,'name':{'type':'string','minLength':1,'maxLength':160},'template_id':string,'manager_id':string,'desired':{'type':'integer','minimum':0,'maximum':32},'ttl_minutes':{'type':'integer','minimum':5,'maximum':1440,'default':30}},['name','template_id','manager_id','desired'])
s['PrewarmAcquire']=obj({'session_id':string,'session_labels':{'oneOf':[ref('Labels'),{'type':'null'}]},'name':{'type':'string','minLength':1,'maxLength':160},'metadata':ref('Metadata')},['name'])
s['PrewarmRecord']={'type':'object','required':['id','project','template_id','manager','desired','ready','provisioning'],'properties':{'id':string,'project':string,'template_id':string,'manager':string,'desired':integer,'ready':integer,'provisioning':integer,'last_error':{'type':['object','null']}}}
s['ConsoleInventory']['properties']['data_labels']={'type':'array','items':ref('Label'),'maxItems':250}
s['DataAccessRecord']={'type':'object','properties':{'sdk':nullable,'labels':ref('Labels'),'session_labels':ref('Labels'),'method':nullable,'id':string,'project':string,'session':string,'env':string,'kind':{'enum':['tcp','terminal']},'path':nullable,'port':{'type':['integer','null']},'terminal':nullable,'status':{'type':['integer','null']},'started':{'type':'string','format':'date-time'},'ended':{'type':['string','null'],'format':'date-time'},'bytes_in':integer,'bytes_out':integer,'reason':nullable,'trace':ref('Trace')},'required':['id','project','session','env','kind','started','bytes_in','bytes_out','trace']}
for name in ['WorkspaceVolumeRecord','PrewarmRecord','DataAccessRecord']:
    s[name+'Page']=obj({'items':{'type':'array','items':ref(name)},'next_cursor':nullable},['items','next_cursor'])
for key in ['data_channels','created_sandboxes']:s['SessionTimelinePage']['properties']['summary']['properties'][key]=integer
for k in ['stream_parallel','persistent_storage_gib']:
    s['ProjectConfig']['properties'][k]={'type':'integer','minimum':1,'maximum':256 if k=='stream_parallel'else 1048576}
if 'properties'in s['ProjectConfig']:s['ProjectConfig']['properties']['envs']=ref('EnvironmentVariables')
if 'config'in s['ManagerInput'].get('properties',{}):
    config=s['ManagerInput']['properties']['config']
    if 'properties'in config:config['properties']['storage_class']=string

def endpoint(url,method,reply,summary,body=None,status='200',key=False):
    params=[{'name':name,'in':'path','required':True,'schema':string}for name in re.findall(r'\{([^}]+)\}',url)]
    if key:params.append({'name':'Idempotency-Key','in':'header','required':True,'schema':string})
    v={'summary':summary,'parameters':params,'security':[{'ProjectCredential':[]},{'ConsoleAdmin':[]},{'ConsoleSession':[]}],'responses':{status:{'description':summary,'content':{'application/json':{'schema':ref(reply)}}},'409':{'description':'Original binding, lease or request conflicts'},'422':{'description':'Invalid request or unsupported capability'},'503':{'description':'Original manager or data channel unavailable'}}}
    if body:v['requestBody']={'required':True,'content':{'application/json':{'schema':ref(body)}}}
    api['paths'].setdefault(url,{})[method]=v
base='/projects/{projectId}'
endpoint(base+'/environments/{sandboxId}/channels','post','DataTicket','Issue a 15-minute, original-instance-scoped data ticket','ChannelRequest')
endpoint(base+'/sessions/{sessionId}/initializations','get','EnvironmentPage','Read original initialization steps and traces owned by a session')
endpoint(base+'/sessions/{sessionId}/access','get','DataAccessRecordPage','Read session data-channel metadata within the same seven-day retention')
endpoint('/admin/data-access','get','DataAccessRecordPage','Filter data-channel metadata by project, session, title and labels')
endpoint(base+'/volumes','get','WorkspaceVolumeRecordPage','List persistent workspace volumes')
endpoint(base+'/volumes','post','WorkspaceVolumeRecord','Create an owned Docker volume or Kubernetes PVC','VolumeCreate','202',True)
endpoint(base+'/volumes/{volumeId}','get','WorkspaceVolumeRecord','Read original volume status')
endpoint(base+'/volumes/{volumeId}','delete','WorkspaceVolumeRecord','Delete an unused original volume',status='202')
endpoint(base+'/prewarm','get','PrewarmRecordPage','List project template prewarm targets')
endpoint(base+'/prewarm','post','Metadata','Configure a pinned template target; desired=0 disables replenishment','PrewarmConfig')
endpoint(base+'/prewarm/{configId}','delete','Metadata','Remove the target and release unclaimed instances; claimed instances keep running')
endpoint(base+'/prewarm/{configId}/acquire','post','Environment','Atomically claim a single-use initialized instance','PrewarmAcquire',key=True)
api['x-data-gateway']={'listener':'ASB_DATA_PUBLIC_ORIGIN','websocket':'/connect/{ticket}','http':'/r/{ticket}/{path} or {ticket}.ASB_DATA_DOMAIN/{path}','authorization':'Scoped ticket; project master keys are never forwarded','limits':{'max_message_bytes':262144,'global_channels':256,'runner_channels':128,'default_project_channels':32},'reconnect':'Open a new ticket and observe the original terminal cursor. HTTP mutations are never replayed.'}
if '--update'in sys.argv:path.write_text(json.dumps(api,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
else:assert api==original,'Runtime OpenAPI drift: run python tests/runtime_contracts.py --update'
validator=lambda name:Draft202012Validator({'$ref':'#/components/schemas/'+name,'components':api['components']})
for name in s:Draft202012Validator.check_schema(s[name])
validator('Target').validate({'workspace_volume':{'id':'volume'},'initialization':{'commands':[{'type':'exec','argv':['pwd']}]}})
validator('Call').validate({'type':'terminal.open','background':True})
for name,value in [('Call',{'type':'terminal.open','background':False}),('Initialization',{'commands':[{'type':'exec','argv':['sh'],'background':True}]})]:assert list(validator(name).iter_errors(value))
print('Harness runtime schemas and negative contract cases passed')
