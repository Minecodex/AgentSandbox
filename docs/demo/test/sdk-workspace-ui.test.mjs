import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gitExamples, exampleWorktree, inPlaceDirectories } from "../src/workspace-source.ts";
import { chromium } from "playwright-core";
import { defaultRequest, languages, workspaceNote } from "../src/model.ts";
import { initialStore } from "../src/fixtures.ts";
import { projectDefaults } from "../src/control.ts";
import { snippet } from "../src/sdk-examples.ts";
import { submitPlatformRequest } from "../src/admission.ts";

const entry = new URL("../index.html", import.meta.url).href;
let browser;
before(async () => {
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
    ].find(existsSync);
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--disable-background-networking", "--disable-sync"],
  });
});
after(async () => browser?.close());
async function open(t, hash = "", seed) {
  const ctx = await browser.newContext({
    viewport: { width: 1320, height: 910 },
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const faults = [];
  t.after(async () => {
    await ctx.close();
    assert.deepEqual(faults, []);
  });
  if (seed)
    await ctx.addInitScript((s) => {
      const k = "agent-sandbox-demo-v1:manager-state";
      if (!sessionStorage.getItem(k)) sessionStorage.setItem(k, JSON.stringify(s));
    }, seed);
  const p = await ctx.newPage();
  p.setDefaultTimeout(7000);
  p.on("pageerror", (e) => faults.push(e.message));
  p.on("console", (message) => { if (message.type() === "error") faults.push(message.text()); });
  await p.route(/^https?:\/\//, (r) => {
    faults.push(r.request().url());
    return r.abort();
  });
  await p.goto(entry + hash);
  await p.getByTestId("sdk-project").waitFor();
  return p;
}
const state = (p) =>
  p.evaluate(() => JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")));
const counts = (s) => [
  s.runs.length,
  (s.queue ?? []).length,
  (s.rejections ?? []).length,
  s.instances.length,
  s.serial,
];

test("background command recovery reconnects by native ID and reads only new bytes", async (t) => {
  const project = "atlas-search";
  const p = await open(t, `#sdk?project=${project}&workflow=background-command`);
  const ui = (id) => p.getByTestId(id);
  await p.setViewportSize({ width: 1440, height: 960 });
  assert.equal(await ui("sdk-task").inputValue(), "serve");
  for (const language of languages) {
    await ui("lang-" + language).click();
    const code = await ui("sdk-code").innerText();
    assert.match(code, /commands(?:\(\))?\.run/i);
    assert.match(code, /background/i);
    assert.match(code, /get_?command_?status/i);
    assert.match(code, /get_?background_?command_?logs/i);
    assert.match(code, /\.interrupt/i);
    assert.doesNotMatch(code, /services(?:\(\))?\.start|wait_?ready|receipts\.by_key|journal/i);
  }
  await ui("dispatch").click();
  const commandId = await ui("trace-command-id").innerText();
  const started = await state(p);
  const original = started.runs.find((run) => run.receipt?.commandId === commandId);
  assert.ok(original);
  assert.equal(original.phase, "running");
  assert.equal(await ui("application-health").getAttribute("data-state"), "pending");
  if (process.env.SDK_QA_DIR) await p.screenshot({ path: `${process.env.SDK_QA_DIR}/background-command-desktop.png` });
  await ui("trace-recover-command").click();
  assert.equal(await ui("command-sandbox-id").inputValue(), original.sandbox);
  assert.equal(await ui("command-id").inputValue(), commandId);
  await p.reload();
  await ui("command-connect").click();
  await ui("command-status").waitFor();
  assert.equal(await ui("command-operation-link").getAttribute("href"), `#traces/${original.id}?project=${project}`);
  const before = await state(p);
  assert.deepEqual(counts(before), counts(started));
  assert.equal(before.instances.find((box) => box.id === original.sandbox).expires,
    started.instances.find((box) => box.id === original.sandbox).expires);
  await p.waitForFunction((id) => {
    const current = JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state"));
    return current.providerObjects.some((box) => box.commands.some((command) => command.id === id && command.backgroundLog));
  }, commandId);
  await ui("command-read-logs").click();
  const first = await ui("command-log").textContent();
  assert.ok(first.length);
  assert.equal(Number(await ui("command-log-cursor").inputValue()), Buffer.byteLength(first));
  await ui("command-read-logs").click();
  const all = await ui("command-log").textContent();
  assert.equal(all, first);
  assert.equal(Number(await ui("command-log-cursor").inputValue()), Buffer.byteLength(all));
  const after = await state(p);
  assert.deepEqual(counts(after), counts(before));
  assert.deepEqual(after.instances.find((box) => box.id === original.sandbox).expires,
    before.instances.find((box) => box.id === original.sandbox).expires);
  await ui("locale").click();
  await ui("theme").click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.match(await p.title(), /AgentSandbox/);
  assert.equal(await p.locator("html").getAttribute("lang"), "en");
  assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await ui("sdk-tab-recovery").evaluate((tab) =>
    tab.getBoundingClientRect().right <= tab.parentElement.getBoundingClientRect().right), true);
  if (process.env.SDK_QA_DIR) await p.screenshot({ path: `${process.env.SDK_QA_DIR}/command-recovery-mobile.png`, fullPage: true });
  await ui("command-id").fill("cmd-unknown");
  await ui("command-connect").click();
  await ui("command-error").waitFor();
  assert.equal(await ui("command-operation-link").count(), 0);
  await ui("command-project").selectOption("agent-lab");
  await ui("command-sandbox-id").fill(original.sandbox);
  await ui("command-id").fill(commandId);
  await ui("command-connect").click();
  await ui("command-error").waitFor();
  assert.equal(await ui("command-operation-link").count(), 0);
  assert.deepEqual(counts(await state(p)), counts(before));
});

test("an HTTP background command survives refresh and independent probes until native interruption is confirmed", async (t) => {
  const project = "atlas-search", key = "service-test/start";
  const p = await open(t, `#sdk?project=${project}&workflow=background-command&key=${encodeURIComponent(key)}&clientWaitMs=3200`);
  const ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-task").inputValue(), "serve");
  assert.equal(await ui("sdk-lifetime").inputValue(), "workspace");
  assert.equal(await ui("service-port").inputValue(), "8000");
  assert.equal(await ui("sdk-network-mode").inputValue(), "inherit");
  await ui("service-port").fill("9000");
  for (const language of languages) {
    await ui("lang-" + language).click();
    const code = await ui("sdk-code").innerText();
    assert.match(code, /commands(?:\(\))?\.run/i);
    assert.match(code, /background/i);
    assert.match(code, /"9000"/);
    assert.match(code, /commands(?:\(\))?\.interrupt/i);
    assert.doesNotMatch(code, /wait_?ready/i);
    assert.match(code, /service-test\/start/);
  }
  await ui("dispatch").click();
  await p.waitForURL(/#traces\/op-/);
  await ui("trace-command-id").waitFor();
  assert.equal(await ui("application-health").getAttribute("data-state"), "pending");
  await ui("client-observation").waitFor({ state: "detached" });
  await p.locator('[data-testid="application-health"][data-state="healthy"]').waitFor();
  assert.equal(await ui("behavior-result").innerText(), "执行中");
  const startUrl = p.url();
  const original = (await state(p)).runs.find((r) => r.key === key);
  assert.equal(original.phase, "running");
  assert.equal(original.network.mode, "inherit");
  assert.match(await ui("service-local-endpoint").innerText(), /localhost:9000/);
  await p.reload();
  await p.locator('[data-testid="application-health"][data-state="healthy"]').waitFor();
  await ui("service-run-probe").click();
  await ui("service-probe-path").fill("/missing.html");
  await ui("dispatch").click();
  await ui("behavior-result").locator(".sb-failed").waitFor();
  const failed = (await state(p)).runs.find((r) => r.request.task === "probeService" && r.sandbox === original.sandbox);
  assert.equal(failed.request.servicePath, "/missing.html");
  assert.equal(failed.phase, "failed");
  assert.match(await ui("behavior-command").innerText(), /localhost:9000\/missing.html/);
  await p.goto(startUrl);
  await ui("service-run-probe").click();
  await p.waitForURL(/task=probeService/);
  assert.equal(await ui("sdk-workspace-id").innerText(), original.sandbox);
  assert.equal(await ui("sdk-network-mode").inputValue(), "inherit");
  assert.match(await ui("sdk-code").innerText(), /http:\/\/localhost:9000\//);
  await ui("dispatch").click();
  await p.waitForURL((u) => u.hash.startsWith("#traces/") && !u.href.includes(original.id));
  await p.locator(".sb-succeeded", { hasText: "成功" }).first().waitFor();
  const snapshot = await state(p);
  const probe = snapshot.runs.find((r) => r.request.task === "probeService" && r.sandbox === original.sandbox);
  assert.equal(probe.request.serviceId, undefined);
  assert.equal(probe.request.servicePort, 9000);
  assert.equal(probe.phase, "succeeded");
  assert.match(await ui("behavior-command").innerText(), /localhost:9000\//);
  assert.equal(snapshot.runs.find((r) => r.id === original.id).service.state, "ready");
  assert.deepEqual(probe.network, original.network);
  await ui("continue-workspace").click();
  await ui("sdk-task").selectOption("append");
  const append = await runAndWait(p);
  assert.ok(append.concurrentCommandIds.includes(original.receipt.commandId));
  assert.match(await ui("workspace-change-attribution").innerText(), /后台命令并行/);
  await ui("continue-workspace").click();
  await ui("sdk-task").selectOption("write");
  await ui("sdk-note").fill("Written through the SDK file API");
  const write = await runAndWait(p);
  assert.equal(write.sandbox, original.sandbox);
  assert.match(await ui("workspace-change-attribution").innerText(), /文件 API 确认提交的版本/);
  assert.equal(await ui("workspace-change-attribution").getByRole("link").count(), 0);
  await ui("diagnostics-toggle").click();
  assert.equal(await ui("backend-command-id").count(), 0);
  await p.goto(entry + `#sdk?project=agent-lab&task=probeService&instance=${original.sandbox}&serviceId=${original.service.id}`);
  await ui("sdk-project").waitFor();
  assert.equal(await ui("dispatch").isDisabled(), true);
  assert.equal(await ui("service-local-endpoint").count(), 0);
  await p.goto(entry + `#sdk?project=${project}&replay=${original.id}`);
  await ui("dispatch").click();
  await p.waitForURL(new RegExp("#traces/" + original.id));
  assert.equal((await state(p)).runs.filter((r) => r.key === key).length, 1);
  await ui("service-stop").click();
  await ui("behavior-result").locator(".sb-cancelled").waitFor();
  const stoppedSnapshot = await state(p);
  const interrupted = stoppedSnapshot.runs.find((r) => r.id === original.id);
  const stopped = interrupted.service;
  assert.equal(interrupted.receipt.cancel, "confirmed");
  assert.equal(interrupted.receipt.commandId, original.receipt.commandId);
  const native = stoppedSnapshot.providerObjects.flatMap((box) => box.commands)
    .find((command) => command.id === original.receipt.commandId);
  assert.equal(native.state, "cancelled");
  assert.ok(native.tree.exitedAt >= stopped.stopRequestedAt);
  assert.ok(stopped.stopRequestedAt && stopped.stoppedAt >= stopped.stopRequestedAt);
  await p.goto(startUrl);
  await p.locator('[data-testid="application-health"][data-state="unavailable"]').waitFor();
  await ui("trace-instance").click();
  await ui("box-tab-services").click();
  assert.match(await ui("workspace-services").innerText(), /workspace-http/);
  await p.goto(startUrl);
  await ui("trace-session-operations").click();
  for (const milestone of ["ready", "stopRequested", "stopped"])
    await p.locator(`[data-operation="${original.id}"][data-service-milestone="${milestone}"]`).waitFor();
  await ui("locale").click();
  await ui("theme").click();
  for (const width of [320, 390]) {
    await p.setViewportSize({ width, height: 844 });
    await p.goto(startUrl);
    assert.equal(await ui("application-health").innerText(), "Unavailable");
    assert.equal(await ui("behavior-result").innerText(), "Cancelled");
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await p.goto(entry + `#sdk?project=${project}&workflow=background-command`);
    await ui("sdk-http-command").waitFor();
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
});

test("Shell evidence names both concurrent background commands with project-scoped operation links", async (t) => {
  const project = "atlas-search";
  const p = await open(t, `#sdk?project=${project}&workflow=background-command`);
  const ui = (id) => p.getByTestId(id);
  const start = async (name, port) => {
    await ui("service-name").fill(name);
    await ui("service-port").fill(port);
    await ui("dispatch").click();
    await p.locator('[data-testid="application-health"][data-state="healthy"]').waitFor();
    const operation = new URL(p.url()).hash.split("?")[0].split("/")[1];
    return (await state(p)).runs.find((run) => run.id === operation);
  };
  const first = await start("workspace-api", "9020");
  await p.goto(entry + `#sdk?project=${project}&instance=${first.sandbox}&task=serve`);
  const second = await start("workspace-assets", "9021");
  assert.equal(second.sandbox, first.sandbox);
  await ui("continue-workspace").click();
  await ui("sdk-task").selectOption("append");
  const append = await runAndWait(p);
  assert.deepEqual(new Set(append.concurrentCommandIds), new Set([first.receipt.commandId, second.receipt.commandId]));
  const assertServices = async (section) => {
    for (const run of [first, second]) {
      const link = section.getByRole("link", { name: run.service.name, exact: true });
      assert.equal(await link.getAttribute("href"), `#traces/${run.id}?project=${project}`);
    }
  };
  await assertServices(ui("workspace-change-attribution"));
  await ui("diagnostics-toggle").click();
  await assertServices(ui("source-workspace"));

  const foreign = {
    ...second, id: "op-foreign-service",
    request: { ...second.request, project: "agent-lab" },
    service: { ...second.service, name: "Foreign project service" },
    receipt: { ...second.receipt, commandId: "cmd-foreign" },
  };
  const seed = await state(p);
  seed.runs = [...seed.runs.map((run) => run.id === append.id ? {
    ...run,
    concurrentCommandIds: [...run.concurrentCommandIds, "shared-directory", foreign.receipt.commandId],
  } : run), foreign];
  const isolated = await open(t, `#sdk?project=${project}`, seed);
  await isolated.goto(entry + `#traces/${append.id}?project=${project}`);
  const attribution = isolated.getByTestId("workspace-change-attribution");
  await assertServices(attribution);
  assert.match(await attribution.innerText(), /共享目录中的后台命令/);
  assert.doesNotMatch(await attribution.innerText(), /Foreign project service|cmd-foreign/);
  assert.equal(await attribution.getByRole("link").count(), 2);
});

test("SDK options keep invocation egress separate from every environment type", () => {
  for (const language of languages) {
    const request = { ...defaultRequest("atlas-search"), language, task: "fixture", network: { mode: "deny" } };
    for (const lifetime of ["workspace", "job"]) {
      const code = snippet(request, true, { lifetime });
      const invoke = code.search(lifetime === "job" ? /session\.(?:run_once|runOnce|RunOnce)/ : /(?:box|workspace)\.(?:commands(?:\(\))?\.run|Commands\.Run)/);
      assert.ok(invoke >= 0, language+" "+lifetime);
      assert.doesNotMatch(code.slice(0,invoke), /deny/, language+" environment");
      assert.match(code.slice(invoke), /network|Network/);
      assert.match(code.slice(invoke), /deny/);
    }
    const connected=snippet({...request,instance:"known-workspace"},false,{lifetime:"workspace"});
    assert.match(connected,/known-workspace/);
    assert.match(connected,/NetworkPolicy|network/);
    assert.doesNotMatch(connected,/create_container|createContainer|CreateContainer/);
  }
});

test("background SDK options retain call evidence, native deadlines, and output delivery", () => {
  for (const language of languages) {
    const request = {
      ...defaultRequest("atlas-search"),
      language,
      task: "serve",
      session: "service-label-test",
      service: { name: "workspace-http", port: 9010, readyPath: "/health", readyTimeoutMs: 31000 },
      sessionLabels: [{ key: "stage", value: "service-session" }],
      labels: [{ key: "stage", value: "service-call" }],
      runTimeoutMs: 120000,
      outputs: [{ path: "service.log", required: false }],
      network: { mode: "allowlist", hosts: ["fixtures.example.invalid"] },
    };
    const code = snippet(request, true, {
      lifetime: "workspace", clientWaitMs: 1700, workspaceKey: "service-open",
      idempotencyKey: "service-start", baseURL: "http://10.1.2.3:8090/api",
    });
    for (const value of ["10.1.2.3:8090", "atlas-search", "service-label-test", "service-session",
      "service-call", "120000", "9010", "fixtures.example.invalid", "service.log"])
      assert.ok(code.includes(value), language + " should render " + value);
    const startup = code.search(/execution[.](?:id|ID)/);
    assert.ok(startup >= 0 && startup < code.search(/execution\.[oO]utputs\.[wW]ait/));
    assert.doesNotMatch(code, /wait_?ready|service-open/i);
    assert.match(code, /service-start/);
    const start = code.search(/(?:box|workspace)\.(?:commands(?:\(\))?\.run|Commands\.Run)/);
    assert.ok(start >= 0, language + " command options");
    assert.doesNotMatch(code.slice(0, start), /fixtures\.example\.invalid/);
    for (const lifetime of ["workspace", "job"]) {
      const oneCall = snippet({ ...request, task: "fixture", service: undefined, network: { mode: "deny" } }, true, { lifetime });
      assert.match(oneCall, /deny/i);
    }
  }
});

test("the background workflow reports missing SSH lifecycle capability and a selected offline manager", async (t) => {
  const sdk = "#sdk?project=atlas-search&workflow=background-command";
  const ssh = await open(t, sdk + "&manager=mgr-core-ssh");
  const sshUi = (id) => ssh.getByTestId(id);
  assert.equal(await sshUi("sdk-task").inputValue(), "serve");
  assert.equal(await sshUi("dispatch").isDisabled(), true);
  assert.match(await sshUi("sdk-preflight").innerText(), /缺少原生命令管理能力/);

  const seed = initialStore();
  const chosen = "mgr-core-docker";
  assert.ok(seed.managers.some((m) => m.id === "mgr-core-docker-ci" && m.state === "verified"));
  seed.managers = seed.managers.map((m) => m.id === chosen
    ? { ...m, state: "failed", detail: "unreachable" }
    : m);
  const p = await open(t, sdk, seed);
  const ui = (id) => p.getByTestId(id);
  const before = counts(await state(p));
  assert.match(await ui("sdk-manager-unavailable").innerText(), /管理器的端点不可达/);
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-server-check").click();
  await p.waitForURL(/#traces\/req-/);
  const after = await state(p);
  assert.equal(after.runs.length, before[0]);
  assert.equal(after.instances.length, before[3]);
  const denial = after.rejections[0];
  assert.equal(denial.reason, "managerOffline");
  assert.equal(denial.managerId, chosen);
});

test("readiness diagnostics and an ordinary command's surviving process tree remain visible", async (t) => {
  const project = "atlas-search";
  const p = await open(t, `#sdk?project=${project}&workflow=background-command&scenario=readinessTimeout`);
  const ui = (id) => p.getByTestId(id);
  await ui("service-ready-timeout").fill("1");
  await ui("dispatch").click();
  const commandId = await ui("trace-command-id").innerText();
  await ui("continue-workspace").click();
  await ui("sdk-task").selectOption("inspect");
  const inspection = await runAndWait(p);
  const snapshot = await state(p);
  const background = snapshot.runs.find((run) => run.receipt?.commandId === commandId);
  assert.equal(background.sandbox, inspection.sandbox);
  assert.equal(background.phase, "running");
  assert.equal(background.service.readyAt, null);
  assert.ok(inspection.supervision.commandStartedAt >= background.supervision.commandStartedAt);
  await p.goto(entry + `#traces/${background.id}?project=${project}`);
  await p.locator('[data-testid="application-health"][data-state="unhealthy"]').waitFor();
  assert.match(await ui("service-diagnostic").innerText(), /就绪探测.*截止时间/);
  await p.goto(entry + `#sdk?project=${project}&task=inspect&scenario=residualChild&lifetime=job&key=surviving-child`);
  assert.equal(await ui("sdk-network-mode").inputValue(), "inherit");
  assert.equal(await ui("scenario").inputValue(), "residualChild");
  await ui("dispatch").click();
  await ui("residual-process-tree").waitFor();
  assert.match(await ui("residual-process-tree").innerText(), /父 Shell 已退出/);
  const run = (await state(p)).runs.find((r) => r.key === "surviving-child");
  assert.equal(run.phase, "running");
  assert.equal(run.network.mode, "inherit");
  await ui("request-cancel").click();
  await ui("confirm-cancel").click();
  await ui("cancel-confirmed").waitFor();
  assert.equal(await ui("residual-process-tree").count(), 0);
  await p.goto(entry + `#sdk?project=${project}&task=inspect&scenario=residualChild&background=true`);
  await ui("dispatch").click();
  await ui("residual-process-tree").waitFor();
  const backgroundResidual = await ui("residual-process-tree").innerText();
  assert.match(backgroundResidual, /后台命令继续占用一个执行槽/);
  assert.doesNotMatch(backgroundResidual, /工作区锁/);
});

test("four restart samples persist a distinct step and workspace identity before sending and recover read-only", () => {
  for (const language of languages) {
    const q = {
      ...defaultRequest("agent-lab"),
      language,
      task: "inspect",
      session: "review-day",
      waitTimeoutMs: 0,
    };
    for (const lifetime of ["workspace", "job"]) {
      const code = snippet(q, true, {
        lifetime,
        durable: true,
        idempotencyKey: "stable-step-17",
        workspaceKey: "box-01",
      });
      const saved = code.indexOf("stable-step-17");
      const opened = code.search(/session\.(?:[cC]reate|create_container|run_once|runOnce|RunOnce)/);
      assert.ok(saved >= 0 && opened > saved, language + " must save the step before any provider call");
      assert.match(code, /receipts(?:\(\))?\.(?:by_key|byKey)|Receipts\.ByKey/);
      assert.match(code, /sessions(?:\(\))?\.timeline|Sessions\.Timeline/);
      const recovery = code.slice(code.indexOf("restarted worker"));
      assert.doesNotMatch(
        recovery,
        /commands(?:\(\))?\.run\(|get_or_insert|getOrInsert|GetOrInsert|createContainer/i,
      );
      if (lifetime === "workspace") {
        assert.ok(code.indexOf("box-01") > saved && code.indexOf("box-01") < opened);
        assert.match(code, /sandbox_id/);
        assert.match(code, /queue_timeout=timedelta\(milliseconds=0\)|QueueTimeout: sandbox.Duration\(0 \* time.Millisecond\)|queue_timeout\(Duration::from_millis\(0\)\)|queueTimeoutMs: 0/);
      } else assert.doesNotMatch(code, /box-01|sandbox_id/);
    }
    const connected = snippet({ ...q, instance: "sbx-exact" }, false, {
      lifetime: "workspace",
      durable: true,
      idempotencyKey: "step-known",
      workspaceKey: "unused-create-key",
    });
    assert.match(connected, /sandbox_id/);
    assert.match(connected, /[Cc]onnect\(/);
    assert.doesNotMatch(connected, /unused-create-key|createContainer|create_container/);
  }
});

test("a busy workspace accepts a queued SDK step, zero wait records an explicit check, and a fresh client only reads scoped receipts", async (t) => {
  const seed = initialStore(),
    owner = seed.projects.find((p) => p.id === "agent-lab");
  const slot = "sdk-queue-restart",
    first = "workflow-502/first",
    later = "workflow-502/second",
    fast = "workflow-502/fail-fast";
  const req = {
    ...defaultRequest(owner.id),
    credential: owner.keys.find((k) => k.active).id,
    managerId: owner.defaults.managerId,
    task: "inspect",
    session: slot,
    scenario: "longRunning",
  };
  const suspended = {
    ...seed,
    projects: seed.projects.map((p) => (p.id === owner.id ? { ...p, enabled: false } : p)),
  };
  const prior = submitPlatformRequest(suspended, req, first, "open-502", Date.now());
  assert.ok(prior.rejection);
  const held = submitPlatformRequest(
    { ...prior.store, projects: seed.projects },
    req,
    first,
    "open-502",
    Date.now(),
  );
  assert.ok(held.run);
  const params = (key) =>
    new URLSearchParams({
      project: owner.id,
      instance: held.run.sandbox,
      session: slot,
      task: "inspect",
      key,
    });
  const p = await open(t, "#sdk?" + params(later), held.store),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-wait-timeout").inputValue(), "30");
  assert.equal(await ui("sdk-workspace-id").innerText(), held.run.sandbox);
  assert.match(await ui("sdk-preflight").innerText(), /可排队/);
  const baseline = counts(await state(p));
  await ui("sdk-durable-example").click();
  for (const language of languages) {
    await ui("lang-" + language).click();
    assert.match(await ui("sdk-code").innerText(), /workflow-502\/second/);
    assert.match(await ui("sdk-code").innerText(), /[Bb]y_?[Kk]ey/);
  }
  await ui("sdk-wait-timeout").fill("121");
  assert.equal(await ui("dispatch").isDisabled(), true);
  assert.equal(await ui("sdk-server-check").count(), 0);
  assert.deepEqual(counts(await state(p)), baseline);
  await ui("sdk-wait-timeout").fill("30");
  await ui("dispatch").click();
  await p.waitForURL(/#traces\/op-/);
  const queued = (await state(p)).queue.find((w) => w.key === later);
  assert.equal(queued.state, "waiting");
  assert.equal(queued.sandbox, held.run.sandbox);
  assert.equal(queued.deadline - queued.created, 30_000);
  await ui("admission-receipt").waitFor();
  await p.goto(entry + "#sdk?" + params(later));
  await ui("sdk-task").selectOption("verify");
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-load-original").click();
  assert.equal(await ui("sdk-task").inputValue(), "inspect");
  await ui("dispatch").click();
  await p.waitForURL(new RegExp("#traces/" + queued.id));
  assert.equal((await state(p)).queue.filter((w) => w.key === later).length, 1);
  await p.goto(entry + "#sdk?" + params(fast));
  await ui("sdk-wait-timeout").fill("0");
  assert.equal(await ui("dispatch").isDisabled(), true);
  assert.equal((await state(p)).rejections.length, baseline[2]);
  await ui("sdk-server-check").click();
  await p.waitForURL(/#traces\/req-/);
  const s = await state(p);
  const denial = s.rejections.find((v) => v.key === fast);
  assert.equal(denial.reason, "instanceBusy");
  assert.equal(denial.intent, "check");
  assert.equal(s.runs.length, baseline[0]);
  assert.equal(s.instances.length, baseline[3]);
  await ui("trace-session-operations").click();
  await p.waitForURL(/tab=timeline/);
  assert.equal(new URLSearchParams(p.url().split("?")[1]).get("session"), slot);

  // A different browser context has the platform snapshot but no SDK draft, old session or handle pointer.
  const rotated = {
    ...s,
    projects: s.projects.map((v) =>
      v.id !== owner.id
        ? v
        : {
            ...v,
            keys: [
              ...v.keys.map((k) => ({ ...k, active: false })),
              { id: "rotated-test-ref", label: "Replacement", active: true, issued: s.clock },
            ],
          },
    ),
  };
  const other = await open(t, "#sdk?project=agent-lab", rotated),
    lookup = (id) => other.getByTestId(id);
  await lookup("sdk-tab-receipts").click();
  assert.equal(await lookup("recover-project").inputValue(), "");
  assert.equal(await lookup("recover-search").isDisabled(), true);
  await lookup("recover-project").selectOption(owner.id);
  assert.equal(await lookup("recover-credential").inputValue(), "rotated-test-ref");
  const beforeLookup = counts(await state(other));
  const findKey = async (key) => {
    await lookup("recover-key").fill(key);
    await lookup("recover-search").click();
    return lookup("recover-result");
  };
  await findKey(later);
  assert.match(await lookup("recover-hit-" + queued.id).innerText(), /已排队/);
  await findKey(fast);
  assert.match(await lookup("recover-hit-" + denial.id).innerText(), /未执行/);
  await findKey(first);
  assert.match(await lookup("recover-hit-" + held.run.id).innerText(), /已受理/);
  assert.match(await lookup("recover-hit-" + prior.rejection.id).innerText(), /未执行/);
  await lookup("recover-credential").selectOption(req.credential);
  await lookup("recover-search").click();
  assert.match(await lookup("recover-result").innerText(), /凭据不可用/);
  assert.equal(await lookup("recover-hit-" + held.run.id).count(), 0);
  await lookup("recover-project").selectOption("atlas-search");
  assert.equal(await lookup("recover-key").inputValue(), "");
  assert.match(await (await findKey(first)).innerText(), /未查到/);
  await lookup("recover-project").selectOption(owner.id);
  await lookup("recover-mode").selectOption("session");
  await lookup("recover-session").fill(slot);
  await lookup("recover-search").click();
  assert.match(await lookup("recover-result").innerText(), /会话候选/);
  assert.equal(await lookup("recover-result").getByRole("button").count(), 4);
  await lookup("locale").click();
  await lookup("theme").click();
  await other.setViewportSize({ width: 390, height: 840 });
  assert.match(await lookup("recover-result").innerText(), /Session candidates/);
  assert.equal(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(counts(await state(other)), beforeLookup);
  await lookup("recover-hit-" + denial.id).click();
  await other.waitForURL(new RegExp("#traces/" + denial.id));
  await other.goto(entry + "#sdk?project=" + owner.id + "&replay=" + held.run.id);
  await lookup("sdk-tab-connection").click();
  assert.equal(await lookup("sdk-key").inputValue(), "rotated-test-ref");
  await lookup("sdk-tab-dispatch").click();
  assert.equal(await lookup("dispatch").isEnabled(), true);
  await lookup("dispatch").click();
  await other.waitForURL(new RegExp("#traces/" + held.run.id));
  assert.deepEqual(counts(await state(other)), beforeLookup);
});
async function runAndWait(p) {
  await p.getByTestId("dispatch").click();
  await p.waitForURL(/#traces\//);
  const op = new URL(p.url()).hash.slice(1).split("?")[0].split("/")[1];
  await p.waitForFunction(
    (id) =>
      JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")).runs.find(
        (r) => r.id === id,
      )?.phase === "succeeded",
    op,
  );
  return (await state(p)).runs.find((r) => r.id === op);
}

test("existing Shell examples use the selected Shell without initialization or cleanup", () => {
  for (const language of languages) {
    const request = { ...defaultRequest("atlas-search"), language, task: "shell", instance: "sbx-existing",
      shellSessionId: "shell-retained-state", shellCommand: 'echo "$RETAINED"; pwd' };
    const borrowed = snippet(request, false, { lifetime: "workspace" });
    assert.match(borrowed, /shell-retained-state/);
    assert.match(borrowed, /run_?in_?session/i);
    assert.match(borrowed, /RETAINED/);
    assert.doesNotMatch(borrowed, /create_?session|delete_?session|export DEMO|cd \/workspace/i);
    const owned = snippet({ ...request, shellSessionId: undefined }, false, { lifetime: "workspace" });
    assert.match(owned, /create_?session/i);
    assert.match(owned, /delete_?session/i);
  }
});

test("metadata creation keeps the supplied values and only explicit reusable patches render a mutation", () => {
  for (const language of languages) {
    const request = { ...defaultRequest("atlas-search"), language, task: "inspect",
      metadata: { environment: "prod", obsolete: "keep" } };
    const creation = snippet(request, true, { lifetime: "workspace" });
    assert.match(creation, /prod/);
    assert.match(creation, /keep/);
    assert.doesNotMatch(creation, /patch_?metadata/i);
    const metadataPatch = { environment: "test", obsolete: null };
    const patch = snippet({ ...request, instance: "sbx-existing", metadata: undefined }, false,
      { lifetime: "workspace", metadataPatch });
    assert.match(patch, /patch_?metadata/i);
    assert.match(patch, /obsolete/);
    assert.match(patch, /null|None|nil/);
    assert.doesNotMatch(snippet(request, true, { lifetime: "job", metadataPatch }), /patch_?metadata/i);
  }
});

test("SDK page exposes an opt-in commented metadata patch example only for reusable workspaces", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search");
  const ui = (id) => p.getByTestId(id);
  await ui("sdk-metadata").fill('{"environment":"prod","obsolete":"keep"}');
  const toggle = ui("sdk-metadata-patch-example");
  assert.equal(await toggle.getAttribute("aria-pressed", { timeout: 1000 }), "false");
  assert.doesNotMatch(await ui("sdk-code").innerText(), /patch_?metadata/i);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  for (const language of languages) {
    await ui("lang-" + language).click();
    const codeLines = await ui("sdk-code").locator(".sb-code-line > span").allTextContents();
    const patch = codeLines.filter((line) => /patch_?metadata/i.test(line));
    assert.equal(patch.length, 1, language);
    assert.match(patch[0], /^\s*(?:#|\/\/)/, language);
    assert.match(patch[0], /environment.*staging.*obsolete.*(?:null|None|nil)/, language);
  }
  await ui("sdk-lifetime").selectOption("job");
  assert.equal(await toggle.count(), 0);
  assert.doesNotMatch(await ui("sdk-code").innerText(), /patch_?metadata/i);
  await ui("sdk-lifetime").selectOption("workspace");
  const run = await runAndWait(p);
  assert.deepEqual((await state(p)).instances.find((box) => box.id === run.sandbox).metadata,
    { environment: "prod", obsolete: "keep" });
});

test("Shell and background use SDK-local observation options without exposing timer implementations", () => {
  for (const language of languages) {
    const request={...defaultRequest("atlas-search"),language,runTimeoutMs:120000,instance:"sbx-existing"};
    for (const shellSessionId of ["shell-borrowed",undefined]) {
      const code=snippet({...request,task:"shell",shellCommand:"pwd",shellSessionId},false,{lifetime:"workspace",clientWaitMs:1700});
      assert.match(code,/1700/);
      assert.match(code,/client_wait_timeout|clientWaitTimeoutMs|ClientWaitTimeout/);
      assert.doesNotMatch(code,/asyncio\.(?:shield|create_task|wait_for)|Promise\.race|tokio::spawn|startupDone|finally|defer.*delete_?session/);
      const cleanup=code.search(/delete_?session/i);
      if(shellSessionId)assert.equal(cleanup,-1);
      else assert.ok(cleanup>code.lastIndexOf("1700"),language+" cleanup follows confirmed Execution");
    }
    const bg=snippet({...request,task:"serve"},false,{lifetime:"workspace",clientWaitMs:1700});
    assert.match(bg,/1700/);
    assert.match(bg,/command ID unavailable/i);
    assert.doesNotMatch(bg,/timeout(?:Ms|:|=)\s*1700|\.wait\(/);
    assert.match(bg,/probe_?result/i);
    assert.match(bg,/per-probe/i);
  }
});

test("background shortcut keeps the chosen draft target and cannot fall back to Docker", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search&manager=mgr-core-ssh&workflow=background-command&session=custom-agent&language=Go");
  const ui = (id) => p.getByTestId(id);
  assert.equal(await ui("dispatch").isDisabled(), true);
  const before = counts(await state(p));
  const code = await ui("sdk-code").innerText();
  assert.match(code, /custom-agent/);
  assert.match(code, /mgr-core-ssh/);
  await ui("sdk-background-command").click();
  assert.equal(await ui("session").inputValue(), "custom-agent");
  assert.equal(await ui("lang-Go").getAttribute("aria-pressed"), "true");
  assert.equal(await ui("sdk-code").innerText(), code);
  assert.equal(await ui("dispatch").isDisabled(), true);
  assert.deepEqual(counts(await state(p)), before);
});

test("Shell shortcut leaves an unbound creation draft and an explicit instance choice in the original scope", async (t) => {
  const project = "atlas-search", manager = "mgr-core-docker-ci";
  const p = await open(t, `#sdk?project=${project}&manager=${manager}&runtime=docker&session=unbound-shell&language=Go&lifetime=job&key=unbound-shell-step`);
  const ui = (id) => p.getByTestId(id);
  await ui("sdk-metadata").fill('{"team":"ci"}');
  await ui("edit-labels").click();
  await ui("add-session-label").click();
  await ui("session-key-0").fill("title");
  await ui("session-value-0").fill("CI kept session");
  await ui("add-call-label").click();
  await ui("call-key-0").fill("workflow");
  await ui("call-value-0").fill("keep-draft");
  await ui("apply-labels").click();
  const snapshot = await state(p), before = counts(snapshot);
  await ui("sdk-persistent-shell").click();
  assert.equal(await ui("sdk-mode").inputValue(), "create");
  assert.equal(await ui("sdk-task").inputValue(), "shell");
  assert.equal(await ui("sdk-manager").inputValue(), manager);
  assert.equal(await ui("sdk-lifetime").inputValue(), "job");
  assert.equal(await ui("session").inputValue(), "unbound-shell");
  assert.equal(await ui("lang-Go").getAttribute("aria-pressed"), "true");
  assert.equal(await ui("sdk-metadata").inputValue(), '{"team":"ci"}');
  assert.match(await p.locator(".fabric-tag-summary").innerText(), /CI kept session/);
  assert.match(await p.locator(".fabric-tag-summary").innerText(), /keep-draft/);
  assert.equal(await ui("sdk-workspace-id").count(), 0);
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-shell-prerequisite").waitFor();
  await ui("sdk-mode").selectOption("connect");
  assert.equal(await ui("sdk-instance").inputValue(), "");
  assert.equal(await ui("sdk-workspace-id").count(), 0);
  const selected = snapshot.instances.find((box) => box.project === project && box.backend === "docker");
  await ui("sdk-instance").selectOption(selected.id);
  assert.equal(await ui("sdk-workspace-id").innerText(), selected.id);
  assert.equal(await ui("sdk-task").inputValue(), "shell");
  assert.deepEqual(counts(await state(p)), before);
});

test("Shell shortcut retains an existing workspace and its drafted session and call context", async (t) => {
  const project = "atlas-search", seed = initialStore();
  const selected = seed.instances.find((box) => box.project === project && box.backend === "docker");
  selected.metadata = { team: "retained" };
  const p = await open(t, `#sdk?project=${project}&instance=${selected.id}&session=bound-shell&language=Go&key=bound-shell-step`, seed);
  const ui = (id) => p.getByTestId(id);
  await ui("edit-labels").click();
  await ui("add-call-label").click();
  await ui("call-key-0").fill("stage");
  await ui("call-value-0").fill("bound-context");
  await ui("apply-labels").click();
  const before = counts(await state(p));
  await ui("sdk-persistent-shell").click();
  assert.equal(await ui("sdk-task").inputValue(), "shell");
  assert.equal(await ui("sdk-workspace-id").innerText(), selected.id);
  assert.equal(await ui("session").inputValue(), "bound-shell");
  assert.equal(await ui("lang-Go").getAttribute("aria-pressed"), "true");
  assert.match(await p.locator(".fabric-tag-summary").innerText(), /stage=bound-context/);
  const after = await state(p);
  assert.deepEqual(after.instances.find((box) => box.id === selected.id).metadata, selected.metadata);
  assert.deepEqual(counts(after), before);
});

test("direct persistent Shell workflows stay unbound until an instance is explicitly selected", async (t) => {
  const base = "#sdk?project=atlas-search&workflow=persistent-shell&manager=mgr-core-docker-ci&runtime=docker&key=direct-shell";
  const p = await open(t, base);
  const ui = (id) => p.getByTestId(id);
  const before = counts(await state(p));
  assert.equal(await ui("sdk-mode").inputValue(), "create");
  assert.equal(await ui("sdk-manager").inputValue(), "mgr-core-docker-ci");
  assert.equal(await ui("sdk-workspace-id").count(), 0);
  await p.goto(entry + base + "&mode=connect");
  assert.equal(await ui("sdk-instance").inputValue(), "");
  assert.equal(await ui("sdk-workspace-id").count(), 0);
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-shell-prerequisite").waitFor();
  assert.deepEqual(counts(await state(p)), before);
});

test("all Shell SDK examples apply a cwd only when the invocation explicitly supplies one", () => {
  for (const language of languages) {
    const request = { ...defaultRequest("atlas-search"), language, task: "shell", instance: "sbx-existing",
      shellSessionId: "shell-retained-state", shellCommand: "pwd" };
    const current = snippet(request, false, { lifetime: "workspace" });
    assert.doesNotMatch(current, /\bcwd\s*[:=(]|\/workspace/i, language);
    const explicit = snippet({ ...request, shellCwd: "/tmp/explicit" }, false, { lifetime: "workspace" });
    const invocation = explicit.split("\n").find((line) => /run_?in_?session/i.test(line));
    assert.ok(invocation, language);
    assert.match(explicit, /working_directory[=(]|workingDirectory:|WorkingDirectory:/, language);
    assert.match(explicit, /\/tmp\/explicit/, language);
    assert.match(invocation, /pwd/, language);
    assert.doesNotMatch(explicit, /create_?session|delete_?session|\/workspace/i, language);
  }
});

test("SDK metadata and persistent Shell retain separate identities and state across calls", async (t) => {
  const project = "atlas-search";
  const p = await open(t, `#sdk?project=${project}`);
  const ui = (id) => p.getByTestId(id);
  await p.setViewportSize({ width: 1440, height: 960 });
  await ui("sdk-metadata").fill('{"agentsandbox.io/project":"agent-lab"}');
  assert.equal(await ui("sdk-metadata").getAttribute("aria-invalid"), "true");
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-metadata").fill('{"team":"search","lifecycle":"scratch"}');
  for (const language of languages) {
    await ui("lang-" + language).click();
    const code = await ui("sdk-code").innerText();
    assert.match(code, /metadata/i);
    assert.doesNotMatch(code, /patch_?metadata/i);
    assert.match(code, /["']team["']/i);
  }
  const creation = await runAndWait(p);
  await ui("trace-sandbox-metadata").locator("summary").click();
  assert.match(await ui("trace-sandbox-metadata").innerText(), /scratch/);
  await ui("trace-instance").click();
  await ui("box-tab-metadata").click();
  await ui("metadata-patch").fill('{"team":"runtime","lifecycle":null}');
  await ui("save-metadata").click();
  const updated = await state(p);
  assert.deepEqual(updated.instances.find((box) => box.id === creation.sandbox).metadata, { team: "runtime" });
  assert.deepEqual(updated.runs.find((run) => run.id === creation.id).sandboxMetadata, { team: "search", lifecycle: "scratch" });
  await p.goto(entry + `#instances?project=${project}`);
  await ui("metadata-key-filter").fill("team");
  await ui("metadata-value-filter").fill("runtime");
  await ui(`box-${creation.sandbox}`).waitFor();
  await ui("metadata-value-filter").fill("search");
  await ui(`box-${creation.sandbox}`).waitFor({ state: "detached" });
  await p.goto(entry + `#instances/${creation.sandbox}?project=${project}&tab=shell`);
  await ui("shell-cwd").fill("/tmp");
  await ui("create-shell").click();
  const createdShell = (await state(p)).shellSessions.find((shell) => shell.sandboxId === creation.sandbox);
  assert.ok(createdShell);
  await ui(`open-shell-${createdShell.id}`).click();
  assert.equal(await ui("sdk-shell-session").inputValue(), createdShell.id);
  await ui("session").fill("sdk-shell-business-session");
  for (const language of languages) {
    await ui("lang-" + language).click();
    const code = await ui("sdk-code").innerText();
    assert.ok(code.includes(createdShell.id), language);
    assert.match(code, /run_?in_?session/i);
    assert.doesNotMatch(code, /create_?session|delete_?session|export DEMO/i);
    assert.match(code, /sdk-shell-business-session/);
  }
  await ui("sdk-shell-command").fill("export RETAINED=custom-state; cd /tmp/agent-work");
  const setup = await runAndWait(p);
  assert.equal(await ui("trace-shell-id").innerText(), createdShell.id);
  await ui("trace-continue-shell").click();
  await p.reload();
  assert.equal(await ui("sdk-shell-session").inputValue(), createdShell.id);
  await ui("sdk-shell-command").fill('echo "$RETAINED"; pwd');
  const query = await runAndWait(p);
  assert.equal(query.request.session, "sdk-shell-business-session");
  assert.equal(query.request.shellSessionId, setup.request.shellSessionId);
  assert.equal(query.sandbox, setup.sandbox);
  assert.notEqual(query.receipt.commandId, setup.receipt.commandId);
  assert.equal(query.shellResult.stdout.trim(), "custom-state\n/tmp/agent-work");
  assert.equal(await ui("trace-shell-id").innerText(), createdShell.id);
  await ui("evidence-filter-output").click();
  await ui("action-output").waitFor();
  assert.equal((await ui("action-output").textContent()).trim(), "custom-state\n/tmp/agent-work");
  if (process.env.SDK_QA_DIR) await p.screenshot({ path: `${process.env.SDK_QA_DIR}/persistent-shell-desktop.png` });
});

test("basic SDK samples reuse one box for independent operations without explicit telemetry parameters", () => {
  for (const language of languages) {
    const q = {
      ...defaultRequest("atlas-search"),
      session: "agent-a",
      language,
      task: "inspect",
      scenario: "normal",
      requiredEvidence: [],
      needsDiff: false,
    };
    const text = snippet(q, true, {
      lifetime: "workspace",
      idempotencyKey: "implicit",
      advanced: false,
    });
    assert.match(text, /session\.(?:create_container|createContainer|CreateContainer)\(/);
    assert.match(text, /inspect_manifest\.py/);
    assert.doesNotMatch(text, /notes\.md|write_text|writeText|WriteText/);
    assert.doesNotMatch(
      text,
      /session\.(operation|Operation)\(|implicit|traceparent|idempotency|scenario/i,
    );
    const advanced = snippet({ ...q, requiredEvidence: ["egress_destination"] }, true, {
      lifetime: "workspace",
      idempotencyKey: "first-key",
      advanced: true,
    });
    assert.equal(advanced.split("first-key").length - 1, 1);
    assert.match(advanced, /egress_destination/);
  }
});

test("ordinary navigation resumes the exact handle for inspect/write/verify; one session may deliberately open another", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search"),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-lifetime").inputValue(), "workspace");
  assert.equal(await ui("sdk-task").inputValue(), "inspect");
  assert.equal(await ui("sdk-advanced").getAttribute("aria-expanded"), "false");
  assert.equal(await ui("sdk-recovery-drill").count(), 0);
  assert.equal(await ui("sdk-guest-drill").count(), 0);
  await ui("sdk-advanced").click();
  assert.ok(await ui("sdk-recovery-drill").isVisible());
  assert.ok(await ui("sdk-guest-drill").isVisible());
  await ui("sdk-advanced").click();
  assert.equal(await ui("need-diff").isChecked(), false);
  assert.equal(await ui("need-egress").isChecked(), false);
  await ui("session").fill("sdk-workspace-chain");
  const first = await runAndWait(p);
  assert.ok(first.request.instance);
  assert.equal(first.request.instance, first.sandbox);
  await ui("nav-sdk").click();
  await ui("sdk-workspace-id").waitFor();
  assert.equal(await ui("session").inputValue(), "sdk-workspace-chain");
  assert.equal(await ui("sdk-instance").inputValue(), first.sandbox);
  assert.equal(await ui("sdk-task").inputValue(), "write");
  await ui("sdk-note").fill("check this workspace only");
  const second = await runAndWait(p);
  assert.equal(second.sandbox, first.sandbox);
  assert.notEqual(second.key, first.key);
  assert.notEqual(second.id, first.id);
  await ui("nav-sdk").click();
  assert.equal(await ui("sdk-task").inputValue(), "verify");
  const third = await runAndWait(p);
  assert.equal(third.sandbox, first.sandbox);
  assert.notEqual(third.key, second.key);
  await ui("nav-sdk").click();
  await ui("sdk-new-workspace").click();
  assert.equal(await ui("session").inputValue(), "sdk-workspace-chain");
  const fourth = await runAndWait(p);
  assert.notEqual(fourth.sandbox, first.sandbox);
  assert.equal(
    (await state(p)).instances.filter(
      (i) => [first.sandbox, fourth.sandbox].includes(i.id) && i.phase === "running",
    ).length,
    2,
  );
  await p.goto(entry + "#sdk?project=atlas-search&mode=create");
  assert.equal(await ui("sdk-lifetime").inputValue(), "job");
});

test("grant-and-return restores only that project's SDK draft and hydrates the new defaults", async (t) => {
  const s = initialStore();
  s.projects.push(projectDefaults("sdk-new-team", s.clock));
  const p = await open(t, "#sdk?project=sdk-new-team", s),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-no-manager-grant").isVisible(), true);
  assert.ok(await ui("dispatch").isDisabled());
  await ui("session").fill("retain-auth-draft");
  await ui("lang-Rust").click();
  await ui("need-egress").check();
  await ui("sdk-advanced").click();
  await ui("sdk-idempotency-key").fill("grant-return-key");
  await ui("sdk-grant-manager").click();
  await p.waitForURL(/from=sdk/);
  await ui("allow-mgr-core-docker").check();
  await ui("default-image").fill("registry.example.invalid/after-grant:1");
  await ui("default-ttl").fill("31");
  await ui("save-execution").click();
  await p.waitForURL(/resumeDraft=1/);
  assert.equal(await ui("session").inputValue(), "retain-auth-draft");
  assert.equal(await ui("need-egress").isChecked(), true);
  assert.equal(await ui("sdk-idempotency-key").inputValue(), "grant-return-key");
  assert.equal(await ui("lang-Rust").getAttribute("aria-pressed"), "true");
  assert.equal(await ui("sdk-image").inputValue(), "registry.example.invalid/after-grant:1");
  assert.equal(await ui("sdk-ttl").inputValue(), "31");
  assert.ok(await ui("dispatch").isEnabled());
  await p.goto(entry + "#sdk?project=agent-lab&resumeDraft=1");
  assert.notEqual(await ui("session").inputValue(), "retain-auth-draft");
  assert.equal(await ui("need-egress").isChecked(), false);
});

test("temporarily lost optional capture permits the work; explicit or project evidence policies block incompatible calls", async (t) => {
  const s = initialStore();
  s.projects.find((p) => p.id === "agent-lab").requiredEvidence = ["workspace_diff"];
  const p = await open(t, "#sdk?project=atlas-search&scenario=captureUnavailable", s),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-task").inputValue(), "append");
  assert.equal(await ui("sdk-lifetime").inputValue(), "workspace");
  await ui("need-diff").check();
  assert.ok(await ui("dispatch").isDisabled());
  await ui("need-diff").uncheck();
  await ui("need-egress").check();
  assert.ok(await ui("dispatch").isDisabled());
  await ui("need-egress").uncheck();
  const r = await runAndWait(p);
  assert.equal(r.phase, "succeeded");
  assert.equal(r.request.scenario, "captureUnavailable");
  assert.equal(r.request.task, "append");
  await p.goto(entry + "#sdk?project=agent-lab&scenario=captureUnavailable");
  assert.ok(await ui("need-diff").isChecked());
  assert.ok(await ui("need-diff").isDisabled());
  assert.ok(await ui("dispatch").isDisabled());
});

test("a failed optional Web Crypto digest permits the first write into a new workspace and preserves its content", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search&task=write"),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("sdk-lifetime").inputValue(), "workspace");
  await ui("session").fill("first-write-without-diff");
  await ui("sdk-note").fill("checked without a diff material");
  await p.evaluate(() =>
    Object.defineProperty(crypto.subtle, "digest", {
      configurable: true,
      value: async () => {
        throw Error("unavailable in this test");
      },
    }),
  );
  const r = await runAndWait(p),
    s = await state(p);
  const box = s.instances.find((i) => i.id === r.sandbox);
  assert.ok(box);
  assert.equal(r.request.preparedWrite?.digest ?? null, null);
  assert.equal(workspaceNote(s, box), "checked without a diff material");
});

function unzipStored(bytes) {
  const entries = new Map();
  let pos = 0;
  while (pos + 30 <= bytes.length && bytes.readUInt32LE(pos) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(pos + 8), 0);
    const length = bytes.readUInt32LE(pos + 18),
      nameLength = bytes.readUInt16LE(pos + 26),
      extra = bytes.readUInt16LE(pos + 28);
    const name = bytes.subarray(pos + 30, pos + 30 + nameLength).toString("utf8");
    const start = pos + 30 + nameLength + extra;
    assert.ok(start + length <= bytes.length);
    entries.set(name, bytes.subarray(start, start + length));
    pos = start + length;
  }
  assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
  return entries;
}

test("all SDKs open each workspace source once and an explicit connect keeps the original baseline", () => {
  const git = gitExamples[1],
    tree = exampleWorktree(["tests/local-case.txt"]);
  for (const language of languages) {
    const q = { ...defaultRequest("agent-lab"), language, task: "inspect" };
    for (const source of [
      tree,
      { kind: "git", repository: git.repository, commit: git.commit },
      { kind: "inPlace", directory: inPlaceDirectories[0] },
    ]) {
      const request = {
        ...q,
        backend: source.kind === "inPlace" ? "local" : "docker",
        workspaceSource: source,
      };
      const created = snippet(request, true, { lifetime: "workspace" });
      const location = source.directory ?? source.repository;
      assert.ok(created.includes(location), language + "/" + source.kind);
      if (source.kind === "git") assert.ok(created.includes(git.commit));
      if (source.kind === "worktree") assert.ok(created.includes("tests/local-case.txt"));
      const joined = snippet({ ...request, instance: "sbx-exact" }, false, { lifetime: "workspace" });
      assert.ok(joined.includes("sbx-exact"));
      assert.ok(!joined.includes(location));
    }
  }
});

test("the first SDK write edits the selected Git baseline and a second operation reads the stored workspace", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search&task=write"),
    ui = (id) => p.getByTestId(id),
    rev = gitExamples[1];
  await ui("workspace-source-mode").selectOption("git");
  await ui("source-commit").fill(rev.commit);
  await ui("sdk-note").fill("new parser baseline\n");
  const run = await runAndWait(p);
  assert.equal(run.request.preparedWrite.before, "Committed parser checklist\n");
  assert.equal(run.workspaceSource.spec.commit, rev.commit);
  await ui("continue-workspace").click();
  await ui("workspace-baseline").waitFor();
  assert.equal(await ui("workspace-source-mode").count(), 0);
  await ui("sdk-task").selectOption("verify");
  const verified = await runAndWait(p);
  assert.equal(verified.sandbox, run.sandbox);
  assert.equal(verified.workspaceSource.baselineId, run.workspaceSource.baselineId);
  assert.equal(verified.exitCode, 0);
});

test("source-build samples in four languages declare outputs; a closed one-shot delivers the exact tracked and selected untracked bytes", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search"),
    ui = (id) => p.getByTestId(id);
  await ui("sdk-source-build").click();
  assert.equal(await ui("sdk-task").inputValue(), "package");
  assert.equal(await ui("workspace-source-mode").inputValue(), "worktree");
  assert.equal(await ui("sdk-lifetime").inputValue(), "workspace");
  await ui("source-include-tests/local-case.txt").check();
  assert.equal(await ui("source-include-fixtures/local-extra.bin").isChecked(), false);
  assert.equal(await ui("output-path-0").inputValue(), "dist/app.zip");
  assert.ok(await ui("output-required-0").isChecked());
  for (const language of languages) {
    await ui("lang-" + language).click();
    const s = await ui("sdk-code").innerText();
    assert.match(s, /dist\/app.zip/);
    assert.match(s, /parser-worktree/);
    assert.match(s, /tests\/local-case.txt/);
    assert.match(s, /RunCommandOpts|timeoutMs/);
    assert.match(s, /10000/);
    assert.match(s, /120000/);
    assert.match(s, /execution\.[oO]utputs\.[wW]ait/);
    assert.match(s, /execution\.[oO]utputs\.[dD]ownload/);
  }
  await ui("sdk-lifetime").selectOption("job");
  const run = await runAndWait(p);
  assert.equal(run.request.task, "package");
  assert.equal(run.request.instance, undefined);
  assert.equal(run.request.runTimeoutMs, 120000);
  assert.equal(Object.hasOwn(run.request, "clientWaitMs"), false);
  await p.waitForFunction(
    (id) => {
      const snapshot = JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state"));
      return ["ready", "failed", "missing"].includes(
        snapshot.runs.find((r) => r.id === id)?.deliveries?.[0]?.state,
      );
    },
    run.id,
    { timeout: 15000 },
  );
  const output = (await state(p)).runs.find((r) => r.id === run.id).deliveries[0];
  assert.equal(output.state, "ready", JSON.stringify(output));
  await ui("download-output-0").waitFor();
  await p.waitForFunction(
    (id) =>
      JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")).runs.find(
        (r) => r.id === id,
      )?.receipt?.release === "released",
    run.id,
  );
  await p.reload();
  await ui("download-output-0").waitFor();
  const s = await state(p),
    final = s.runs.find((r) => r.id === run.id);
  assert.equal(final.receipt.release, "released");
  assert.ok(await ui("workspace-baseline").isVisible());
  const foundDownload = p.waitForEvent("download");
  await ui("download-output-0").click();
  const download = await foundDownload;
  assert.equal(download.suggestedFilename(), "app.zip");
  const bytes = await readFile(await download.path());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), await ui("output-hash-0").innerText());
  const files = unzipStored(bytes);
  assert.match(files.get("notes.md").toString(), /uncommitted/i);
  assert.deepEqual([...files.get("fixtures/payload.bin")], [0, 1, 2, 3, 255]);
  assert.equal(files.get("tests/local-case.txt").toString(), "untracked parser case\n");
  assert.equal(files.has("fixtures/local-extra.bin"), false);
  await p.goto(entry + "#sdk?project=atlas-search&workflow=source-build");
  await ui("output-path-0").fill("dist/never-created.zip");
  const missing = await runAndWait(p);
  await p.locator('[data-testid="output-status-0"][data-state="missing"]').waitFor();
  assert.match(
    await ui("operation-outputs").getByTestId("output-summary").innerText(),
    /必需产物交付失败/,
  );
  await ui("trace-session-operations").click();
  assert.match(await ui("timeline-events").innerText(), /必需产物交付失败/);
  await p.goto(entry + "#sdk?project=atlas-search&instance=" + missing.sandbox);
  await ui("workspace-baseline").waitFor();
  assert.equal(await ui("workspace-source-mode").count(), 0);
});

test("client wait times out or stops locally; the same operation reaches its separate command deadline", async (t) => {
  const key = "client-watch/timeout";
  const base =
    "#sdk?project=atlas-search&manager=mgr-core-docker&mode=create&scenario=longRunning&task=inspect&session=deadline-spec";
  const p = await open(t, base + "&runTimeoutMs=3000&clientWaitMs=120&key=" + key),
    ui = (id) => p.getByTestId(id);
  await ui("dispatch").click();
  await ui("client-wait-ended").waitFor();
  assert.match(await ui("client-wait-ended").innerText(), /等待已到期/);
  const getRun = async () => (await state(p)).runs.find((r) => r.key === key);
  const first = await getRun();
  assert.equal(first.phase, "running");
  assert.equal(first.receipt.cancel, "none");
  assert.equal(await ui("command-sandbox-id").inputValue(), first.sandbox);
  assert.equal(await ui("command-id").inputValue(), first.receipt.commandId);
  await ui("command-connect").click();
  await ui("command-operation-link").click();
  await p.waitForFunction((k) => {
    const s = JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state"));
    return s.runs.find((r) => r.key === k)?.supervision?.deadlineReachedAt != null;
  }, key);
  const atDeadline = await getRun();
  assert.equal(atDeadline.supervision.cancelCause, "run_timeout");
  if (await ui("confirm-cancel").isVisible()) await ui("confirm-cancel").click();
  await ui("cancel-confirmed").waitFor();
  const ended = await getRun();
  assert.equal(ended.phase, "cancelled");
  assert.equal(ended.id, first.id);
  assert.equal(ended.supervision.runDeadlineAt - ended.supervision.commandStartedAt, 3000);
  assert.ok(ended.supervision.cancelConfirmedAt >= ended.supervision.cancelRequestedAt);
  await p.goto(entry + base + "&key=client-watch/stopped");
  await ui("dispatch").click();
  await ui("stop-client-wait").click();
  await ui("client-wait-ended").waitFor();
  const second = (await state(p)).runs.find((r) => r.key === "client-watch/stopped");
  assert.equal(second.phase, "running");
  assert.equal(second.receipt.cancel, "none");
  if (second.receipt.commandId) {
    assert.equal(await ui("command-id").inputValue(), second.receipt.commandId);
  } else {
    assert.equal(await ui("command-id").inputValue(), "");
    assert.match(await ui("command-pending-operation").getAttribute("href"), new RegExp(second.id));
  }
});

test("private Server configuration survives a reload, stays out of transport identity, and never sends the demo request to the entered host", async (t) => {
  const p = await open(t, "#sdk?project=atlas-search&key=private-endpoint-step"),
    ui = (id) => p.getByTestId(id);
  const base = "http://10.63.19.22:8180/sandbox/api/v1";
  await ui("sdk-connection-settings").click();
  assert.equal(await ui("sdk-server-url").inputValue(), "http://192.168.10.20:8080/api/v1");
  await ui("sdk-server-url").fill("https://agent:private-token-fixture@sandbox.lan/api/v1");
  assert.equal(await ui("sdk-server-url").getAttribute("aria-invalid"), "true");
  assert.equal(await ui("sdk-save-server-url").isDisabled(), true);
  assert.match(await ui("sdk-server-error").innerText(), /账号、密码/);
  assert.doesNotMatch(await ui("sdk-env").innerText(), /private-token-fixture/);
  await ui("locale").click();
  assert.match(await ui("sdk-server-error").innerText(), /Remove credentials/);
  assert.equal(
    await p.evaluate(() =>
      Object.values(sessionStorage).some((value) => value.includes("private-token-fixture")),
    ),
    false,
  );
  await ui("sdk-server-url").fill(base + "/");
  await ui("sdk-save-server-url").click();
  assert.equal(await ui("sdk-server-saved").innerText(), base);
  assert.equal(await ui("sdk-server-url").inputValue(), base);
  assert.ok((await ui("sdk-env").innerText()).includes(base));
  await p.reload();
  assert.equal(await ui("sdk-server-url").inputValue(), base);
  await ui("sdk-tab-dispatch").click();
  for (const language of languages) {
    await ui("lang-" + language).click();
    assert.ok((await ui("sdk-code").innerText()).includes(base), language);
  }
  const run = await runAndWait(p);
  assert.equal(run.key, "private-endpoint-step");
  assert.doesNotMatch(JSON.stringify(run.request), /10\.63\.19\.22|baseURL|base_url/);
  await p.goto(entry + "#sdk?project=atlas-search&replay=" + run.id);
  await ui("sdk-connection-settings").click();
  await ui("sdk-server-url").fill("http://[fd00::9]:9091/api/v1");
  await ui("sdk-save-server-url").click();
  await ui("sdk-tab-dispatch").click();
  const replay = await runAndWait(p);
  assert.deepEqual([replay.id, replay.attempt], [run.id, run.attempt]);
  assert.equal((await state(p)).runs.filter((r) => r.key === run.key).length, 1);
  await p.goto(entry + "#sdk?project=agent-lab");
  assert.equal(await ui("sdk-active-server").innerText(), "http://[fd00::9]:9091/api/v1");
  await ui("sdk-connection-settings").click();
  assert.match(await ui("sdk-env").innerText(), /agent-lab/);
  await ui("theme").click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("a seven-day lookup explains an expired session without dispatching or claiming whether it ran", async (t) => {
  const key = "sdk-retention/ui",
    project = "agent-lab",
    session = "sdk-retention-test";
  const p = await open(
      t,
      "#sdk?" +
        new URLSearchParams({ key, project, session, workflow: "source-build", lifetime: "job" }),
    ),
    ui = (id) => p.getByTestId(id);
  const run = await runAndWait(p);
  await ui("download-output-0").waitFor();
  await p.waitForFunction((id) => {
    const r = JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")).runs.find(
      (x) => x.id === id,
    );
    return (
      r?.receipt?.release === "released" &&
      r.published &&
      (!r.material || r.material.status === "verified")
    );
  }, run.id);
  await ui("retention-window").waitFor();
  assert.match(await ui("retention-window").innerText(), /7 天/);
  const expiry = Number(await ui("retention-window").getAttribute("data-expires-at"));
  assert.ok(expiry > run.confirmedAt);
  await ui("trace-session-operations").click();
  await ui("timeline-operation-count").waitFor();
  assert.equal(await ui("timeline-operation-count").innerText(), "1 / 1");
  await p.goto(
    entry +
      "#sdk?" +
      new URLSearchParams({ project, tab: "receipts", recoverProject: project, recoverKey: key }),
  );
  await ui("recover-search").click();
  await ui("recover-hit-" + run.id).waitFor();
  assert.match(await ui("recover-hit-" + run.id).innerText(), /产物可下载/);
  await ui("retention-drill").locator("summary").click();
  await ui("advance-retention").click();
  await ui("retention-drill-clock").waitFor();
  await ui("retention-no-match").waitFor();
  assert.match(await ui("retention-no-match").innerText(), /7 天.*无法证明此前是否执行过/);
  const purged = await state(p);
  assert.equal(
    purged.runs.some((r) => r.id === run.id),
    false,
  );
  assert.equal(
    (purged.outputBlobs ?? []).some((blob) => blob.project === project && blob.operation === run.id),
    false,
  );
  assert.equal(await ui("recover-hit-" + run.id).count(), 0);
  const previous = counts(purged);
  await ui("recover-mode").selectOption("session");
  await ui("recover-session").fill(session);
  await ui("recover-search").click();
  await ui("locale").click();
  assert.match(
    await ui("retention-no-match").innerText(),
    /7 days.*cannot establish whether the call ran/,
  );
  assert.deepEqual(counts(await state(p)), previous);
  await p.goto(entry + "#traces/" + run.id + "?project=" + project);
  await ui("retention-no-match").waitFor();
  assert.equal(await ui("download-output-0").count(), 0);
  await p.goto(entry + "#traces?" + new URLSearchParams({ project, session, tab: "timeline" }));
  await ui("session-timeline").waitFor();
  assert.equal(await ui("timeline-operation-" + run.id).count(), 0);
});

test("retention erases saved authorization payloads and cannot reopen an expired handle or create a replacement", async (t) => {
  const initial = initialStore();
  const ungranted = "draft-retention";
  initial.projects.push(projectDefaults(ungranted, initial.clock));
  const p = await open(t, "#sdk?project=atlas-search&session=pointer-unavailable", initial),
    ui = (id) => p.getByTestId(id);
  const first = await runAndWait(p);
  const pointer = "sandbox-sdk-v2:handle:atlas-search",
    draftKey = "sandbox-sdk-v2:authorization:" + ungranted;
  assert.equal(
    await p.evaluate((k) => JSON.parse(sessionStorage.getItem(k)).value.id, pointer),
    first.sandbox,
  );
  await p.goto(entry + "#sdk?project=" + ungranted + "&task=write");
  await ui("session").fill("unsubmitted-draft-session");
  await ui("sdk-note").fill("unsubmitted draft file bytes");
  await ui("sdk-grant-manager").click();
  await p.waitForURL(/from=sdk/);
  const draft = await p.evaluate((k) => JSON.parse(sessionStorage.getItem(k))?.value, draftKey);
  assert.equal(draft.request.note, "unsubmitted draft file bytes");
  assert.equal(typeof draft.savedAt, "number");
  await p.goto(entry+"#sdk?project="+ungranted+"&resumeDraft=1");
  assert.equal(await ui("sdk-note").inputValue(),"unsubmitted draft file bytes");
  await ui("sdk-tab-receipts").click();
  await ui("retention-drill").locator("summary").click();
  await ui("advance-retention").click();
  await p.waitForFunction((k) => sessionStorage.getItem(k) === null, draftKey);
  const savedPointer = await p.evaluate((k) => JSON.parse(sessionStorage.getItem(k))?.value, pointer);
  assert.equal(savedPointer.unavailable, true);
  assert.ok(!JSON.stringify(savedPointer).includes("pointer-unavailable"));
  assert.ok(!JSON.stringify(savedPointer).includes(first.sandbox));
  await ui("sdk-tab-dispatch").click();
  assert.equal(await ui("sdk-note").count(),0);
  await p.reload();
  assert.notEqual(await ui("session").inputValue(), "unsubmitted-draft-session");
  assert.equal(await ui("sdk-note").count(), 0);
  await p.goto(entry + "#sdk?project=atlas-search");
  assert.equal(await ui("sdk-mode").inputValue(), "connect");
  assert.equal(await ui("sdk-instance").inputValue(), "");
  assert.ok(await ui("sdk-previous-unavailable").isVisible());
  assert.ok(await ui("dispatch").isDisabled());
  assert.equal(await ui("sdk-continue-workspace").count(), 0);
  const before = counts(await state(p));
  await ui("sdk-new-workspace").click();
  assert.equal(await ui("sdk-mode").inputValue(), "create");
  assert.deepEqual(counts(await state(p)), before);
});
