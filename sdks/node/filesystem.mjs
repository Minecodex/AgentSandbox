import { createHash } from "node:crypto";
export function workspacePath(path, root = false) {
  if (typeof path !== "string") throw new TypeError("Invalid workspace path / 工作区路径无效");
  let value = path.replaceAll("\\", "/");
  for (const prefix of ["/workspace", "C:/workspace"]) {
    if (value.toLowerCase() === prefix.toLowerCase()) value = ".";
    else if (value.toLowerCase().startsWith(prefix.toLowerCase() + "/")) value = value.slice(prefix.length + 1);
  }
  if (root && ["", "."].includes(value)) return ".";
  if (!value || value.split("/").some((v) => ["", ".", ".."].includes(v)) || /[:\0]/.test(value))
    throw new TypeError("Path must stay in the workspace / 路径必须位于工作区");
  return value;
}
export class FileTools {
  constructor(session, connected, ApiError) { this.s = session; this.env = connected; this.ApiError = ApiError; }
  run(action, path, fileOptions, opts, fields = {}) {
    return this.s.run(this.env(), { type: "files." + action, path: workspacePath(path, ["list", "search", "stat"].includes(action)), ...fields, ...(fileOptions && { file_options: fileOptions }) }, opts);
  }
  writeText(path, text, options = {}) {
    const { mode, parents = false, expectedVersion, ...opts } = options;
    return this.run("write", path, { parents, ...(mode !== undefined && { mode }) }, opts, { text, expected_version: expectedVersion });
  }
  writeBytes(path, data, options = {}) {
    const { mode, parents = false, expectedVersion, ...opts } = options;
    return this.run("write", path, { data_base64: Buffer.from(data).toString("base64"), parents, ...(mode !== undefined && { mode }) }, opts, { expected_version: expectedVersion });
  }
  async *readBytesStream(path, { offset = 0, limit } = {}) {
    this.env();workspacePath(path);
    let remaining = limit, version;
    while (remaining === undefined || remaining > 0) {
      const r = (await this.run("read", path, { offset, limit: Math.min(1048576, remaining ?? 1048576) })).file;
      if (version !== undefined && version !== r.version) throw new this.ApiError("FileChanged", "File changed during read / 读取期间文件已变化");
      version = r.version;
      const bytes = Buffer.from(r.base64, "base64");
      if(createHash("sha256").update(bytes).digest("hex")!==r.chunkSha256) throw new this.ApiError("IntegrityError","File chunk checksum mismatch / 文件分块校验失败");
      if (bytes.length) yield bytes;
      if (!r.hasMore || !bytes.length) break;
      offset = r.nextOffset;
      if (remaining !== undefined) remaining -= bytes.length;
    }
  }
  async readBytes(path, options) { const chunks = []; for await (const b of this.readBytesStream(path, options)) chunks.push(b); return Buffer.concat(chunks); }
  async readText(path, options) { return (await this.readBytes(path, options)).toString("utf8"); }
  async listDirectory(path = ".", { depth = 1, limit = 1000 } = {}) { return (await this.run("list", path, { depth, limit })).file; }
  async search(pattern, path = ".", { depth = 8, limit = 1000 } = {}) { return (await this.run("search", path, { pattern, depth, limit })).file; }
  async stat(path) { return (await this.run("stat", path)).file; }
  mkdir(path, options = {}) { const { parents = false, mode, ...opts } = options; return this.run("mkdir", path, { parents, ...(mode !== undefined && { mode }) }, opts); }
  remove(path, options = {}) { const { recursive = false, ...opts } = options; return this.run("remove", path, { recursive }, opts); }
  rename(path, destination, opts) { return this.run("rename", path, { destination: workspacePath(destination) }, opts); }
  chmod(path, mode, opts) { return this.run("chmod", path, { mode }, opts); }
  async writeFiles(entries, opts = {}) {
    const results = [];
    for (const [index,{ path, data, mode, parents }] of entries.entries()) {
      const options={...opts,mode,parents};
      if(options.idempotencyKey) options.idempotencyKey=createHash("sha256").update(options.idempotencyKey+":files:"+index).digest("hex");
      results.push(await (typeof data === "string" ? this.writeText(path, data, options) : this.writeBytes(path, data, options)));
    }
    return results;
  }
}
