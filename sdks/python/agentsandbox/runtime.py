"""Native data channels and project workspace lifecycle. Data channels never carry project keys."""
import asyncio
import base64
import json
import uuid
from datetime import timedelta
from urllib.parse import quote, urlsplit, urlunsplit


async def data_socket(url, max_size=262144):
    import os, ssl
    from websockets.asyncio.client import connect
    options={"ssl":ssl.create_default_context(cafile=os.environ.get("SANDBOX_CA_FILE"))} if url.startswith("wss://") else {}
    return await connect(url, max_size=max_size, proxy=None, **options)


class RuntimeClient:
    async def create_volume(self, name, manager_id, capacity_gib=1, *, idempotency_key=None):
        return await self.transport.json("POST", "/volumes", {"name": name, "manager_id": manager_id, "capacity_gib": capacity_gib}, key=idempotency_key or str(uuid.uuid4()))

    async def list_volumes(self, **filters):
        from urllib.parse import urlencode
        return await self.transport.json("GET", "/volumes?" + urlencode(filters))

    async def get_volume(self, id):
        return await self.transport.json("GET", "/volumes/" + quote(id, safe=""))

    async def wait_volume(self, id, state="ready", timeout=timedelta(seconds=60)):
        from .client import observe
        return await observe(lambda: self.get_volume(id), lambda v: v.state == state, timeout)

    async def delete_volume(self, id):
        return await self.transport.json("DELETE", "/volumes/" + quote(id, safe=""))

    async def configure_prewarm(self, *, name, template_id, manager_id, desired=1, ttl_minutes=30, id=None):
        body = dict(name=name, template_id=template_id, manager_id=manager_id, desired=desired, ttl_minutes=ttl_minutes)
        if id: body["id"] = id
        return await self.transport.json("POST", "/prewarm", body)

    async def delete_prewarm(self, id):
        return await self.transport.json("DELETE", "/prewarm/" + quote(id, safe=""))

    async def list_prewarm(self):
        return await self.transport.json("GET", "/prewarm")


class RuntimeSession:
    async def acquire_warm(self, config_id, *, name=None, metadata=None, idempotency_key=None):
        from .client import Box
        value = await self.t.json("POST", "/prewarm/" + quote(config_id, safe="") + "/acquire", {"name": name or self.id, "metadata": metadata or {}, "session_id":self.id,"session_labels":self.labels}, key=idempotency_key or str(uuid.uuid4()))
        return Box(self, value.sandbox_id)


class RuntimeBox:
    async def open_channel(self, *, port=None, terminal_id=None, cursor=0, read_only=False, traceparent=None, labels=None):
        self.live()
        body = {"kind": "terminal" if terminal_id else "tcp", "session_id": self.session.id, "session_labels": self.session.labels, "cursor": cursor, "read_only": read_only,"labels":labels or []}
        if terminal_id: body["terminal_id"] = terminal_id
        if port: body["port"] = port
        return await self.session.t.json("POST", self.path + "/channels", body, traceparent=traceparent)

    async def open_terminal(self, argv=None, opts=None):
        result = await self.session.run(self.commands.env(), {"type": "terminal.open", **({"argv": argv} if argv else {})}, {**(opts or {}), "background": True})
        return Terminal(self, result.id, result.operation_id)

    def terminal(self, id, operation_id=None):
        return Terminal(self, id, operation_id)

    async def connect_service(self, port, path="/", *, labels=None, traceparent=None):
        endpoint = await self.open_channel(port=port,labels=labels,traceparent=traceparent)
        if not path.startswith("/") or path.startswith("//"): raise ValueError("Invalid service path / 服务路径无效")
        url = endpoint.url.rstrip("/") + path
        parts = urlsplit(url)
        return await data_socket(urlunsplit(("wss" if parts.scheme == "https" else "ws", parts.netloc, parts.path, parts.query, "")), max_size=16*1024*1024)


class Terminal:
    def __init__(self, box, id, operation_id=None):
        self.box, self.id, self.operation_id = box, id, operation_id
        self.cursor, self.socket, self.pending = 0, None, bytearray()

    async def connect(self, *, cursor=None, read_only=False, labels=None, traceparent=None):
        from websockets.asyncio.client import connect
        await self.disconnect()
        if cursor is not None: self.cursor = cursor
        value = await self.box.open_channel(terminal_id=self.id, cursor=self.cursor, read_only=read_only, labels=labels, traceparent=traceparent)
        self.socket = await data_socket(value.url)
        self.pending.clear()
        return self

    async def send(self, frame):
        if self.socket is None: raise RuntimeError("Terminal not connected / 终端未连接")
        await self.socket.send((json.dumps(frame) + "\n").encode())

    async def write(self, data):
        if isinstance(data, str): data = data.encode()
        if len(data) > 32768: raise ValueError("Terminal input limit / 终端输入超过上限")
        await self.send({"type": "input", "data_base64": base64.b64encode(data).decode()})

    async def resize(self, cols, rows):
        await self.send({"type": "resize", "cols": cols, "rows": rows})

    async def interrupt(self):
        await self.send({"type": "interrupt"})

    async def events(self):
        from .client import record
        if self.socket is None: await self.connect()
        async for chunk in self.socket:
            if not isinstance(chunk, bytes): raise ValueError("Binary frames required")
            self.pending.extend(chunk)
            if len(self.pending) > 262144: raise ValueError("Terminal frame exceeds bound")
            while b"\n" in self.pending:
                line, _, rest = self.pending.partition(b"\n"); self.pending = bytearray(rest)
                value = json.loads(line)
                if value["type"] == "heartbeat": continue
                if value["type"] == "output":
                    self.cursor = value["next_cursor"]; value["data"] = base64.b64decode(value["data_base64"])
                elif value["type"] == "gap": self.cursor = value["cursor"]
                yield record(value)
                if value["type"] == "exit": return

    async def disconnect(self):
        if self.socket: await self.socket.close()
        self.socket = None

    async def close(self):
        await self.disconnect()
        return await self.box.commands.interrupt(self.id)
