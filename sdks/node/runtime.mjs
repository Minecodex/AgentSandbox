import { randomUUID } from "node:crypto";
const enc = encodeURIComponent;
export function runtimeClient(c) {
  c.createVolume = (
    name,
    managerId,
    capacityGib = 1,
    { idempotencyKey = randomUUID() } = {},
  ) =>
    c.json(
      "POST",
      "/volumes",
      { name, manager_id: managerId, capacity_gib: capacityGib },
      { key: idempotencyKey },
    );
  c.listVolumes = (filters = {}) =>
    c.json("GET", "/volumes?" + new URLSearchParams(filters));
  c.getVolume = (id) => c.json("GET", "/volumes/" + enc(id));
  c.deleteVolume = (id) => c.json("DELETE", "/volumes/" + enc(id));
  c.configurePrewarm = ({
    id,
    name,
    templateId,
    managerId,
    desired = 1,
    ttlMinutes = 30,
  }) =>
    c.json("POST", "/prewarm", {
      id,
      name,
      template_id: templateId,
      manager_id: managerId,
      desired,
      ttl_minutes: ttlMinutes,
    });
  c.deletePrewarm = (id) => c.json("DELETE", "/prewarm/" + enc(id));
  c.listPrewarm = () => c.json("GET", "/prewarm");
}
export function runtimeSession(s, box) {
  s.acquireWarm = async (
    id,
    { name = s.id, metadata = {}, idempotencyKey = randomUUID() } = {},
  ) => {
    const v = await s.client.json(
      "POST",
      "/prewarm/" + enc(id) + "/acquire",
      { name, metadata, session_id: s.id, session_labels: s.labels },
      { key: idempotencyKey },
    );
    return box(v.sandboxId);
  };
}
export function runtimeBox(b, ApiError) {
  b.openChannel = ({
    port,
    terminalId,
    cursor = 0,
    readOnly = false,
    traceparent,
    labels = [],
  } = {}) => {
    if (b.closed) throw new ApiError("ClientClosed", "Client closed");
    return b.c.json(
      "POST",
      b.path + "/channels",
      {
        kind: terminalId ? "terminal" : "tcp",
        port,
        terminal_id: terminalId,
        cursor,
        read_only: readOnly,
        session_id: b.session.id,
        session_labels: b.session.labels,
        labels,
      },
      { trace: traceparent },
    );
  };
  b.openTerminal = async ({ argv, opts = {} } = {}) => {
    const r = await b.session.run(
      { mode: "connect", sandbox_id: b.id },
      { type: "terminal.open", argv },
      { ...opts, background: true },
    );
    return new Terminal(b, r.id, r.operationId);
  };
  b.terminal = (id, operationId) => new Terminal(b, id, operationId);
  b.connectService = async (port, path = "/", options = {}) => {
    if (!path.startsWith("/") || path.startsWith("//"))
      throw new TypeError("Invalid service path");
    const v = await b.openChannel({ port, ...options });
    return openSocket(v.url.replace(/^http/, "ws").replace(/\/$/, "") + path);
  };
}
async function openSocket(url) {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  await new Promise((yes, no) => {
    socket.addEventListener("open", yes, { once: true });
    socket.addEventListener(
      "error",
      () => no(Error("Data channel unavailable / 数据通道不可用")),
      { once: true },
    );
  });
  return socket;
}
class Terminal {
  constructor(box, id, operationId) {
    Object.assign(this, {
      box,
      id,
      operationId,
      cursor: 0,
      socket: null,
      queue: [],
      pending: Buffer.alloc(0),
      queuedBytes: 0,
      done: false,
      wake: null,
    });
  }
  async connect({
    cursor = this.cursor,
    readOnly = false,
    labels = [],
    traceparent,
  } = {}) {
    await this.disconnect();
    this.cursor = cursor;
    const ticket = await this.box.openChannel({
      terminalId: this.id,
      cursor,
      readOnly,
      labels,
      traceparent,
    });
    this.done = false;
    this.queue = [];
    this.pending = Buffer.alloc(0);
    this.queuedBytes = 0;
    const socket = new WebSocket(ticket.url);
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      if (!(event.data instanceof ArrayBuffer)) {
        socket.close();
        return;
      }
      const bytes = Buffer.from(event.data);
      this.pending = Buffer.concat([this.pending, bytes]);
      if (this.pending.length > 262144 || this.queuedBytes > 4 * 1024 * 1024) {
        socket.close();
        return;
      }
      let n;
      while ((n = this.pending.indexOf(10)) >= 0) {
        const raw = this.pending.subarray(0, n);
        this.pending = this.pending.subarray(n + 1);
        try {
          const frame = JSON.parse(raw.toString());
          if (frame.type === "heartbeat") continue;
          if (frame.type === "output")
            frame.data = Buffer.from(frame.data_base64, "base64");
          this.queue.push(frame);
          this.queuedBytes += raw.length;
        } catch {
          socket.close();
        }
        this.wake?.();
      }
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.done = true;
      this.wake?.();
    });
    await new Promise((yes, no) => {
      socket.addEventListener("open", yes, { once: true });
      socket.addEventListener(
        "error",
        () => no(Error("Terminal connection failed / 终端连接失败")),
        { once: true },
      );
    });
    return this;
  }
  send(v) {
    if (this.socket?.readyState !== WebSocket.OPEN)
      throw Error("Terminal disconnected / 终端已断开");
    this.socket.send(Buffer.from(JSON.stringify(v) + "\n"));
  }
  write(data) {
    const bytes = Buffer.from(data);
    if (bytes.length > 32768) throw new RangeError("Terminal input limit");
    this.send({ type: "input", data_base64: bytes.toString("base64") });
  }
  resize(cols, rows) {
    this.send({ type: "resize", cols, rows });
  }
  interrupt() {
    this.send({ type: "interrupt" });
  }
  async *events() {
    if (!this.socket) await this.connect();
    for (;;) {
      if (!this.queue.length) {
        if (this.done) return;
        await new Promise((resolve) => (this.wake = resolve));
        this.wake = null;
        continue;
      }
      const frame = this.queue.shift();
      this.queuedBytes = Math.max(
        0,
        this.queuedBytes - JSON.stringify(frame).length,
      );
      if (frame.type === "output") this.cursor = frame.next_cursor;
      else if (frame.type === "gap") this.cursor = frame.cursor;
      yield frame;
      if (frame.type === "exit") return;
    }
  }
  async disconnect() {
    this.socket?.close();
    this.socket = null;
    this.done = true;
    this.wake?.();
  }
  async close() {
    await this.disconnect();
    return this.box.commands.interrupt(this.id);
  }
}
