import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { initialStore } from "../src/fixtures.ts";
import { advance, defaultRequest, submit } from "../src/model.ts";
import { exampleWorktree } from "../src/workspace-source.ts";
import { saveOutputStorage } from "../src/output-storage.ts";
const entry = new URL("../index.html", import.meta.url).href,
  project = "agent-lab";
const settings = entry + "#projects/agent-lab?project=agent-lab&tab=storage";
const build =
  entry + "#sdk?project=agent-lab&manager=mgr-lab-docker&workflow=source-build&lifetime=job";
async function open(t, url, seed) {
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
    ].find(existsSync);
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar"],
  });
  t.after(() => browser.close());
  const p = await browser.newPage({
    reducedMotion: "reduce",
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(9000);
  t.after(() => assert.deepEqual(errors, []));
  if (seed)
    await p.addInitScript((s) => {
      const key = "agent-sandbox-demo-v1:manager-state";
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(s));
    }, seed);
  await p.goto(url);
  return p;
}
async function downloaded(p, button) {
  const pending = p.waitForEvent("download");
  await button.click();
  const download = await pending,
    stream = await download.createReadStream(),
    parts = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}
test("project storage settings, an admission refusal, a post-exit delivery failure, and the retained download form one UI flow", async (t) => {
  const p = await open(t, settings),
    ui = (id) => p.getByTestId(id);
  assert.equal(await ui("storage-limitBytes").inputValue(), "1 GiB");
  assert.equal(await ui("storage-maxFileBytes").inputValue(), "256 MiB");
  await ui("storage-limitBytes").fill("8 B");
  await ui("storage-maxFileBytes").fill("1 MiB");
  await ui("storage-stdoutBytes").fill("5 B");
  await ui("storage-save").click();
  assert.equal(await ui("storage-available").getAttribute("data-bytes"), "8");
  await p.goto(build);
  await ui("sdk-task").selectOption("inspect");
  await ui("output-path-0").fill("fixtures/payload.bin");
  await ui("output-required-0").check();
  await ui("dispatch").click();
  await p.waitForURL(/#traces\//);
  await ui("download-output-0").waitFor();
  const original = p.url();
  assert.match(await ui("stdout-truncated").innerText(), /5 \/ \d+ B/);
  assert.deepEqual([...(await downloaded(p, ui("download-output-0")))], [0, 1, 2, 3, 255]);
  await p.goto(settings);
  assert.equal(await ui("storage-used").getAttribute("data-bytes"), "5");
  await ui("storage-limitBytes").fill("5 B");
  await ui("storage-save").click();
  assert.equal(await ui("storage-available").getAttribute("data-bytes"), "0");
  await p.goto(build);
  await ui("sdk-task").selectOption("inspect");
  await ui("output-path-0").fill("fixtures/payload.bin");
  await ui("session").fill("reject-known-size");
  assert.ok(await ui("dispatch").isDisabled());
  await ui("sdk-server-check").click();
  await ui("admission-receipt").waitFor();
  assert.match(await ui("admission-reason").innerText(), /产物存储/);
  await p.goto(build);
  await ui("session").fill("actual-build-size");
  assert.equal(await ui("sdk-task").inputValue(), "package");
  assert.ok(await ui("dispatch").isEnabled());
  await ui("dispatch").click();
  await p.waitForURL(/#traces\//);
  await p.locator('[data-testid="output-status-0"][data-state="failed"]').waitFor();
  assert.match(await ui("behavior-result").innerText(), /成功/);
  assert.equal(await ui("behavior-exit").innerText(), "0");
  assert.match(await ui("output-status-0").innerText(), /项目产物存储/);
  assert.equal(await ui("download-output-0").count(), 0);
  await ui("output-storage-settings-0").click();
  assert.equal(await ui("storage-used").getAttribute("data-bytes"), "5");
  await p.reload();
  await p.goto(original);
  assert.deepEqual([...(await downloaded(p, ui("download-output-0")))], [0, 1, 2, 3, 255]);
});

test("a partial optional diff names the limit in both languages while full downloadable business bytes survive", async (t) => {
  let s = initialStore();
  s = saveOutputStorage(
    s,
    project,
    { limitBytes: 1000, maxFileBytes: 1000 },
    { stdoutBytes: 5, optionalDiffBytes: 1 },
  ).store;
  const q = {
    ...defaultRequest(project),
    managerId: "mgr-lab-docker",
    task: "fixture",
    workspaceSource: exampleWorktree(),
    outputs: [{ path: "fixtures/payload.bin", required: true }],
  };
  const job = submit(s, q, "limit-diff", 0);
  assert.ok(job.run);
  s = advance(job.store, 5000);
  const p = await open(t, entry + "#traces/" + job.run.id + "?project=" + project, s),
    ui = (id) => p.getByTestId(id);
  await ui("optional-diff-limited").waitFor();
  assert.match(await ui("missing-workspace").innerText(), /可选采集上限/);
  assert.match(await ui("behavior-coverage").innerText(), /部分/);
  assert.match(await ui("behavior-result").innerText(), /成功/);
  assert.deepEqual([...(await downloaded(p, ui("download-output-0")))], [0, 1, 2, 3, 255]);
  await ui("locale").click();
  await ui("theme").click();
  await p.setViewportSize({ width: 360, height: 800 });
  assert.match(await ui("optional-diff-limited").innerText(), /optional capture limit/);
  assert.match(await ui("stdout-truncated").innerText(), /Output preview truncated/);
  await p.goto(settings);
  await ui("project-output-storage").waitFor();
  assert.equal(
    await p.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
    true,
  );
});
