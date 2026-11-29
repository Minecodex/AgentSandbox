import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { initialStore } from "../src/fixtures.ts";
import { advance, defaultRequest, submit } from "../src/model.ts";

const entry = new URL("../index.html", import.meta.url).href;
const sharedSession = "obs-shared-session";
const sharedTitle = "同名评测会话";
const owners = [
  { id: "atlas-search", name: "Atlas Search", manager: "mgr-core-docker", team: "reporting" },
  { id: "agent-lab", name: "Agent Lab", manager: "mgr-lab-docker", team: "research" },
];

function seed() {
  let store = initialStore();
  const operations = new Map();
  for (const owner of owners) {
    const node = store.resources.find((r) => r.managerId === owner.manager);
    assert.ok(node);
    const result = submit(
      store,
      {
        ...defaultRequest(owner.id, node),
        session: sharedSession,
        sessionLabels: [
          { key: "title", value: sharedTitle },
          { key: "owner-team", value: owner.team },
        ],
        labels: [{ key: "batch", value: owner.team }],
        language: "Rust",
        task: "inspect",
        scenario: owner.id === "agent-lab" ? "failure" : "normal",
      },
      "test-shared-session",
      0,
    );
    assert.ok(result.run);
    operations.set(owner.id, result.run.id);
    store = advance(result.store, 5000);
  }
  return { store, operations };
}

test("same session ID and title in two projects keep distinct evidence, counts, drill-down and return scope", async (t) => {
  const { store, operations } = seed();
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
    ].find(existsSync);
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  await page.addInitScript((seeded) => {
    const key = "agent-sandbox-demo-v1:manager-state";
    if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, seeded);
  }, JSON.stringify(store));

  const id = (name) => page.getByTestId(name);
  const params = () => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split("?")[1]));
  const scope = id("traces-project");
  const list = page.locator("tbody tr");
  const [atlas, lab] = owners;
  const sessionsUrl = entry + "#traces?" + new URLSearchParams({ tab: "sessions", title: sharedTitle });
  await page.goto(sessionsUrl);
  assert.equal(await scope.inputValue(), "");
  const expectedSessions = new Set(
    store.runs.map((r) => JSON.stringify([r.request.project, r.request.session])),
  );
  assert.equal(
    await id("observe-tab-sessions").locator("small").innerText(),
    String(expectedSessions.size),
  );
  assert.equal(await list.count(), 2);
  for (const owner of owners) {
    const group = list.filter({ has: id("trace-session-" + owner.id + ":" + sharedSession) });
    assert.equal(await group.getByTestId("trace-row-owner").innerText(), owner.name);
    assert.match(await group.innerText(), new RegExp("owner-team=" + owner.team));
  }
  await id("filter-session-label").selectOption(JSON.stringify(["owner-team", atlas.team]));
  assert.deepEqual(await id("trace-row-owner").allTextContents(), [atlas.name]);
  await page.goto(sessionsUrl);
  await id("trace-session-" + lab.id + ":" + sharedSession).click();
  assert.equal(params().tab, "timeline");
  assert.equal(await id("timeline-project").innerText(), lab.name);
  assert.equal(params().session, sharedSession);
  assert.equal(await id("timeline-operation-" + operations.get(atlas.id)).count(), 0);
  assert.ok(await id("timeline-operation-" + operations.get(lab.id)).isVisible());
  await id("timeline-back").click();
  assert.equal(page.url(), sessionsUrl);
  await id("trace-session-" + lab.id + ":" + sharedSession).click();
  await id("timeline-operations").click();
  assert.equal(await scope.inputValue(), lab.id);
  assert.deepEqual(await id("trace-row-owner").allTextContents(), [lab.name]);
  assert.equal(
    await id("observe-tab-operations").locator("small").innerText(),
    String(store.runs.filter((r) => r.request.project === lab.id).length),
  );

  const allAttention = { tab: "attention", title: sharedTitle, language: "Rust", size: "5" };
  await page.goto(entry + "#traces?" + new URLSearchParams(allAttention));
  assert.equal(await scope.inputValue(), "");
  assert.deepEqual(await id("trace-row-owner").allTextContents(), [lab.name]);
  await id("trace-operation-" + operations.get(lab.id)).click();
  assert.equal(await id("trace-owner").innerText(), lab.name);
  assert.equal(params().project, undefined);
  await id("trace-back").click();
  assert.deepEqual(params(), allAttention);
  await id("trace-operation-" + operations.get(lab.id)).click();
  await id("trace-session-operations").click();
  assert.equal(params().tab, "timeline");
  assert.equal(await id("timeline-project").innerText(), lab.name);
  await id("timeline-operations").click();
  assert.equal(await scope.inputValue(), lab.id);
  assert.deepEqual(await id("trace-row-owner").allTextContents(), [lab.name]);

  const fromAtlas = {
    project: atlas.id,
    tab: "operations",
    session: sharedSession,
    title: sharedTitle,
    language: "Rust",
    manager: atlas.manager,
    resource: store.runs.find((r) => r.id === operations.get(atlas.id)).resource.id,
    sessionTags: JSON.stringify([{ key: "owner-team", value: atlas.team }]),
    callTags: JSON.stringify([{ key: "batch", value: atlas.team }]),
    page: "2",
    size: "5",
  };
  await page.goto(entry + "#traces?" + new URLSearchParams(fromAtlas));
  await scope.selectOption(lab.id);
  assert.deepEqual(params(), { project: lab.id, tab: "operations", language: "Rust", size: "5" });
  assert.deepEqual(await id("trace-row-owner").allTextContents(), [lab.name]);
  assert.ok(
    !(await id("filter-session-label").locator("option").allTextContents()).includes(
      "owner-team=" + atlas.team,
    ),
  );
});
