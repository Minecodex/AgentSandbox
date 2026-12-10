import https from "node:https";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { SandboxClient } from "../sdks/node/index.mjs";
const state = JSON.parse(readFileSync("/repo/artifacts/live/run.json"));
const c = new SandboxClient({
  baseUrl: "http://api:8080/api/v1",
  projectId: "acceptance",
  token: state.token,
});
const certDir = "/repo/artifacts/live/";
const tls = {
  ca: readFileSync(certDir + "ca.crt"),
  cert: readFileSync(certDir + "docker-runner.crt"),
  key: readFileSync(certDir + "docker-runner.key"),
};
function send(path, body, method = "POST") {
  return new Promise((resolve, reject) => {
    const r = https.request(
      "https://api:8443" + path,
      { ...tls, method, headers: { "content-type": "application/json" } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    r.on("error", reject);
    r.end(JSON.stringify(body));
  });
}
async function until(fn) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error("Evidence waterline did not advance");
}
const session = c.session("watermark-" + randomUUID()),
  box = await session.createContainer({
    managerId: "test-docker",
    image: "rust:1.97.1-slim-bookworm",
    cpu: 0.25,
    memoryGib: 0.125,
    diskGib: 1,
  });
try {
  const h = await box.commands.submit(["sleep", "6"]);
  const op = await c.json("GET", "/operations/" + h.id);
  const root =
    "/internal/attempts/" + op.attemptId + "/sources/workspace/events";
  const stamp = new Date().toISOString();
  const event = (seq, text) => ({
    event_id: h.id + "-" + seq,
    operation_id: h.id,
    attempt_id: op.attemptId,
    source: "workspace",
    source_seq: seq,
    kind: "file",
    occurred_at: stamp,
    summary: text,
  });
  const put = (...events) => send(root, { operation_id: h.id, events });
  const proof = async () =>
    await c.json("GET", "/operations/" + h.id + "/evidence");
  assert.equal(await put(event(3, "three")), 200);
  await until(async () => {
    const v = await proof();
    const w = v.projection.streams.find((s) => s.source === "workspace");
    return (
      v.projection.state === "gap" &&
      w.watermark === 0 &&
      w.missing.join(",") === "1,2"
    );
  });
  assert.equal(await put(event(1, "one"), event(1, "one")), 200);
  assert.equal(await put(event(2, "two")), 200);
  await until(
    async () =>
      (await proof()).projection.streams.find((s) => s.source === "workspace")
        .watermark === 3,
  );
  assert.equal(
    await put({ ...event(4, "wrong"), attempt_id: "foreign-attempt" }),
    422,
  );
  assert.equal(await put(event(2, "changed")), 200);
  await until(async () => (await proof()).projection.state === "conflict");
  assert.equal(
    (await proof()).items.filter((e) => e.source === "workspace").length,
    3,
  );
  const stale = {
    project_id: "acceptance",
    operation_id: h.id,
    attempt_id: op.attemptId,
    manager_id: "test-docker",
    sandbox_id: box.id,
    lease_generation: 0,
    kind: "exit",
    occurred_at: stamp,
    backend_instance_id: op.placement.backendInstanceId,
    backend_command_id: op.execution.commandId,
    outcome: "succeeded",
    exit_code: 0,
  };
  assert.equal(
    await send(
      "/internal/attempts/" + op.attemptId + "/receipts/" + randomUUID(),
      stale,
      "PUT",
    ),
    409,
  );
  assert.equal((await h.wait()).exitCode, 0);
  console.log(
    "Original mTLS attempt: out-of-order arrivals, duplicate replay, conflict preservation, foreign attempt and fenced receipt verified",
  );
} finally {
  await (await box.destroy()).wait();
}
