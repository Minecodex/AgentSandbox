import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { initialStore } from "../src/fixtures.ts";
import { advance, defaultRequest, digestMaterial, submit, workspaceNote } from "../src/model.ts";
import { checkPlatformRequest, submitPlatformRequest } from "../src/admission.ts";
import { tick } from "../src/control.ts";

const entry = new URL("../index.html", import.meta.url).href,
  session = "two-working-copies",
  project = "atlas-search";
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
after(() => browser?.close());
async function pageWith(t, s, hash) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  t.after(() => context.close());
  const p = await context.newPage();
  p.setDefaultTimeout(7500);
  await p.addInitScript((state) => {
    const key = "agent-sandbox-demo-v1:manager-state";
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(state));
  }, s);
  await p.goto(entry + hash);
  return p;
}
function request(s, box, params = {}) {
  const r = s.resources.find((n) => n.id === box.resourceId);
  const credential = s.projects.find((p) => p.id === box.project).keys.find((k) => k.active).id;
  return {
    ...defaultRequest(box.project, r),
    credential,
    instance: box.id,
    size: box.size,
    session,
    sessionLabels: [{ key: "title", value: "Two working copies" }],
    ...params,
  };
}
async function twoWorkspaces() {
  let s = initialStore();
  const boxes = ["docker", "firecracker"].map((kind) =>
    s.instances.find((i) => i.project === project && i.backend === kind && i.phase === "running"),
  );
  const ids = [],
    texts = ["docker branch edit", "VM branch edit"];
  for (const [n, box] of boxes.entries()) {
    assert.ok(box);
    const note = texts[n],
      before = workspaceNote(s, box);
    const a = submit(
      s,
      request(s, box, {
        task: "write",
        note,
        preparedWrite: { before, digest: await digestMaterial(JSON.stringify([before, note])) },
      }),
      "timeline-write-" + n,
      100,
    );
    assert.ok(a.run, JSON.stringify(a.error));
    ids.push(a.run.id);
    s = a.store;
  }
  s = advance(s, 5000);
  const before = workspaceNote(s, boxes[0]),
    note = before + " again";
  const repeated = submit(
    s,
    request(s, boxes[0], {
      task: "write",
      note,
      preparedWrite: { before, digest: await digestMaterial(JSON.stringify([before, note])) },
    }),
    "edit-same-file-again",
    6000,
  );
  assert.ok(repeated.run);
  s = advance(repeated.store, 11000);
  const failed = submit(
    s,
    request(s, boxes[0], { task: "inspect", scenario: "failure" }),
    "timeline-failure",
    12000,
  );
  assert.ok(failed.run);
  s = advance(failed.store, 18000);
  const rejected = submitPlatformRequest(
    s,
    request(s, boxes[0], {
      task: "probe",
      requiredEvidence: ["egress_destination"],
      scenario: "captureUnavailable",
    }),
    "timeline-refusal",
    undefined,
    19000,
  );
  assert.ok(rejected.rejection);
  return { s: rejected.store, boxes, ids, texts, rejected: rejected.rejection };
}
test("a session merges real occurrence times across two workspaces and retains independent file proofs, failures, admission and return state", async (t) => {
  const { s, boxes, ids, texts, rejected } = await twoWorkspaces();
  const filters = { tab: "sessions", title: "Two working copies", size: "5", page: "3" };
  const origin = "#traces?" + new URLSearchParams(filters),
    p = await pageWith(t, s, origin),
    ui = (id) => p.getByTestId(id);
  await ui("trace-session-" + project + ":" + session).click();
  await ui("session-timeline").waitFor();
  assert.equal(await ui("timeline-operation-count").innerText(), "5 / 4");
  assert.equal(await ui("timeline-failed").innerText(), "1");
  assert.equal(await ui("timeline-rejected").innerText(), "1");
  assert.equal(await ui("timeline-peak").getAttribute("data-peak"), "2");
  const metrics = await p
    .locator(".timeline-metrics > div")
    .evaluateAll((els) =>
      els.map((e) => ({ y: e.getBoundingClientRect().y, x: e.getBoundingClientRect().x })),
    );
  assert.equal(new Set(metrics.map((m) => m.y)).size, 1, "desktop KPIs occupy one row");
  assert.equal(new Set(metrics.map((m) => m.x)).size, 4);
  assert.ok((await p.locator(".timeline-metrics").boundingBox()).height < 120);
  assert.equal(await ui("timeline-file-count").getAttribute("data-count"), "2");
  const fileChoice = ui("session-files").locator(
    'button[data-workspace="' + boxes[1].id + '"][data-path="notes.md"]',
  );
  assert.ok(await fileChoice.isVisible());
  assert.ok((await fileChoice.boundingBox()).y < 900, "changed paths appear on the first screen");
  const times = await ui("timeline-events")
    .locator(":scope > li")
    .evaluateAll((nodes) => nodes.map((e) => Number(e.dataset.at)));
  assert.deepEqual(
    times,
    times.toSorted((a, b) => a - b),
  );
  const mus = s.runs.filter((r) => r.request.project === project && r.request.session === session);
  const first = Math.min(...mus.map((r) => r.created), rejected.at),
    last = Math.max(...times, ...mus.map((r) => r.confirmedAt));
  assert.equal(Number(await ui("timeline-duration").getAttribute("data-ms")), last - first);
  await fileChoice.click();
  assert.equal(await ui("timeline-events").locator("li").count(), 1);
  assert.ok((await ui("timeline-events").innerText()).includes(texts[1]));
  await p.getByRole("button", { name: "显示全部文件" }).click();
  const timelineUrl = p.url();
  for (const [n, box] of boxes.entries()) {
    const rows = ui("timeline-events").locator('li[data-workspace="' + box.id + '"][data-kind="file"]');
    assert.equal(await rows.count(), n === 0 ? 2 : 1);
    const row = rows.and(p.locator('[data-operation="' + ids[n] + '"]'));
    assert.ok((await row.innerText()).includes(box.name));
    assert.ok((await row.getByTestId("event-file").innerText()).includes("notes.md"));
    assert.ok((await row.getByTestId("file-diff").innerText()).includes(texts[n]));
    assert.ok(!(await row.innerText()).includes(texts[1 - n]));
  }
  await ui("timeline-operation-" + ids[0]).click();
  await ui("agent-behavior").waitFor();
  await ui("trace-back").click();
  assert.equal(p.url(), timelineUrl);
  await ui("timeline-operations").click();
  assert.equal(await p.locator("tbody tr").count(), 4);
  assert.equal(await ui("trace-operation-" + rejected.id).count(), 0);
  await ui("table-session-timeline").click();
  assert.equal(p.url(), timelineUrl);
  await ui("timeline-back").click();
  assert.equal(new URL(p.url()).hash, origin);
});

test("a promoted waiter counts once, preserving both the queue start and the actual dispatch time", async (t) => {
  const s = initialStore(),
    box = s.instances.find((i) => i.project === project && i.backend === "docker");
  const wall = Date.now(),
    q = request(s, box, { task: "inspect" }),
    one = submitPlatformRequest(s, q, "first", undefined, wall);
  assert.ok(one.run);
  const two = submitPlatformRequest(one.store, q, "second", undefined, wall + 1);
  assert.ok(two.queued);
  const after = tick(two.store, wall + 6000, true),
    waiting = after.queue.find((w) => w.id === two.queued.id);
  assert.equal(waiting.state, "dispatched");
  assert.ok(waiting.finishedAt > waiting.created);
  const archive = tick(after, wall + 12000, true);
  const p = await pageWith(
      t,
      archive,
      "#traces?tab=timeline&project=" + project + "&session=" + session,
    ),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("timeline-operation-count").innerText(), "2 / 2");
  const group = ui("timeline-events").locator('li[data-operation="' + waiting.id + '"]');
  assert.equal(
    Number(await group.and(p.locator('[data-kind="queued"]')).getAttribute("data-at")),
    waiting.created,
  );
  assert.equal(
    Number(await group.and(p.locator('[data-kind="accepted"]')).getAttribute("data-at")),
    waiting.finishedAt,
  );
  await ui("timeline-operation-" + waiting.id).click();
  assert.ok(await ui("trace-wait-duration").isVisible());
  await ui("trace-back").click();
  await ui("timeline-operations").click();
  assert.equal(await ui("trace-operation-" + waiting.id).count(), 1);
});

test("a rejected-only session is discoverable, while a non-executed request never acquires a result or command", async (t) => {
  const s = initialStore(),
    box = s.instances.find((i) => i.project === project && i.backend === "docker");
  const q = request(s, box, {
    session: "refusal-only",
    sessionLabels: [{ key: "title", value: "Admission review" }],
    task: "fixture",
    scenario: "captureUnavailable",
    requiredEvidence: ["workspace_diff"],
  });
  const denied = submitPlatformRequest(s, q, "refused", undefined, 0);
  assert.ok(denied.rejection);
  const p = await pageWith(
      t,
      denied.store,
      "#traces?tab=sessions&project=atlas-search&title=Admission+review",
    ),
    ui = (id) => p.getByTestId(id);
  await ui("trace-session-atlas-search:refusal-only").click();
  assert.equal(await ui("timeline-operation-count").innerText(), "1 / 0");
  assert.equal(await ui("timeline-failed").innerText(), "0");
  assert.equal(await ui("timeline-duration").getAttribute("data-ms"), "0");
  await ui("timeline-events").locator('li[data-kind="rejected"] button').click();
  await ui("admission-receipt").waitFor();
  assert.match(await ui("admission-state").innerText(), /拒绝/);
  assert.equal(await ui("agent-behavior").count(), 0);
  assert.ok(await ui("admission-reason").isVisible());
  await ui("trace-back").click();
  await ui("session-timeline").waitFor();
  await p.setViewportSize({ width: 320, height: 800 });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(
    await p
      .locator(".timeline-metrics > div")
      .evaluateAll((els) => new Set(els.map((e) => e.getBoundingClientRect().y)).size),
    2,
  );
  await p.goto(entry + "#traces/" + denied.rejection.id + "?project=agent-lab");
  assert.equal(await ui("admission-receipt").count(), 0);
  await p.goto(entry + "#traces?tab=attention&project=atlas-search&session=refusal-only");
  assert.ok(await ui("trace-operation-" + denied.rejection.id).isVisible());
});

test("an authenticated server check with an invalid session has its own receipt and no empty-session drill", async (t) => {
  const s = initialStore(),
    b = s.instances.find((i) => i.project === project && i.backend === "docker");
  const q = request(s, b, { session: " ", task: "inspect" }),
    check = checkPlatformRequest(s, q, "check-no-session");
  assert.equal(check.rejection?.session, "");
  assert.equal(check.rejection.intent, "check");
  const p = await pageWith(t, check.store, "#traces/" + check.rejection.id + "?project=" + project),
    ui = (id) => p.getByTestId(id);
  assert.match(await ui("admission-state").innerText(), /服务端准入核对/);
  assert.match(await ui("admission-outcome").innerText(), /未派发/);
  assert.equal(await ui("trace-session-operations").count(), 0);
  await p.goto(entry + "#traces?tab=attention&project=" + project);
  await ui("trace-operation-" + check.rejection.id).waitFor();
  assert.match(
    await p
      .locator("tbody tr")
      .filter({ has: ui("trace-operation-" + check.rejection.id) })
      .innerText(),
    /未提供有效会话/,
  );
  await ui("observe-tab-sessions").click();
  assert.equal(await ui("trace-session-" + project + ":").count(), 0);
});

test("a waiting receipt links the exact blocker, cancels without launching, and remains visible in its session after reload", async (t) => {
  const s = initialStore(),
    box = s.instances.find((i) => i.project === project && i.backend === "docker");
  const one = request(s, box, { task: "inspect", scenario: "longRunning" }),
    wall = Date.now();
  const blocker = submitPlatformRequest(s, one, "blocking", undefined, wall);
  assert.ok(blocker.run);
  const queued = submitPlatformRequest(
    blocker.store,
    { ...one, scenario: "normal", waitTimeoutMs: 120000 },
    "waiting",
    undefined,
    wall + 10,
  );
  assert.ok(queued.queued, JSON.stringify(queued.error));
  const id = queued.queued.id,
    p = await pageWith(t, queued.store, "#traces/" + id + "?project=" + project),
    ui = (k) => p.getByTestId(k);
  assert.match(await ui("admission-state").innerText(), /排队中/);
  await ui("admission-blocker").click();
  assert.ok(p.url().includes(blocker.run.id));
  await ui("trace-back").click();
  assert.match(await ui("admission-state").innerText(), /排队中/);
  await ui("cancel-waiting").click();
  await ui("admission-state").filter({ hasText: "已取消" }).waitFor();
  assert.equal(await p.evaluate((id)=>JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")).queue.find(v=>v.id===id).state,id),"cancelled");
  await p.reload();
  await ui("admission-state").filter({ hasText: "已取消" }).waitFor();
  assert.match(await ui("admission-state").innerText(), /已取消/);
  await ui("trace-session-operations").click();
  await ui("timeline-filter-request").click();
  const history = ui("timeline-events").locator('li[data-operation="' + id + '"]');
  assert.equal(await history.count(), 2);
  assert.match(await history.last().innerText(), /已取消/);
  assert.equal(await ui("timeline-operation-count").innerText(), "2 / 1");
  assert.equal(await ui("timeline-failed").innerText(), "0");
  await ui("timeline-operations").click();
  assert.equal(await p.locator("tbody tr").count(), 1);
});
