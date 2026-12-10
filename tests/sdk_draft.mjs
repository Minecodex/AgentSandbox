import assert from "node:assert/strict";
import { build } from "../docs/demo/node_modules/esbuild/lib/main.js";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve, join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const temp = await mkdtemp(join(tmpdir(), "asb-draft-"));
try {
  const outfile = join(temp, "draft.mjs");
  await build({
    entryPoints: [resolve("docs/demo/src/live/sdk-draft.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
  });
  const { initialDraft, prepareDraft, codeFor, executeDraft } = await import(
    pathToFileURL(outfile)
  );
  await build({
    entryPoints: [resolve("docs/demo/src/live/api.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(temp, "api.mjs"),
  });
  const { LiveApi } = await import(pathToFileURL(join(temp, "api.mjs")));
  const draft = {
    ...initialDraft,
    cpu: "2",
    timeout: "2000",
    queue: "3000",
    clientWait: "10000",
    outputs: '[{"path":"report.txt","required":true}]',
    trace: "00-0123456789abcdef0123456789abcdef-76543210abcdef01-01",
  };
  assert.deepEqual(prepareDraft(draft).environment.resources, { cpu: 2 });
  for (const lang of ["Python", "Go", "Rust", "Node.js"]) {
    const code = codeFor(
      draft,
      { id: "p", name: "p", config: {} },
      lang,
      "http://private.example/api/v1",
      "new",
    );
    assert.match(code, /create_container|createContainer|CreateContainer/);
    assert.match(code, /report.txt/);
    assert.doesNotMatch(code, /memory_gib|memoryGib|MemoryGiB/);
  }
  const sent = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init });
    return new Response(
      JSON.stringify(
        url.endsWith("/result")
          ? { exit_code: 0 }
          : { operation_id: "original-op", sandbox_id: "box" },
      ),
      { status: 200 },
    );
  };
  try {
    const api = new LiveApi(
      "project-token",
      "en",
      "http://private.example/api/v1",
    );
    let accepted;
    await executeDraft(
      api,
      "p",
      draft,
      { mode: "connect", sandbox_id: "box" },
      (v) => (accepted = v.operation_id),
    );
    assert.equal(accepted, "original-op");
    const body = JSON.parse(sent[0].init.body);
    assert.equal(
      sent[0].url,
      "http://private.example/api/v1/projects/p/operations",
    );
    assert.equal(sent[0].init.headers.traceparent, draft.trace);
    assert.equal(body.run_timeout_ms, 2000);
    assert.equal(body.wait_timeout_ms, 3000);
    assert.equal(body.client_wait_timeout, undefined);
    sent.length = 0;
    await assert.rejects(
      executeDraft(
        api,
        "p",
        { ...draft, clientWait: "0" },
        { mode: "connect", sandbox_id: "box" },
        () => {},
      ),
      /observation ended/,
    );
    assert.equal(
      sent.length,
      1,
      "A local observation timeout must not issue a retry or cancel",
    );
    globalThis.fetch = async () => new Promise(() => {});
    const start = performance.now();
    await assert.rejects(
      executeDraft(
        api,
        "p",
        { ...draft, clientWait: "10" },
        { mode: "connect", sandbox_id: "box" },
        () => {},
      ),
      /observation ended/,
    );
    assert.ok(
      performance.now() - start < 500,
      "A stalled HTTP request must respect the local wait limit",
    );
  } finally {
    globalThis.fetch = fetch;
  }
  console.log(
    "Live SDK draft verified private routing, per-field inheritance, four-language code, trace propagation and local-only wait timeout",
  );
} finally {
  if (
    dirname(temp) !== resolve(tmpdir()) ||
    !basename(temp).startsWith("asb-draft-")
  )
    throw Error("Unexpected temporary test path");
  await rm(temp, { recursive: true, force: true });
}
