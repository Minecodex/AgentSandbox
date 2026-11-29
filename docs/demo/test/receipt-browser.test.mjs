import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { initialStore } from "../src/fixtures.ts";
import { advance, defaultRequest, digestMaterial, submit, workspaceNote } from "../src/model.ts";

const entry = new URL("../index.html", import.meta.url).href;
const trace = "ab".repeat(16);
const upstream = "cd".repeat(8);
const header = (parent) => "00-" + trace + "-" + parent + "-01";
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
  browser = await chromium.launch({ executablePath, headless: true });
});
after(async () => browser?.close());

function operation(store, owner, task, scenario, key, parent = upstream, wall = 0, instance) {
  const project = store.projects.find((p) => p.id === owner);
  const node = store.resources.find(
    (r) => r.managerId === project.defaults.managerId && (!instance || r.id === instance.resourceId),
  );
  const result = submit(
    store,
    {
      ...defaultRequest(owner, node),
      task,
      scenario,
      instance: instance?.id,
      session: "receipt-browser",
      traceparent: header(parent),
    },
    key,
    wall,
  );
  assert.ok(result.run, owner + " / " + scenario + " fixture must be admitted");
  return result;
}

async function open(t, s, run) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  t.after(() => ctx.close());
  const p = await ctx.newPage();
  p.setDefaultTimeout(8500);
  await p.addInitScript((state) => {
    const key = "agent-sandbox-demo-v1:manager-state";
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, state);
  }, JSON.stringify(s));
  await p.goto(entry + "#traces/" + run.id);
  await p.getByTestId("agent-behavior").waitFor();
  return p;
}

async function diagnostics(p) {
  const toggle = p.getByTestId("diagnostics-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await p.getByTestId("trace-context").waitFor();
}

test("lost create, delayed release and offline audit all reconcile to one provider command and one written marker", async (t) => {
  let s = initialStore();
  const parent = operation(s, "atlas-search", "inspect", "normal", "qa-parent");
  s = advance(parent.store, 5000);
  const foreign = operation(s, "agent-lab", "inspect", "normal", "qa-foreign", parent.run.span);
  s = advance(foreign.store, 5000);
  const { store, run } = operation(
    s,
    "atlas-search",
    "append",
    "recovery",
    "qa-recovery",
    parent.run.span,
  );
  const p = await open(t, store, run),
    id = (name) => p.getByTestId(name);

  assert.equal(await id("diagnostics-toggle").getAttribute("aria-expanded"), "false");
  assert.ok(await id("recover-placement").isVisible());
  assert.ok(await id("resume-export").isVisible());
  await diagnostics(p);
  assert.match(await id("trace-external-id").innerText(), /等待后端确认/);
  assert.match(await id("placement-node").innerText(), /等待后端确认/);
  assert.ok(await id("trace-resource").isDisabled());
  assert.match(await id("provider-object-id").innerText(), /^container\//);
  assert.equal(await id("provider-marker-count").innerText(), "0");
  assert.equal(await id("provider-command-count").innerText(), "0");
  assert.equal(await id("lineage-trace").innerText(), trace);
  assert.equal(await id("lineage-parent").innerText(), parent.run.span);
  assert.equal(await id("lineage-span").innerText(), run.span);
  assert.ok(await id("related-operation-" + parent.run.id).isVisible());
  assert.equal(await id("related-operation-" + foreign.run.id).count(), 0);

  const url = p.url(),
    objectId = await id("provider-object-id").innerText();
  await id("recover-placement").click();
  await id("recovered-at").waitFor();
  assert.equal(await id("trace-external-id").innerText(), objectId);
  assert.ok(await id("trace-resource").isEnabled());
  assert.equal(await id("provider-command-count").innerText(), "1");
  assert.match(await id("backend-command-id").innerText(), /^cmd\//);
  await id("provider-object-state").filter({ hasText: "已删除" }).waitFor();
  assert.equal(await id("provider-marker-count").innerText(), "1");
  assert.equal(await id("environment-release").getAttribute("data-release"), "pending");
  assert.match(await id("lease-state").innerText(), /执行槽已释放/);
  assert.match(await id("environment-reservation").innerText(), /仍计入预留/);
  assert.equal(await id("file-diff").count(), 0);

  await p.reload();
  assert.ok(await id("reconcile-release").isVisible());
  await id("reconcile-release").click();
  await diagnostics(p);
  await p.locator('[data-testid="environment-release"][data-release="released"]').waitFor();
  assert.equal(await id("file-diff").count(), 0, "cleanup is independent from evidence delivery");
  await id("resume-export").click();
  await id("file-diff").waitFor();
  const diff = await id("file-diff").innerText();
  assert.equal(diff.split(run.id).length - 1, 1);
  for (const source of ["manager", "executor", "workspace"]) {
    const cells = await id("source-" + source)
      .locator("td")
      .allTextContents();
    assert.equal(cells[1], cells[3], source + " received count reaches its own tail");
    assert.equal(cells[2], cells[3], source + " watermark reaches its own tail");
    assert.ok(Number(cells[3]) > 0);
  }
  assert.match(await id("source-egress").innerText(), /未纳入/);
  const watermark = await id("watermark").innerText();
  await id("replay").click();
  await p.getByRole("status").filter({ hasText: "新增 0 条" }).waitFor();
  await p.reload();
  assert.equal(await id("file-diff").innerText(), diff);
  await diagnostics(p);
  assert.equal(await id("watermark").innerText(), watermark);
  assert.equal(await id("provider-object-id").innerText(), objectId);
  assert.equal(await id("provider-command-count").innerText(), "1");
  assert.equal(await id("provider-marker-count").innerText(), "1");
  assert.equal(p.url(), url);
  assert.equal(await id("receipt-key").innerText(), run.key);
  await id("trace-retry-request").click();
  const [sdk, filters] = new URL(p.url()).hash.split("?");
  assert.equal(sdk, "#sdk");
  assert.equal(new URLSearchParams(filters).get("project"), run.request.project);
  assert.equal(new URLSearchParams(filters).get("replay"), run.id);
});

test("cancellation keeps its slot until acknowledged; SSH finds a bound original receipt on the fifth check", async (t) => {
  const { store, run } = operation(
    initialStore(),
    "atlas-search",
    "inspect",
    "longRunning",
    "qa-cancel",
    upstream,
    Date.now(),
  );
  const p = await open(t, store, run),
    id = (name) => p.getByTestId(name);
  assert.ok(await id("request-cancel").isVisible());
  await diagnostics(p);
  const command = await id("backend-command-id").innerText();
  await id("request-cancel").click();
  await id("confirm-cancel").waitFor();
  assert.match(await id("lease-state").innerText(), /仍占用/);
  assert.match(await id("provider-inspection").innerText(), /已确认取消/);
  await p.reload();
  await id("confirm-cancel").click();
  await id("cancel-confirmed").waitFor();
  await diagnostics(p);
  assert.match(await id("lease-state").innerText(), /已释放/);
  assert.equal(await id("backend-command-id").innerText(), command);
  assert.equal(await id("provider-command-count").innerText(), "1");

  await p.goto(
    entry +
      "#sdk?project=atlas-search&manager=mgr-core-ssh&runtime=ssh&mode=attach&scenario=disconnect&task=inspect&session=ssh-original-fifth",
  );
  await id("dispatch").click();
  await id("ssh-checks").waitFor();
  await diagnostics(p);
  assert.match(await id("backend-command-id").innerText(), /无持久命令 ID/);
  assert.equal(await id("request-cancel").count(), 0);
  await id("ssh-receipt-round").selectOption("5");
  await id("ssh-deliver-original").click();
  for (let i = 0; i < 12 && !(await id("trace-exit-source").isVisible()); i++)
    await id("ssh-next-check").click();
  await p.locator('[data-testid="environment-release"][data-release="detached"]').waitFor();
  assert.match(await id("trace-exit-source").innerText(), /原通道确认退出/);
  assert.equal(await id("ssh-remote-exit").innerText(), "0");
  assert.equal(await id("ssh-check-history").locator("tbody tr").count(), 5);
  assert.match(await id("source-executor").innerText(), /SSH 通道/);
  await p.locator(".behavior-journal > summary").click();
  assert.match(await id("event-exit").innerText(), /原 SSH 通道确认退出/);
  assert.equal(
    await id("provider-command-count").innerText(),
    "0",
    "a plain SSH receipt makes no durable command claim",
  );
});

test("persistent workspace keeps its instance; egress proof covers the host decision and historical calls retain unknown fields", async (t) => {
  let s = initialStore();
  const box = s.instances.find((b) => b.project === "atlas-search" && b.backend === "docker");
  const reused = operation(s, "atlas-search", "probe", "normal", "qa-reuse", upstream, 0, box);
  s = advance(reused.store, 6000);
  const r = s.runs.find((v) => v.id === reused.run.id);
  const history = s.runs.find((v) => v.id !== r.id && v.phase === "succeeded" && v.material);
  assert.ok(history);
  s = {
    ...s,
    runs: s.runs.map((v) =>
      v.id !== history.id
        ? v
        : {
            ...v,
            receipt: undefined,
            sourceTails: undefined,
            material: { ...v.material, status: "unavailable" },
            parentSpan: undefined,
            traceFlags: undefined,
          },
    ),
  };
  const p = await open(t, s, r),
    id = (name) => p.getByTestId(name);
  assert.ok(await id("continue-workspace").isEnabled());
  await diagnostics(p);
  assert.equal(await id("environment-release").getAttribute("data-release"), "retained");
  assert.match(await id("environment-reservation").innerText(), /原实例租约/);
  await id("evidence-filter-network").click();
  const packet = r.received.find((e) => e.kind === "network");
  assert.equal(await id("evidence-host").innerText(), packet.value);
  assert.equal(
    await id("evidence-decision").innerText(),
    packet.decision === "allow" ? "允许连接" : "拒绝连接",
  );
  assert.equal(await id("http-content-coverage").innerText(), "未采集");
  await p.goto(entry + "#traces/" + history.id);
  await diagnostics(p);
  assert.equal(await id("provider-object-state").innerText(), "未采集");
  assert.match(await id("environment-release").innerText(), /未采集/);
  assert.equal(await id("lineage-parent").innerText(), "未采集");
  assert.equal((await id("source-manager").locator("td").allTextContents())[2], "—");
  await p.goto(entry + "#traces?tab=attention&quality=partial");
  await id("trace-operation-" + history.id).waitFor();
});

test("a confirmed Windows VM ID remains separate from guest readiness and command dispatch", async (t) => {
  const store = initialStore();
  const result = submit(
    store,
    {
      ...defaultRequest("atlas-search"),
      managerId: "mgr-core-windows",
      backend: "windows",
      image: "dockurr/windows:latest",
      size: { cpu: 2, memory: 4, disk: 64 },
      task: "inspect",
      session: "receipt-guest-start",
      scenario: "guestBoot",
    },
    "receipt-guest",
    0,
  );
  assert.ok(result.run);
  const p = await open(t, result.store, result.run),
    id = (name) => p.getByTestId(name);
  assert.ok(await id("confirm-guest-ready").isVisible());
  await diagnostics(p);
  assert.match(await id("trace-external-id").innerText(), /^vm\//);
  assert.equal(await id("trace-external-id").innerText(), await id("provider-object-id").innerText());
  assert.equal(await id("native-created-at").innerText(), await id("provider-created-at").innerText());
  assert.equal(await id("placement-node").innerText(), result.run.resource.name);
  assert.ok(await id("trace-resource").isEnabled());
  assert.equal(await id("recover-placement").count(), 0);
  assert.match(await id("provider-object-state").innerText(), /来宾启动中/);
  assert.match(await id("provider-ready-at").innerText(), /等待来宾执行器握手/);
  assert.equal(await id("provider-command-count").innerText(), "0");
  assert.match(await id("timing-guest").innerText(), /等待握手/);
  await p.reload();
  await diagnostics(p);
  assert.equal(await id("provider-command-count").innerText(), "0");
  await id("confirm-guest-ready").click();
  assert.match(await id("backend-command-id").innerText(), /^cmd\//);
  assert.equal(await id("provider-command-count").innerText(), "1");
  assert.match(await id("provider-ready-at").innerText(), /^\d\d:\d\d:\d\d$/);
  assert.equal(await id("provider-guest-ready").innerText(), await id("provider-ready-at").innerText());
  assert.ok(!/等待握手/.test(await id("timing-guest").innerText()));
  assert.equal(await id("trace-external-id").innerText(), result.run.resource.externalId);
});

test("verified file proof is on the first screen; continuing checks the exact named workspace with a fresh operation", async (t) => {
  const seed = initialStore();
  const box = seed.instances.find((i) => i.project === "atlas-search" && i.backend === "docker");
  assert.ok(box);
  const request = {
    ...defaultRequest(
      box.project,
      seed.resources.find((n) => n.id === box.resourceId),
    ),
    task: "write",
    instance: box.id,
    session: "ui-workspace-proof",
    sessionLabels: [{ key: "title", value: "文件校验评审" }],
  };
  const before = "original\nunchanged line\npending",
    note = "确认 UTF-8 字节数\nunchanged line\nready";
  async function write(s, text, key, wall) {
    const old = workspaceNote(s, box);
    return submit(
      s,
      {
        ...request,
        note: text,
        preparedWrite: { before: old, digest: await digestMaterial(JSON.stringify([old, text])) },
      },
      key,
      wall,
    );
  }
  const original = await write(seed, before, "original-version", 0);
  assert.ok(original.run);
  const edit = await write(advance(original.store, 5000), note, "file-edit", 6000);
  assert.ok(edit.run);
  const s = advance(edit.store, 11500);
  const p = await open(t, s, edit.run),
    id = (name) => p.getByTestId(name);
  assert.equal(await id("trace-instance").innerText(), box.name);
  assert.equal(await id("trace-session-operations").innerText(), "文件校验评审");
  assert.equal(await id("behavior-command").innerText(), "files.write notes.md");
  assert.equal(await id("behavior-exit").innerText(), "OK");
  assert.notEqual(await id("behavior-duration").innerText(), "—");
  assert.match(await id("behavior-result").innerText(), /成功/);
  await id("file-diff").waitFor();
  assert.match(await id("event-file").innerText(), /notes\.md/);
  assert.match(await id("file-diff").innerText(), /确认 UTF-8 字节数/);
  assert.match(await id("file-diff").locator(".context").innerText(), /unchanged line/);
  assert.equal(
    await id("file-diff").locator(".add,.del").filter({ hasText: "unchanged line" }).count(),
    0,
  );
  const proof = await id("file-diff").boundingBox(),
    viewport = p.viewportSize();
  assert.ok(
    proof && proof.y >= 0 && proof.y + Math.min(proof.height, 45) < viewport.height,
    "primary verified diff should be visible without scrolling: " + JSON.stringify(proof),
  );
  assert.equal(await id("diagnostics-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(await id("diagnostics-content").isVisible(), false);
  assert.equal(await id("trace-external-id").count(), 0);
  await id("locale").click();
  await id("theme").click();
  await p.setViewportSize({ width: 390, height: 844 });
  assert.match(await id("behavior-result").innerText(), /Succeeded/);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await p.setViewportSize(viewport);
  await id("continue-workspace").click();
  await p.waitForURL(/#sdk\?/);
  const query = new URLSearchParams(new URL(p.url()).hash.split("?")[1]);
  assert.equal(query.get("project"), box.project);
  assert.equal(query.get("instance"), box.id);
  assert.equal(query.get("session"), edit.run.request.session);
  assert.equal(query.get("replay"), null);
  assert.equal(await id("sdk-instance").inputValue(), box.id);
  assert.equal(await id("session").inputValue(), edit.run.request.session);
  await id("sdk-task").selectOption("verify");
  await id("dispatch").click();
  await p.waitForURL(/#traces\//);
  const nextId = new URL(p.url()).hash.split("?")[0].split("/")[1];
  await id("action-output").filter({ hasText: "PASS notes.md" }).waitFor();
  assert.match(
    await id("action-output").innerText(),
    new RegExp(new TextEncoder().encode(note).length + " UTF-8 bytes"),
  );
  const next = await p.evaluate(
    (id) =>
      JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")).runs.find(
        (r) => r.id === id,
      ),
    nextId,
  );
  assert.equal(next.sandbox, box.id);
  assert.equal(next.request.session, edit.run.request.session);
  assert.notEqual(next.key, edit.run.key);
  assert.notEqual(next.id, edit.run.id);
});

test("successful execution with an uncaptured optional source stays distinct from a repairable delivery gap", async (t) => {
  const partial = operation(initialStore(), "agent-lab", "fixture", "captureUnavailable", "qa-optional");
  const s = advance(partial.store, 5000);
  const refillable = operation(s, "agent-lab", "fixture", "gap", "qa-delivery");
  const archived = advance(refillable.store, 5000);
  const p = await open(t, archived, partial.run),
    id = (name) => p.getByTestId(name);
  assert.equal(await id("behavior-exit").innerText(), "0");
  assert.match(await id("behavior-result").innerText(), /成功/);
  assert.match(await id("behavior-coverage").innerText(), /部分证据不可用/);
  for (const source of ["workspace", "egress"])
    assert.match(await id("missing-" + source).innerText(), /可选来源.*未取得/);
  assert.ok(await id("audit-coverage-gaps").isVisible());
  for (const tab of ["file", "network"]) {
    const filter = id("evidence-filter-" + tab);
    assert.match(await filter.innerText(), /缺少证据/);
    assert.equal(await filter.locator("small").count(), 0);
  }
  assert.equal(await id("repairable-gap").count(), 0);
  await id("evidence-filter-file").click();
  assert.match(await id("action-evidence").innerText(), /未取得该来源材料/);
  assert.equal(await id("file-diff").count(), 0);
  await diagnostics(p);
  assert.match(await id("source-workspace").innerText(), /未取得该来源材料/);
  await p.goto(entry + "#traces/" + refillable.run.id);
  await id("repairable-gap").waitFor();
  assert.equal(await id("diagnostics-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(await id("audit-coverage-gaps").count(), 0);
  await id("replay").click();
  await id("file-diff").waitFor();
  assert.equal(await id("repairable-gap").count(), 0);
  assert.match(await id("behavior-coverage").innerText(), /已齐全/);
});
