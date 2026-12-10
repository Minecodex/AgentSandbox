import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { initialStore } from "../src/fixtures.ts";
import { submitWorkspace } from "../src/control.ts";
import { getCommandStatus } from "../src/command-api.ts";
import { defaultRequest, submit, advance, traceStatus } from "../src/model.ts";

test("execution contract resolves local references and describes the lifecycle states returned by the demo", async () => {
  const api = JSON.parse(
    await readFile(new URL("../../contracts/execution.openapi.json", import.meta.url), "utf8"),
  );
  assert.equal(api.openapi, "3.1.0");
  function walk(value) {
    if (!value || typeof value !== "object") return;
    if (value.$ref) {
      assert.match(value.$ref, /^#\//);
      assert.ok(
        value.$ref
          .slice(2)
          .split("/")
          .reduce((n, k) => n?.[k], api),
        value.$ref,
      );
    }
    for (const child of Object.values(value)) walk(child);
  }
  walk(api);
  const contracts = api.components.schemas,
    post = api.paths["/projects/{projectId}/operations"].post;
  assert.ok(post.parameters.some((p) => p.$ref.endsWith("/Key")));
  assert.equal(api.components.parameters.Key.required, true);
  assert.deepEqual(contracts.Placement.properties.state.enum, ["unconfirmed", "guestPending", "ready"]);
  assert.ok(
    api.paths["/internal/attempts/{attemptId}/receipts/{receiptId}"].put.security.some(
      (policy) => "RunnerCredential" in policy,
    ),
  );
  const examples = post.requestBody.content["application/json"].examples;
  const { readWorkspace, writeWorkspace, verifyWorkspace, oneShot } = examples;
  assert.equal(readWorkspace.value.environment.mode, "connect");
  assert.deepEqual(readWorkspace.value.call.argv, ["python3", "tools/inspect_manifest.py"]);
  for (const item of [writeWorkspace, verifyWorkspace]) {
    assert.deepEqual(item.value.environment, readWorkspace.value.environment);
    assert.equal(item.value.session_id, readWorkspace.value.session_id);
  }
  assert.equal(writeWorkspace.value.call.path, "notes.md");
  assert.deepEqual(writeWorkspace.value.required_evidence, ["workspace_diff"]);
  assert.deepEqual(verifyWorkspace.value.call.argv, ["python3", "tools/check_workspace.py"]);
  const args = oneShot.value;
  assert.deepEqual(args.call.argv, ["python3", "tools/append_operation_marker.py"]);
  assert.equal(args.environment.mode, "create");
  assert.equal(args.environment.artifact.kind, "image");
  assert.ok(api.paths["/projects/{projectId}/evidence-policy"].put);
  assert.ok(contracts.Projection.properties.coverage_gaps);
  assert.deepEqual(contracts.CoverageGap.properties.source.enum, ["workspace", "egress"]);
  const q = {
    ...defaultRequest("atlas-search"),
    managerId: args.environment.manager_id,
    scenario: "releaseLag",
  };
  const accepted = submit(initialStore(), q, "contract-example", 0);
  for (const run of [accepted.run, advance(accepted.store, 4000).runs[0]]) {
    assert.ok(contracts.Execution.properties.state.enum.includes(run.phase));
    assert.ok(contracts.Release.properties.state.enum.includes(run.receipt.release));
    assert.ok(contracts.Projection.properties.state.enum.includes(traceStatus(run)));
  }
  assert.equal(
    api.paths["/internal/attempts/{attemptId}/sources/{source}/events"].post.security[0].RunnerCredential
      .length,
    0,
  );
});

test("the public contract keeps queue receipts and admission failures apart from executed commands", async () => {
  const spec = JSON.parse(
    await readFile(new URL("../../contracts/execution.openapi.json", import.meta.url), "utf8"),
  );
  const { schemas } = spec.components,
    p = "/projects/{projectId}";
  assert.equal(schemas.SubmitOperation.properties.wait_timeout_ms.default, 30000);
  assert.equal(schemas.SubmitOperation.properties.wait_timeout_ms.minimum, 0);
  assert.equal(schemas.SubmitOperation.properties.wait_timeout_ms.maximum, 120000);
  assert.deepEqual(schemas.QueueReceipt.properties.state.enum, [
    "waiting",
    "dispatched",
    "cancelled",
    "timedOut",
    "blocked",
  ]);
  assert.ok(schemas.QueueReceipt.required.includes("operation_id"));
  assert.ok(schemas.RejectedRequest.required.includes("request_id"));
  for (const key of ["attempt_id", "exit_code", "duration_ms"]) {
    assert.ok(!schemas.RejectedRequest.properties[key]);
    assert.ok(!schemas.QueueReceipt.properties[key]);
  }
  for (const route of ["/operations", "/operations/{operationId}", "/operations/{operationId}/cancel"]) {
    const item = spec.paths[p + route];
    const op = route === "/operations/{operationId}" ? item.get : item.post;
    assert.ok(op.responses[200].content["application/json"].schema.$ref.endsWith("/AcceptedOperation"));
  }
  const byKey = spec.paths[p + "/operation-receipts/by-key"];
  assert.ok(byKey.get);
  assert.equal(byKey.post, undefined);
  assert.ok(byKey.get.parameters.some((param) => param.$ref.endsWith("/Key")));
  assert.ok(spec.paths[p + "/sessions/{sessionId}/timeline"].get);
  assert.ok(spec.paths[p + "/admission-checks"].post);
  assert.deepEqual(schemas.RejectedRequest.properties.intent.enum, ["dispatch", "check"]);
  assert.ok(schemas.SessionTimelinePage.properties.events);
  assert.ok(schemas.SessionTimelinePage.properties.summary.properties.changed_files);
  assert.ok(schemas.Execution.properties.started_at);
  assert.ok(spec.paths[p + "/requests/{requestId}"].get);
  assert.deepEqual(spec.paths[p + "/evidence-policy"].put.security, [{ ConsoleAdmin: [] }, { ConsoleSession: [] }]);
  assert.ok(spec.components.securitySchemes.ProjectCredential);
  assert.ok(spec.components.securitySchemes.RunnerCredential);
});

test("sources, output delivery and original SSH receipt policy have project-scoped wire contracts", async () => {
  const a = JSON.parse(
      await readFile(new URL("../../contracts/execution.openapi.json", import.meta.url), "utf8"),
    ),
    c = a.components.schemas,
    root = "/projects/{projectId}";
  assert.ok(a.paths[root + "/workspace-sources"].post.requestBody.content["multipart/form-data"]);
  assert.ok(c.Target.oneOf[0].properties.workspace_source.$ref.endsWith("/BoundWorkspaceSource"));
  assert.ok(c.BoundWorkspaceSource.oneOf.some(v=>v.$ref?.endsWith("/CopiedWorkspaceSource")));
  assert.ok(!c.Target.oneOf.find(v=>v.properties.mode.const==="connect").properties.workspace_source);
  assert.ok(!c.Target.oneOf[0].required?.includes("mode"));
  assert.ok(c.Target.oneOf[0].properties.resources.$ref.endsWith("/SizeOverride"));
  assert.ok(a.paths[root + "/operations/{operationId}/outputs"].get);
  assert.ok(
    a.paths[root + "/operations/{operationId}/outputs/{outputId}/content"].get.responses[200].content[
      "application/octet-stream"
    ],
  );
  assert.equal(c.SubmitOperation.properties.run_timeout_ms.minimum, 1000);
  assert.equal(c.SubmitOperation.properties.run_timeout_ms.maximum, 86400000);
  assert.ok(!("client_wait_ms" in c.SubmitOperation.properties));
  assert.ok(c.SubmitOperation.properties.outputs.items);
  const response =
    a.paths[root + "/operations/{operationId}"].get.responses[200].content["application/json"].examples
      .sshTimeout.value;
  assert.equal(response.execution.exit_code, 1);
  assert.equal(response.execution.receipt_source, "policy");
  assert.equal(response.execution.remote_exit_confirmed, false);
  assert.equal(response.execution.remote_exit_code, null);
  assert.equal(response.execution.ended_at, null);
  assert.deepEqual(
    response.execution.ssh_recovery.attempts.map((x) => [x.number, x.result]),
    [1, 2, 3, 4, 5].map((n) => [n, "timed_out"]),
  );
  assert.ok(!c.Reconcile.properties.manual_result);
});

test("retention and storage contracts use one seven-day session policy and a configurable private API address", async () => {
  const a = JSON.parse(
    await readFile(new URL("../../contracts/execution.openapi.json", import.meta.url), "utf8"),
  );
  assert.equal(a.components.schemas.SessionRetention.properties.days.const, 7);
  for (const name of [
    "Operation",
    "QueueReceipt",
    "RejectedRequest",
    "SessionTimelinePage",
    "OutputReceipt",
    "OperationOutputs",
    "SourceReceipt",
    "UploadedSource",
  ])
    assert.equal(
      a.components.schemas[name].properties.retention.$ref,
      "#/components/schemas/SessionRetention",
      name,
    );
  assert.equal(a.components.schemas.OutputStoragePolicy.properties.limit_bytes.default, 1024 ** 3);
  assert.equal(
    a.components.schemas.OutputStoragePolicy.properties.max_file_bytes.default,
    256 * 1024 ** 2,
  );
  assert.deepEqual(a.paths["/projects/{projectId}/storage-policy"].put.security, [{ ConsoleAdmin: [] }, { ConsoleSession: [] }]);
  assert.ok(a.components.schemas.SourceManifest.required.includes("session_id"));
  assert.match(a.servers[0].url, /^http:\/\/192\.168\./);
  assert.ok(!Object.keys(a.paths).some((path) => /patch|apply|writeback/.test(path)));
});

test("background SDK examples return a native command handle and probe the app independently", async () => {
  const api = JSON.parse(await readFile(new URL("../../contracts/execution.openapi.json", import.meta.url), "utf8"));
  const examples = api.paths["/projects/{projectId}/operations"].post.requestBody.content["application/json"].examples;
  const start = examples.startService.value, probe = examples.checkService.value, project = "agent-lab";
  const seed = { ...initialStore(), serial: 0, runs: [], instances: [], providerObjects: [] };
  const accepted = submitWorkspace(seed, {
    ...defaultRequest(project), session: start.session_id, managerId: "mgr-lab-docker",
    needsDiff: false, task: "serve", background: start.call.background,
  }, "start", "box", 0);
  assert.ok(accepted.run, accepted.error);
  const commandId = accepted.run.receipt.commandId;
  assert.ok(commandId);
  const status = getCommandStatus(accepted.store, project, accepted.run.sandbox, commandId);
  assert.equal(status.value.running, true, "startup acknowledgement does not await HTTP health");
  assert.equal(status.value.id, commandId);
  assert.equal(status.value.operationId, accepted.run.id);
  assert.equal(status.value.content, start.call.argv.join(" "));
  assert.equal(start.call.background, true);
  assert.equal(probe.call.service_id, undefined);
  const result = submit(advance(accepted.store, 2000), {
    ...accepted.run.request, task: "probeService", background: false, service: undefined,
    serviceId: undefined, servicePort: 8000, servicePath: "/",
  }, "probe", 2100);
  assert.ok(result.run, result.error);
  const receipt = advance(result.store, 4000).runs[0];
  assert.equal(receipt.phase, "succeeded");
  assert.equal(receipt.outbox.find(e => e.kind === "command").value, probe.call.argv.join(" "));
  const shapes = api.components.schemas;
  assert.ok(shapes.Execution.properties.command_id);
  const exec = shapes.Call.oneOf.find(branch => branch.properties.type.const === "exec");
  assert.equal(exec.properties.background.type, "boolean");
  for (const key of Object.keys(probe.call)) assert.ok(exec.properties[key], key);
  assert.ok(!exec.properties.service_id, "normal HTTP probes need no service wrapper");
});
