import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { gitExamples } from "../src/workspace-source.ts";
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
  browser = await chromium.launch({ executablePath, headless: true });
});
after(() => browser?.close());
async function page(t, route) {
  const ctx = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
  });
  t.after(() => ctx.close());
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  const errors = [];
  await p.route(/^https?:\/\//, (r) => {
    errors.push(r.request().url());
    return r.abort();
  });
  p.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await p.goto(entry + route);
  return p;
}
const state = (p) =>
  p.evaluate(() => JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state")));
test("SDK working-tree flow freezes tracked edits, explicitly chosen new files and verified edits inside the original copy", async (t) => {
  const p = await page(t, "#sdk?project=atlas-search"),
    ui = (name) => p.getByTestId(name);
  await ui("workspace-source-mode").selectOption("worktree");
  assert.equal(await ui("source-directory").inputValue(), "D:/demo/parser-worktree");
  assert.equal(await ui("source-include-tests/local-case.txt").isChecked(), false);
  await ui("source-include-tests/local-case.txt").check();
  await ui("sdk-task").selectOption("write");
  await ui("sdk-note").fill("edited only inside the copy");
  await ui("dispatch").click();
  await p.waitForURL(/#traces\//);
  await ui("file-diff").waitFor();
  assert.match(await ui("file-diff").innerText(), /本机草稿/);
  assert.match(await ui("file-diff").innerText(), /edited only inside the copy/);
  assert.equal(await ui("workspace-source-location").innerText(), "D:/demo/parser-worktree");
  const s = await state(p),
    run = s.runs.find((r) => r.request.note === "edited only inside the copy");
  assert.ok(run.workspaceSource.files["tests/local-case.txt"]);
  assert.equal(run.workspaceSource.files["fixtures/local-extra.bin"], undefined);
  await ui("trace-instance").click();
  await ui("box-tab-workspace").click();
  assert.equal(await ui("workspace-note").innerText(), "edited only inside the copy");
  const summary = ui("workspace-source-summary");
  await summary.locator("details").first().locator("summary").first().click();
  assert.match(await summary.locator('[data-file="notes.md"] > summary').innerText(), /已修改/);
  assert.match(
    await summary.locator('[data-file="fixtures/payload.bin"] > summary').innerText(),
    /payload.bin/,
  );
  assert.equal(await ui("edit-note").count(), 0);
  await p.goto(
    entry +
      "#sdk?" +
      new URLSearchParams({ project: run.request.project, instance: run.sandbox, task: "verify" }),
  );
  assert.equal(await ui("workspace-source-mode").count(), 0);
  await ui("dispatch").click();
  await p.waitForURL(/#traces\//);
  await ui("action-output").filter({ hasText: "PASS notes.md" }).waitFor();
});
test("instance creation accepts a bundled full Git commit and rejects a branch; source files remain readable after reload on narrow screens", async (t) => {
  const p = await page(t, "#instances/new?project=atlas-search"),
    ui = (id) => p.getByTestId(id);
  await ui("box-name").fill("commit-only-source");
  await ui("workspace-source-mode").selectOption("git");
  await ui("source-commit").fill("main");
  assert.ok(await ui("box-create").isDisabled());
  await ui("source-commit").fill("a".repeat(40));
  assert.ok(await ui("box-create").isDisabled());
  await ui("source-commit").fill(gitExamples[1].commit);
  assert.ok(await ui("box-create").isEnabled());
  await ui("box-create").click();
  await ui("box-tab-workspace").click();
  assert.equal(await ui("workspace-baseline").innerText(), gitExamples[1].commit);
  assert.equal((await ui("workspace-note").innerText()).trim(), "Committed parser checklist");
  await p.reload();
  assert.equal(await ui("workspace-baseline").innerText(), gitExamples[1].commit);
  await ui("locale").click();
  await ui("theme").click();
  await p.setViewportSize({ width: 360, height: 820 });
  assert.match(await ui("workspace-source-summary").innerText(), /Pinned Git commit/);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("SSH in-place UI reattaches a fresh handle to the same simulated host directory and reads a previous shell marker", async (t) => {
  const route = "#instances/new?project=atlas-search&mode=attach",
    p = await page(t, route),
    ui = (id) => p.getByTestId(id);
  async function attach(name) {
    await ui("box-backend").selectOption("ssh");
    await ui("box-manager").selectOption("mgr-core-ssh");
    await ui("box-name").fill(name);
    await ui("box-ssh-host").fill("source-builder.example.invalid");
    await ui("box-ssh-identity").fill("vault/demo/source");
    await ui("box-ssh-trust").fill("trust/demo/source");
    await ui("workspace-source-mode").selectOption("inPlace");
    await ui("box-create").click();
    await ui("box-tab-workspace").click();
    assert.equal(await ui("workspace-source-location").innerText(), "/srv/agent/parser");
  }
  await attach("target author");
  assert.equal(await ui("edit-note").count(), 0);
  await ui("box-sdk").click();
  await ui("sdk-task").selectOption("append");
  assert.equal(await ui("sdk-task").inputValue(), "append");
  await ui("dispatch").click();
  await p.waitForURL(/#traces\//);
  await ui("behavior-result").filter({ hasText: "成功" }).waitFor();
  const marker = new URL(p.url()).hash.slice(1).split("?")[0].split("/")[1];
  assert.equal(await ui("file-diff").count(), 0);
  await p.goto(entry + route);
  await attach("target reader");
  const summary = ui("workspace-source-summary");
  await summary.locator(":scope > details > summary").click();
  const log = summary.locator('[data-file="audit/operations.log"]');
  await log.locator("summary").click();
  assert.equal((await log.locator("pre").innerText()).trim(), marker);
});
