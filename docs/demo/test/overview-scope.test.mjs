import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { createInstance, instancesFor } from "../src/control.ts";
import { initialStore } from "../src/fixtures.ts";
import {
  disableManager,
  isAttached,
  managerKinds,
  managerNames,
  resourceGate,
  sourceIdentity,
  verified,
} from "../src/infrastructure.ts";
import {
  advance,
  allocated,
  defaultRequest,
  metrics,
  recordDigest,
  status,
  submit,
  traceStatus,
} from "../src/model.ts";

const entry = new URL("../index.html", import.meta.url).href;
const storageKey = "agent-sandbox-demo-v1:manager-state";
const legacyOverview = "#overview?cluster=lab&scope=cluster";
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

function seed() {
  let store = initialStore();
  const labManager = store.managers.find((m) => m.clusterId === "lab" && m.kind === "docker");
  const labNode = store.resources.find((n) => n.managerId === labManager.id);
  const labProject = store.projects.find((p) => p.defaults.managerId === labManager.id);
  const template = store.templates.find(
    (tpl) => tpl.project === labProject.id && tpl.backend === "docker",
  );
  const reservation = createInstance(store, {
    project: labProject.id,
    target: labNode.id,
    templateId: template.id,
    ttl: 45,
    name: "overview-lab-workspace",
  });
  assert.ok(reservation.id, "the Lab group holds an active sandbox reservation");
  const result = submit(
    reservation.store,
    {
      ...defaultRequest(labProject.id, labNode),
      session: "overview-lab-task",
      scenario: "gap",
    },
    "overview-gap",
    0,
  );
  assert.ok(result.run);
  store = advance(result.store, 5000);
  const labSsh = store.managers.find((m) => m.clusterId === "lab" && m.kind === "ssh");
  store = disableManager(store, labSsh.id).store;
  // Match the browser's final checksum state before comparing the incomplete-trace KPI.
  for (const r of store.runs) {
    if (r.material?.status !== "staged") continue;
    const digest = createHash("sha256").update(r.material.bytes).digest("hex");
    store = recordDigest(store, r.id, r.attempt, digest);
  }
  return store;
}

async function open(t, store, hash = legacyOverview) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  await page.addInitScript(
    ({ state, key }) => {
      localStorage.setItem("agent-sandbox-demo-v1:cluster", "lab");
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, state);
    },
    { state: JSON.stringify(store), key: storageKey },
  );
  await page.goto(entry + hash);
  await page.locator(".sb-title").waitFor();
  return page;
}

function nodesFor(s) {
  return s.resources.filter((n) =>
    s.managers.some((m) => m.id === n.managerId && n.sourceKey === sourceIdentity(m)),
  );
}
function ready(s, n) {
  return status(n, s.clock) === "ready" && !resourceGate(s, n);
}
async function assertPlatformTotals(page, s) {
  await page.locator(".sb-stats .sb-stat strong").first().waitFor();
  const nodes = nodesFor(s);
  const expected = [
    s.managers.length,
    nodes.filter((n) => ready(s, n)).length,
    instancesFor(s).filter((box) => box.phase !== "terminated").length,
    s.runs.filter((r) => traceStatus(r) !== "complete").length,
  ];
  assert.deepEqual(
    (await page.locator(".sb-stats .sb-stat strong").allTextContents()).map(Number),
    expected,
  );
  assert.equal(await page.getByTestId("cluster").count(), 0, "the header has no cluster selector");
  assert.equal(
    await page.getByRole("combobox", { name: /集群|总览范围|cluster|overview scope/i }).count(),
    0,
  );
}

function attentionIds(s, projectId = "") {
  const grants = s.projects.find((p) => p.id === projectId)?.managerIds ?? [];
  return [
    ...nodesFor(s)
      .filter((n) => !ready(s, n) && (!projectId || grants.includes(n.managerId)))
      .map((n) => n.id),
    ...s.runs
      .filter(
        (r) =>
          (!projectId || r.request.project === projectId) &&
          (r.phase === "unknown" || traceStatus(r) === "gap"),
      )
      .map((r) => r.id),
    ...(s.queue ?? [])
      .filter(
        (q) =>
          ["timedOut", "blocked"].includes(q.state) && (!projectId || q.request.project === projectId),
      )
      .map((q) => q.id),
    ...(s.rejections ?? []).filter((r) => !projectId || r.project === projectId).map((r) => r.id),
  ];
}

function panelFor(page, picker) {
  return page.locator(".sb-panel").filter({ has: page.getByTestId(picker) });
}
async function assertActivity(page, s, attentionProject = "", recentProject = "") {
  const attention = panelFor(page, "attention-project"),
    ids = attentionIds(s, attentionProject);
  assert.equal(Number(await attention.locator("h2 em").innerText()), ids.length);
  const shown = (await attention.locator(".cp-activity small").allTextContents()).map((text) =>
    text.split(" · ").at(-1),
  );
  assert.deepEqual(shown, ids.slice(0, 6));

  const recent = s.runs.filter((r) => !recentProject || r.request.project === recentProject).slice(0, 6);
  const rows = (
    await panelFor(page, "recent-project").locator(".cp-activity small").allTextContents()
  ).map((text) => text.split(" · ").slice(0, 3));
  assert.deepEqual(
    rows,
    recent.map((r) => [
      s.projects.find((p) => p.id === r.request.project)?.name ?? r.request.project,
      r.request.session,
      r.resource.name,
    ]),
  );
}

test("obsolete Lab preference and overview links still show the whole fleet, capacity and both activity lists", async (t) => {
  const store = seed(),
    page = await open(t, store);
  await assertPlatformTotals(page, store);
  const provisioned = nodesFor(store).filter((n) => !isAttached(n.backend));
  for (const [i, metric] of metrics.entries()) {
    const unit = metric === "cpu" ? "vCPU" : "GiB";
    const total = provisioned.reduce((n, item) => n + item.capacity[metric], 0);
    const reserved = provisioned.reduce((n, item) => n + allocated(store, item.id)[metric], 0);
    const available = provisioned
      .filter((n) => ready(store, n))
      .reduce(
        (n, item) => n + Math.max(0, item.capacity[metric] - allocated(store, item.id)[metric]),
        0,
      );
    const meter = page.locator(".cp-cap-meters > div").nth(i);
    assert.equal(
      (await meter.locator("code").innerText()).trim(),
      reserved + " / " + total + " " + unit,
    );
    assert.equal((await meter.locator("small").innerText()).split(" · ").at(-1), available + " " + unit);
  }
  for (const kind of managerKinds) {
    const managers = store.managers.filter((m) => m.kind === kind);
    const item = page
      .locator(".sb-distribution")
      .filter({ has: page.getByText(managerNames[kind], { exact: true }) });
    assert.equal(
      (await item.locator("strong").innerText()).replace(/\s/g, ""),
      managers.filter((m) => verified(m)).length + "/" + managers.length,
    );
  }
  await assertActivity(page, store);
  await page.getByTestId("attention-project").selectOption("agent-lab");
  await assertActivity(page, store, "agent-lab");
  assert.equal(await page.getByTestId("recent-project").inputValue(), "");
  await page.getByTestId("recent-project").selectOption("atlas-search");
  await assertActivity(page, store, "agent-lab", "atlas-search");
  await assertPlatformTotals(page, store);

  await page.getByTestId("nav-traces").click();
  assert.equal(
    await page.getByTestId("traces-project").inputValue(),
    "",
    "overview project filters stay local",
  );
  await page.getByTestId("nav-overview").click();
  assert.equal(await page.getByTestId("attention-project").inputValue(), "agent-lab");
  assert.equal(await page.getByTestId("recent-project").inputValue(), "atlas-search");
  await assertPlatformTotals(page, store);
});

test("overview chart selects a node and one sample refresh reaches measured nodes in Core and Lab", async (t) => {
  const store = seed(),
    page = await open(t, store);
  const chart = page.locator(".sb-trend-source select"),
    stamp = page.locator(".sb-trend-source > span").last();
  const nodes = nodesFor(store);
  const options = await chart.locator("option").evaluateAll((items) => items.map((v) => v.value).sort());
  assert.deepEqual(options, nodes.map((n) => n.id).sort());
  const examples = ["core", "lab"].map((group) =>
    nodes.find(
      (n) =>
        n.samples.length &&
        ready(store, n) &&
        store.managers.some((m) => m.id === n.managerId && m.clusterId === group),
    ),
  );
  const before = new Map();
  for (const node of examples) {
    await chart.selectOption(node.id);
    assert.deepEqual(
      await page.locator(".sb-trend .sb-legend b").allTextContents(),
      metrics.map((metric) => node.samples.at(-1)[metric] + "%"),
    );
    before.set(node.id, await stamp.innerText());
  }
  await page.getByTestId("sample-all").click();
  for (const node of examples) {
    await chart.selectOption(node.id);
    assert.notEqual(await stamp.innerText(), before.get(node.id), "new sample for " + node.name);
  }
});

test("manager health drills down globally, accepts legacy manager group links, and does not narrow overview", async (t) => {
  const store = seed(),
    page = await open(t, store);
  const kind = "docker",
    managers = store.managers.filter((m) => m.kind === kind);
  const item = page
    .locator(".sb-distribution")
    .filter({ has: page.getByText(managerNames[kind], { exact: true }) });
  await item.click();
  const group = page.getByTestId("manager-group-filter");
  assert.equal(await group.inputValue(), "");
  assert.equal(await group.count(), 1);
  assert.equal(await page.getByTestId("cluster").count(), 0);
  assert.equal(await page.getByTestId("manager-list-scope").count(), 0);
  const groupValues = await group
    .locator("option")
    .evaluateAll((options) => options.map((o) => o.value).sort());
  assert.deepEqual(groupValues, ["", ...store.clusters.map((c) => c.id)].sort());
  assert.equal(await page.getByTestId("manager-kind-filter").inputValue(), kind);
  for (const m of managers) assert.ok(await page.getByTestId("manager-" + m.id).isVisible());
  await group.selectOption("lab");
  const params = () => new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
  assert.equal(params().get("group"), "lab");
  const lab = managers.find((m) => m.clusterId === "lab");
  await page.getByTestId("manager-" + lab.id).click();
  await page.getByTestId("manager-tab-nodes").click();
  await page.getByTestId("nav-overview").click();
  await assertPlatformTotals(page, store);

  const single = managerKinds
    .map((k) => store.managers.filter((m) => m.kind === k))
    .find((m) => m.length === 1)[0];
  await page
    .locator(".sb-distribution")
    .filter({ has: page.getByText(managerNames[single.kind], { exact: true }) })
    .click();
  assert.ok(new URL(page.url()).hash.startsWith("#managers/" + single.id));
  assert.equal(await page.getByTestId("manager-tab-nodes").getAttribute("aria-selected"), "true");

  await page.goto(entry + "#managers?cluster=lab");
  assert.equal(await group.inputValue(), "lab");
  assert.equal(
    await page.locator(".manager-table tbody tr").count(),
    store.managers.filter((m) => m.clusterId === "lab").length,
  );
  await page.goto(entry + "#managers?cluster=lab&scope=all");
  assert.equal(await group.inputValue(), "");
  assert.equal(await page.locator(".manager-table tbody tr").count(), store.managers.length);
});
