import type { WorkspaceFiles } from "./workspace-source.ts";

const utf8 = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let v = i;
  for (let bit = 0; bit < 8; bit++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
  return v >>> 0;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
export function toBase64(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}
export function workspaceBytes(value: WorkspaceFiles[string]): Uint8Array<ArrayBuffer> {
  return "text" in value ? utf8.encode(value.text) : fromBase64(value.base64);
}

// A deterministic uncompressed ZIP. Both indices use UTF-8 path names and CRC-32 for the original bytes.
export function packageWorkspace(files: WorkspaceFiles): Uint8Array<ArrayBuffer> {
  const entries = Object.keys(files)
    .filter((p) => p !== "dist/app.zip")
    .sort()
    .map((path) => {
      if (
        path.startsWith("/") ||
        path.includes("\\") ||
        /^[A-Za-z]:/.test(path) ||
        path.includes("\u0000") ||
        path.split("/").some((part) => !part || part === "." || part === "..")
      )
        throw new Error("Invalid workspace archive path");
      const name = utf8.encode(path),
        bytes = workspaceBytes(files[path]);
      return { name, bytes, crc: crc32(bytes), offset: 0 };
    });
  const localSize = entries.reduce((n, e) => n + 30 + e.name.length + e.bytes.length, 0);
  const centralSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22),
    view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (v: number) => {
    view.setUint16(pos, v, true);
    pos += 2;
  };
  const u32 = (v: number) => {
    view.setUint32(pos, v, true);
    pos += 4;
  };
  const append = (v: Uint8Array) => {
    out.set(v, pos);
    pos += v.length;
  };
  const fields = (entry: (typeof entries)[number]) => {
    u16(20);
    u16(0x0800);
    u16(0);
    u16(0);
    u16(33); // Stored, 1980-01-01
    u32(entry.crc);
    u32(entry.bytes.length);
    u32(entry.bytes.length);
    u16(entry.name.length);
    u16(0);
  };
  for (const entry of entries) {
    entry.offset = pos;
    u32(0x04034b50);
    fields(entry);
    append(entry.name);
    append(entry.bytes);
  }
  for (const entry of entries) {
    u32(0x02014b50);
    u16(20);
    fields(entry);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(entry.offset);
    append(entry.name);
  }
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(centralSize);
  u32(localSize);
  u16(0);
  return out;
}
