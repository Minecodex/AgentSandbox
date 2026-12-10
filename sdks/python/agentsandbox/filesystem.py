"""Workspace file tools, backed by native executor operations and the audit ledger."""
import base64


def workspace_path(path, root=False):
    if not isinstance(path, str):
        raise ValueError("Invalid workspace path / 工作区路径无效")
    value = path.replace("\\", "/")
    for prefix in ("/workspace", "C:/workspace"):
        if value.lower() == prefix.lower():
            value = "."
        elif value.lower().startswith(prefix.lower() + "/"):
            value = value[len(prefix) + 1:]
    if root and value in ("", "."):
        return "."
    if not value or any(p in ("", ".", "..") for p in value.split("/")) or any(c in value for c in ":\0"):
        raise ValueError("Path must stay in the workspace / 路径必须位于工作区")
    return value


class Files:
    def __init__(self, box):
        self.box = box

    async def _run(self, action, path, options=None, opts=None, **fields):
        call = dict(type="files." + action, path=workspace_path(path, action in ("list", "search", "stat")), **fields)
        if options:
            call["file_options"] = options
        return await self.box.session.run(self.box.commands.env(), call, opts)

    async def write_text(self, path, text, opts=None, *, mode=None, parents=False, expected_version=None):
        options = {"parents": parents}
        if mode is not None:
            options["mode"] = mode
        return await self._run("write", path, options, opts, text=text, expected_version=expected_version)

    async def write_bytes(self, path, data, opts=None, *, mode=None, parents=False, expected_version=None):
        options = {"data_base64": base64.b64encode(data).decode(), "parents": parents}
        if mode is not None:
            options["mode"] = mode
        return await self._run("write", path, options, opts, expected_version=expected_version)

    async def read_bytes_stream(self, path, *, offset=0, limit=None):
        from .client import ApiError
        self.box.live()
        workspace_path(path)
        remaining, version = limit, None
        while remaining is None or remaining > 0:
            size = min(1024 * 1024, remaining) if remaining is not None else 1024 * 1024
            r = (await self._run("read", path, {"offset": offset, "limit": size})).file
            if version is not None and r.version != version:
                raise ApiError("FileChanged", "File changed during read / 读取期间文件已变化")
            version = r.version
            data = base64.b64decode(r.base64, validate=True)
            import hashlib
            if hashlib.sha256(data).hexdigest()!=r.chunk_sha256: raise ApiError("IntegrityError","File chunk checksum mismatch / 文件分块校验失败")
            if data:
                yield data
            if not r.has_more or not data:
                break
            offset = r.next_offset
            if remaining is not None:
                remaining -= len(data)

    async def read_bytes(self, path, *, offset=0, limit=None):
        return b"".join([v async for v in self.read_bytes_stream(path, offset=offset, limit=limit)])

    async def read_text(self, path, encoding="utf8"):
        return (await self.read_bytes(path)).decode(encoding)

    async def list_directory(self, path=".", *, depth=1, limit=1000):
        return (await self._run("list", path, {"depth": depth, "limit": limit})).file

    async def search(self, pattern, path=".", *, depth=8, limit=1000):
        return (await self._run("search", path, {"pattern": pattern, "depth": depth, "limit": limit})).file

    async def stat(self, path):
        return (await self._run("stat", path)).file

    async def mkdir(self, path, *, parents=False, mode=None, opts=None):
        options = {"parents": parents}
        if mode is not None:
            options["mode"] = mode
        return await self._run("mkdir", path, options, opts)

    async def remove(self, path, *, recursive=False, opts=None):
        return await self._run("remove", path, {"recursive": recursive}, opts)

    async def rename(self, path, destination, opts=None):
        return await self._run("rename", path, {"destination": workspace_path(destination)}, opts)

    async def chmod(self, path, mode, opts=None):
        return await self._run("chmod", path, {"mode": mode}, opts)

    async def write_files(self, entries, opts=None):
        results = []
        for index, entry in enumerate(entries):
            data = entry.get("data", entry.get("text", ""))
            writer = self.write_text if isinstance(data, str) else self.write_bytes
            options=dict(opts or {})
            if options.get("idempotency_key"):
                import hashlib
                options["idempotency_key"]=hashlib.sha256((options["idempotency_key"]+":files:"+str(index)).encode()).hexdigest()
            results.append(await writer(entry["path"], data, options, mode=entry.get("mode"), parents=entry.get("parents", False)))
        return results
