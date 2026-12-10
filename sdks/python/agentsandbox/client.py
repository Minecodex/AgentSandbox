from .filesystem import Files
from .lifecycle import Lifecycle
from .runtime import RuntimeClient,RuntimeSession,RuntimeBox
import http.client
from .transport import PrivatePool
import asyncio
import base64
import hashlib
import json
import time
import uuid
from datetime import timedelta
from urllib import error, parse, request


class Record(dict):
    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


def record(value):
    if isinstance(value, dict):
        return Record({key: record(item) for key, item in value.items()})
    if isinstance(value, list):
        return [record(item) for item in value]
    return value


class RunCommandOpts(dict):
    """Options accept native timedelta values for all three deadlines."""


FileWriteOpts = RunCommandOpts
SandboxSpec = dict


class ApiError(Exception):
    def __init__(self, code, message, status=0):
        super().__init__(message)
        self.code, self.status = code, status


class ClientWaitTimeout(TimeoutError):
    def __init__(
        self, sandbox_id=None, operation_id=None, command_id=None, snapshot=None
    ):
        super().__init__("Local observation timed out / 本地观察超时")
        self.sandbox_id, self.operation_id, self.id, self.snapshot = (
            sandbox_id,
            operation_id,
            command_id,
            snapshot,
        )


def seconds(value):
    return value.total_seconds() if isinstance(value, timedelta) else float(value)


async def observe(
    read, settled, timeout, initial=None, sandbox_id=None, operation_id=None
):
    limit = seconds(timeout)
    if not 0 <= limit <= 2147483.647:
        raise ValueError("Invalid observation deadline / 观察上限无效")
    latest = initial
    end = time.monotonic() + limit
    while latest is None or not settled(latest):
        remaining = end - time.monotonic()
        if remaining <= 0:
            raise ClientWaitTimeout(sandbox_id, operation_id, snapshot=latest)
        try:
            latest = await asyncio.wait_for(read(), remaining)
        except asyncio.TimeoutError as exc:
            raise ClientWaitTimeout(sandbox_id, operation_id, snapshot=latest) from exc
        if not settled(latest):
            await asyncio.sleep(min(0.15, max(0, end - time.monotonic())))
    return latest


def argv_call(argv):
    return {
        "type": "exec",
        **({"command": argv} if isinstance(argv, str) else {"argv": list(argv)}),
    }


def target(opts, runtime=None):
    opts = dict(opts or {})
    allowed={"runtime","manager_id","node_id","ttl_minutes","host","credential_ref","trust_ref","metadata","envs","network","workspace_source","image","template_id","cpu","memory_gib","disk_gib","name","idempotency_key","use_project_defaults","ready_timeout_seconds","initialization","workspace_volume"}
    unknown=set(opts)-allowed
    if unknown: raise ValueError("Unsupported sandbox options / 不支持的沙箱选项: "+", ".join(sorted(unknown)))
    opts.pop("use_project_defaults", None)
    if runtime:
        opts.setdefault("runtime", runtime)
    result = {}
    if opts.get("runtime"):
        result["mode"] = "attach" if opts["runtime"] in ("ssh", "local") else "create"
    for key in (
        "runtime",
        "manager_id",
        "node_id",
        "ttl_minutes",
        "host",
        "credential_ref",
        "trust_ref",
        "metadata",
        "envs",
        "network",
        "workspace_source",
        "initialization",
        "workspace_volume",
    ):
        if key in opts:
            result[key] = opts[key]
    for key, kind in (("image", "image"), ("template_id", "template")):
        if opts.get(key):
            result["artifact"] = {"kind": kind, "ref": opts[key]}
    size = {k: opts[k] for k in ("cpu", "memory_gib", "disk_gib") if k in opts}
    if size:
        result["resources"] = size
    return result


class Transport:
    def __init__(self, base_url, project_id, token):
        url = parse.urlsplit(base_url)
        if (
            url.scheme not in ("http", "https")
            or not url.hostname
            or url.username
            or url.password
            or url.query
            or url.fragment
        ):
            raise ValueError("Invalid private Server URL / Server 地址无效")
        self.root = (
            base_url.rstrip("/") + "/projects/" + parse.quote(project_id, safe="")
        )
        self.token = token
        self.pool = PrivatePool(self.root)

    async def call(
        self, method, path, body=None, *, key=None, traceparent=None, raw=False
    ):
        def send():
            headers = {
                "Authorization": "Bearer " + self.token,
                "X-AgentSandbox-SDK": "Python",
                "Content-Type": "application/json",
            }
            if key:
                headers["Idempotency-Key"] = key
            if traceparent:
                headers["traceparent"] = traceparent
            try:
                status, content, response_headers = self.pool.send(
                    method, path, body, headers
                )
            except (OSError, http.client.HTTPException) as exc:
                raise ApiError("TransportError", str(exc)) from exc
            if not 200 <= status < 300:
                try:
                    payload = json.loads(content)
                except ValueError:
                    payload = {}
                message = payload.get("message", {})
                raise ApiError(
                    payload.get("code", "TransportError"),
                    (
                        message
                        if isinstance(message, str)
                        else message.get("en", str(status))
                    ),
                    status,
                )
            return (
                status,
                (content if raw else record(json.loads(content))),
                response_headers,
            )

        return await asyncio.to_thread(send)

    async def json(self, method, path, body=None, **kwargs):
        return (await self.call(method, path, body, **kwargs))[1]


class ReceiptReader:
    def __init__(self, client):
        self.client = client

    async def by_key(self, key):
        return await self.client.by_key(key)


class SessionReader:
    def __init__(self, transport):
        self.transport = transport

    async def timeline(self, session_id, **filters):
        return await self.transport.json(
            "GET", "/sessions/" + parse.quote(session_id, safe="") + "/timeline?"+parse.urlencode(filters)
        )


class SandboxClient(RuntimeClient):
    def __init__(self, *, base_url, project_id, token):
        self.transport = Transport(base_url, project_id, token)
        self.receipts = ReceiptReader(self)
        self.sessions = SessionReader(self.transport)

    async def list_environments(self, **filters):
        filters={k:json.dumps(v) if isinstance(v,(dict,list)) else v for k,v in filters.items() if v is not None}
        return await self.transport.json("GET","/environments?"+parse.urlencode(filters))

    async def list_templates(self, **filters):
        return await self.transport.json("GET","/templates?"+parse.urlencode(filters))

    async def get_template(self, template_id):
        return await self.transport.json("GET","/templates/"+parse.quote(template_id,safe=""))

    async def publish_template(self, name, spec):
        return await self.transport.json("POST","/templates",{"name":name,"spec":spec})

    async def delete_template(self, template_id):
        return await self.transport.json("DELETE","/templates/"+parse.quote(template_id,safe=""))

    async def close(self):
        self.transport.pool.close()

    def session(self, session_id, labels=None):
        return Session(self.transport, session_id, labels)

    async def get_release(self, sandbox_id):
        return (
            await self.transport.json(
                "GET", "/environments/" + parse.quote(sandbox_id, safe="")
            )
        ).release

    async def by_key(self, step_key):
        return await self.transport.json(
            "GET", "/operation-receipts/by-key?" + parse.urlencode({"key": step_key})
        )


class Session(RuntimeSession):
    def __init__(self, transport, name, labels):
        self.t, self.id, self.labels = transport, name, labels

    async def prepare(self, spec):
        src = spec.get("workspace_source")
        if src and src.get("kind") in ("worktree", "git") and not src.get("source_id"):
            from .source import capture

            manifest = await asyncio.to_thread(capture, src)
            receipt = await self.t.json(
                "POST", "/workspace-sources", dict(session_id=self.id, **manifest)
            )
            spec = dict(
                spec,
                workspace_source={"kind": src["kind"], "source_id": receipt.source_id},
            )
        return spec

    async def open(self, runtime, opts):
        spec = await self.prepare(target(opts, runtime))
        obj = await self.t.json(
            "POST",
            "/environments",
            {"name": opts.get("name", self.id), "environment": spec,"session_id":self.id,"session_labels":self.labels},
            key=opts.get("idempotency_key") or str(uuid.uuid4()),
        )
        deadline = time.monotonic() + float(opts.get("ready_timeout_seconds", 120))
        while obj.state == "provisioning":
            if time.monotonic() >= deadline:
                raise ClientWaitTimeout(obj.sandbox_id)
            await asyncio.sleep(0.15)
            obj = await self.t.json("GET", "/environments/" + obj.sandbox_id)
        if obj.state != "running":
            raise ApiError(
                obj.get("failure", {}).get("code", "EnvironmentUnavailable"),
                obj.get("failure", {}).get("cause") or obj.state,
            )
        return Box(self, obj.sandbox_id)

    async def create_container(self, **opts):
        return await self.open(None, opts)

    async def create_vm(self, **opts):
        return await self.open(opts.get("runtime", "firecracker"), opts)

    async def create_from_template(self, **opts):
        return await self.open(None, opts)

    async def attach_local(self, **opts):
        return await self.open("local", opts)

    async def attach_ssh(self, **opts):
        return await self.open("ssh", opts)

    async def connect(self, sandbox_id):
        obj = await self.t.json(
            "GET", "/environments/" + parse.quote(sandbox_id, safe="")
        )
        if obj.state not in ("running", "paused"):
            raise ApiError(
                obj.get("failure", {}).get("code", "EnvironmentUnavailable"),
                obj.get("failure", {}).get("cause") or obj.state,
            )
        return Box(self, obj.sandbox_id)

    async def run_once(self, argv, environment=None, opts=None):
        return await self.run(
            await self.prepare(target(environment)), argv_call(argv), opts
        )

    async def submit(self, env, call, opts):
        o = dict(opts or {})
        key = o.pop("idempotency_key", None) or str(uuid.uuid4())
        trace = o.pop("traceparent", None)
        o.pop("client_wait_timeout", None)
        for field, name in (
            ("labels", "labels"),
            ("envs", "envs"),
            ("background", "background"),
            ("working_directory", "cwd"),
        ):
            if field in o:
                call[name] = o.pop(field)
        body = dict(environment=env, session_id=self.id, call=call)
        if self.labels is not None:
            body["session_labels"] = self.labels
        for field, name in (
            ("timeout", "run_timeout_ms"),
            ("queue_timeout", "wait_timeout_ms"),
        ):
            if field in o:
                body[name] = round(seconds(o.pop(field)) * 1000)
        body.update(o)
        row = await self.t.json("POST", "/operations", body, key=key, traceparent=trace)
        return Pending(self.t, row.sandbox_id, row.operation_id)

    async def run(self, env, call, opts=None):
        limit = (opts or {}).get("client_wait_timeout")
        handle = None

        async def execute():
            nonlocal handle
            handle = await self.submit(env, call, opts)
            return await handle.wait()

        try:
            return await asyncio.wait_for(
                execute(), None if limit is None else seconds(limit)
            )
        except asyncio.TimeoutError as exc:
            raise ClientWaitTimeout(
                handle.sandbox_id if handle else env.get("sandbox_id"),
                handle.id if handle else None,
            ) from exc


class Pending:
    def __init__(self, t, sandbox_id, oid):
        self.t, self.sandbox_id, self.id = t, sandbox_id, oid

    async def iter_output(self, cursor=0):
        """Yield SSE records from the original run, with a resumable UTF-8 cursor."""
        req = request.Request(
            self.t.root + "/operations/" + parse.quote(self.id, safe="") + "/output",
            headers={
                "Authorization": "Bearer " + self.t.token,
                "Last-Event-ID": str(cursor),
            },
        )

        class NoRedirect(request.HTTPRedirectHandler):
            def redirect_request(self, *args):
                return None

        response = await asyncio.to_thread(
            request.build_opener(NoRedirect).open, req, None, 60
        )
        event = "message"
        try:
            while True:
                line = await asyncio.to_thread(response.readline)
                if not line:
                    raise ApiError(
                        "TransportError", "Output stream ended before receipt"
                    )
                text = line.decode().rstrip()
                if text.startswith("event:"):
                    event = text[6:].strip()
                if text.startswith("data:"):
                    yield record({"event": event, "data": json.loads(text[5:].strip())})
                    if event == "end":
                        return
        finally:
            response.close()

    async def wait(self):
        while True:
            status, value, _ = await self.t.call(
                "GET", "/operations/" + self.id + "/result"
            )
            if status != 202:
                value["outputs"] = Outputs(self.t, self.id, value.get("outputs"))
                return value
            await asyncio.sleep(0.15)


class Outputs:
    def __init__(self, t, operation, initial=None):
        self.initial = initial
        self.operation_id = operation
        self.t, self.path = t, "/operations/" + operation + "/outputs"

    async def list(self):
        v = await self.t.json("GET", self.path)
        files = [
            record(
                dict(
                    path=i.path,
                    required=i.required,
                    status=i.status,
                    reason=i.get("reason_code"),
                    size=i.size_bytes,
                    sha256=i.sha256,
                )
            )
            for i in v["items"]
        ]
        return record(
            dict(
                state=v.status,
                files=files,
                settled=all(i.status not in ("pending", "staged") for i in files),
            )
        )

    async def wait(self, client_wait_timeout=timedelta(seconds=30)):
        return await observe(
            self.list,
            lambda v: v.settled,
            client_wait_timeout,
            self.initial,
            operation_id=self.operation_id,
        )

    async def download(self, path):
        items = (await self.t.json("GET", self.path))["items"]
        f = next((i for i in items if i.path == path), None)
        if f is None:
            raise ValueError("Undeclared output / 未声明的产物")
        if f.status != "ready":
            return record(
                dict(
                    path=path,
                    status=f.status,
                    reason=f.get("reason_code"),
                    download_status="unavailable",
                )
            )
        try:
            _, data, _ = await self.t.call(
                "GET", self.path + "/" + f.output_id + "/content", raw=True
            )
            if (
                len(data) != f.size_bytes
                or hashlib.sha256(data).hexdigest() != f.sha256
            ):
                raise ApiError("IntegrityError", "Invalid digest")
            return record(
                dict(
                    path=path,
                    status=f.status,
                    bytes=data,
                    sha256=f.sha256,
                    download_status="downloaded",
                )
            )
        except ApiError as exc:
            if exc.status in (401, 403):
                raise
            return record(
                dict(
                    path=path,
                    status=f.status,
                    reason=exc.code,
                    download_status="failed",
                )
            )


class Box(Lifecycle,RuntimeBox):
    def __init__(self, session, id):
        self.session, self.id, self.closed = session, id, False
        self.path = "/environments/" + parse.quote(id, safe="")
        self.commands, self.files = Commands(self), Files(self)

    def live(self):
        if self.closed:
            raise ApiError("ClientClosed", "Workspace client is closed")

    async def close(self):
        self.closed = True

    async def kill(self):
        return Release(self, await self.session.t.json("DELETE", self.path))

    async def destroy(self):
        try:
            return await self.kill()
        finally:
            await self.close()

    async def get_release(self):
        return (await self.session.t.json("GET", self.path)).release

    async def patch_metadata(self, patch):
        self.live()
        return await self.session.t.json("PATCH", self.path + "/metadata", patch)


class Release(Record):
    def __init__(self, box, value):
        super().__init__(value)
        self.box = box

    async def wait(self, client_wait_timeout=timedelta(seconds=30)):
        return await observe(
            self.box.get_release,
            lambda v: v.state == "confirmed",
            client_wait_timeout,
            self,
            self.box.id,
        )


class Commands:
    def __init__(self, box):
        self.box = box

    def env(self):
        self.box.live()
        return {"mode": "connect", "sandbox_id": self.box.id}

    async def run(self, argv, opts=None):
        return await self.box.session.run(self.env(), argv_call(argv), opts)

    async def submit(self, argv, opts=None):
        return await self.box.session.submit(self.env(), argv_call(argv), opts)

    async def run_in_session(self, shell_id, command, opts=None):
        return await self.box.session.run(
            self.env(),
            {"type": "shell.run", "shell_session_id": shell_id, "command": command},
            opts,
        )

    async def create_session(self, working_directory="/workspace"):
        self.box.live()
        t = self.box.session.t
        path = self.box.path + "/shell-sessions"
        s = await t.json("POST", path, {"cwd": working_directory})
        end = time.monotonic() + 30
        while s.state == "opening":
            if time.monotonic() >= end:
                raise ClientWaitTimeout(self.box.id)
            await asyncio.sleep(0.15)
            s = await t.json("GET", path + "/" + s.session_id)
        if s.state != "open":
            raise ApiError("ShellUnavailable", s.state)
        return s.session_id

    async def delete_session(self, id):
        return await self.box.session.t.json(
            "DELETE", self.box.path + "/shell-sessions/" + parse.quote(id, safe="")
        )

    def cmdpath(self, id):
        self.box.live()
        return self.box.path + "/commands/" + parse.quote(id, safe="")

    async def get_command_status(self, id):
        return await self.box.session.t.json("GET", self.cmdpath(id) + "/status")

    async def get_background_command_logs(self, id, cursor=0):
        _, data, h = await self.box.session.t.call(
            "GET", self.cmdpath(id) + "/logs?cursor=" + str(cursor), raw=True
        )
        return record(
            dict(
                content=data.decode(),
                cursor=int(h["execd-commands-tail-cursor"]),
                has_more=h["x-command-has-more"] == "true",
            )
        )

    async def interrupt(self, id):
        return await self.box.session.t.json(
            "POST", self.cmdpath(id) + "/interrupt", {}
        )
