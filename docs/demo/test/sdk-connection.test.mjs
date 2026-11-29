import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRequest, languages } from "../src/model.ts";
import { defaultServerURL, parseServerURL } from "../src/sdk-connection.ts";
import { snippet } from "../src/sdk-examples.ts";

test("SDK transport supports private HTTP and HTTPS prefixes without credentials or URL parameters", () => {
  assert.equal(parseServerURL(defaultServerURL), "http://192.168.10.20:8080/api/v1");
  assert.equal(
    parseServerURL("  https://sandbox.internal.example:9443/teams/atlas/api/v1/  "),
    "https://sandbox.internal.example:9443/teams/atlas/api/v1",
  );
  assert.equal(parseServerURL("http://[fd00::2]:8080/"), "http://[fd00::2]:8080");
  for (const value of [
    "",
    "/api/v1",
    "10.0.0.4:8080/api",
    "javascript:test",
    "ssh://target",
    "https://u:secret@host/api",
    "https://user@host",
    "https://@host",
    "http://server/api?token=secret",
    "http://server/api#token",
    "http://server/api?",
    "http://server/a b",
    "http://server:70000",
    "https:///host",
    "https://server\\api",
  ]) {
    assert.equal(parseServerURL(value), null, value);
  }
});

test("every entry point in each proposed SDK builds a client with the chosen private Server URL", () => {
  const baseURL = "https://sandbox.cluster.lan:9443/prefix/api/v1";
  for (const language of languages) {
    const q = { ...defaultRequest("agent-lab"), language, session: "private-sdk" };
    for (const [request, options] of [
      [q, { lifetime: "workspace" }],
      [q, { lifetime: "job", advanced: true, idempotencyKey: "first" }],
      [
        { ...q, instance: "sbx-selected", task: "write", note: "workspace-edit" },
        { lifetime: "workspace", durable: true, idempotencyKey: "file-step" },
      ],
      [
        { ...q, task: "package", outputs: [{ path: "dist/app.zip", required: true }] },
        { lifetime: "workspace", clientWaitMs: 3000 },
      ],
    ]) {
      const result = snippet(request, true, { ...options, baseURL });
      assert.ok(result.includes(baseURL), language + " " + request.task);
      assert.match(result, /base_url|baseUrl|WithBaseURL/);
      assert.match(result, /SANDBOX_TOKEN/);
      assert.doesNotMatch(result, /sandbox\.example\.invalid|192\.168\.10\.20/);
    }
    assert.equal(
      snippet(q, false, { baseURL: "https://user:private-password@server.example/api/v1" }),
      "",
    );
  }
});
