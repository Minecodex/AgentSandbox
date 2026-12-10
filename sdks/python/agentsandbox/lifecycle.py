from datetime import timedelta
from urllib.parse import quote


class LifecycleTask:
    def __init__(self, box, value):
        self.box, self.task_id = box, value.task_id

    async def get(self):
        return await self.box.session.t.json("GET", "/lifecycle-tasks/" + quote(self.task_id, safe=""))

    async def wait(self, client_wait_timeout=timedelta(seconds=30)):
        from .client import observe, ApiError
        value = await observe(self.get, lambda r: r.state in ("succeeded", "failed", "cancelled"), client_wait_timeout, None, self.box.id)
        if value.state != "succeeded":
            raise ApiError("LifecycleFailed", str(value.result))
        return value


class Lifecycle:
    async def get_endpoint(self, port):
        self.live()
        value=await self.session.t.json("GET",self.path+"/endpoints/"+str(port))
        if value.get("transport")=="stream": return await self.open_channel(port=port)
        value["url"]=self.session.t.root+self.path+"/services/"+str(port)
        value["headers"]={"Authorization":"Bearer "+self.session.t.token,"X-ASB-Session-ID":self.session.id}
        return value

    async def request_service(self, port, *, method="GET", path="/", headers=None, body=b"", timeout=timedelta(seconds=10), opts=None):
        import base64
        from .client import seconds, record
        if isinstance(body,str): body=body.encode()
        result=await self.session.run(self.commands.env(),{"type":"http.request","http":{"port":port,"method":method.upper(),"path":path,"headers":headers or {},"body_base64":base64.b64encode(body).decode(),"timeout_ms":round(seconds(timeout)*1000)}},opts)
        return record({**result.http,"operation_id":result.operation_id,"body":base64.b64decode(result.http.body_base64)})

    async def list_lifecycle_tasks(self, limit=50, cursor=None):
        from urllib.parse import urlencode
        return await self.session.t.json("GET",self.path+"/lifecycle-tasks?"+urlencode({k:v for k,v in {"limit":limit,"cursor":cursor}.items() if v is not None}))

    async def get_info(self):
        self.live()
        return await self.session.t.json("GET", self.path)

    async def get_capabilities(self):
        info = await self.get_info()
        return await self.session.t.json("GET", "/managers/" + quote(info.manager_id, safe="") + "/capabilities")

    async def get_metrics(self):
        self.live()
        return await self.session.t.json("GET", self.path + "/metrics")

    async def renew(self, duration=timedelta(minutes=30)):
        self.live()
        seconds = duration.total_seconds() if hasattr(duration, "total_seconds") else duration
        if seconds <= 0 or seconds % 60:
            raise ValueError("Renewal must use whole minutes / 续租应使用整分钟")
        return await self.session.t.json("POST", self.path + "/renew", {"minutes": int(seconds / 60)})

    async def _lifecycle(self, action, options=None):
        self.live()
        result = await self.session.t.json("POST", self.path + "/lifecycle/" + action, {"session_id":self.session.id,"session_labels":self.session.labels,**(options or {})})
        return LifecycleTask(self, result)

    async def pause(self):
        return await self._lifecycle("pause")

    async def resume(self):
        return await self._lifecycle("resume")

    async def create_snapshot(self, name=None, *, exclude=None):
        options={"session_id":self.session.id,"session_labels":self.session.labels}
        if name:options["name"]=name
        if exclude is not None:options["exclude"]=exclude
        return await self._lifecycle("snapshot",options)
