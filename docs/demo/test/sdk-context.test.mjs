import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { defaultRequest, languages } from "../src/model.ts";
import { snippet } from "../src/sdk-examples.ts";

const parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const key = "recovery-call-17";
const entry = new URL("../index.html", import.meta.url).href;

test("all proposed SDK snippets share logical context across creation and execution; provider template shape stays on the server", () => {
  const q = {
    ...defaultRequest("atlas-search"),
    managerId: "mgr-core-docker",
    image: "demo:1",
    ttl: 12,
    task: "append",
    scenario: "recovery",
    traceparent: parent,
  };
  for (const language of languages) {
    const example = snippet({ ...q, language }, false, { idempotencyKey: key });
    assert.ok(example.includes(parent) && example.includes(key), language);
    assert.doesNotMatch(example, /session\.(?:operation|Operation)\(/);
    assert.match(example, /session\.(?:create_container|createContainer|CreateContainer)\(/);
    assert.match(example, /append_operation_marker\.py/);
    assert.doesNotMatch(example, /auditOffline|releaseLag|createLost|longRunning|scenario\s*[:=]/);
    const golden = snippet({ ...q, language, backend: "firecracker", image: "tpl-a" }, false, {
      idempotencyKey: key,
      templateMode: true,
    });
    assert.match(golden, /create_from_template|createFromTemplate|CreateFromTemplate/);
    assert.match(golden, /tpl-a/);
    assert.doesNotMatch(golden, /\b(?:cpu|CPU|image|Image|memoryGiB|MemoryGiB)\s*[:=(]/);
  }
  for (const language of languages) {
    const native=snippet({...q,language,backend:"windows",image:"imported-windows-vhdx"},false,{idempotencyKey:key});
    assert.match(native,/create_vm|createVm|CreateVM/);
    assert.match(native,/imported-windows-vhdx/);
    assert.doesNotMatch(native,/dockurr|platform\.os|resourceLimits/);
  }
});

test("SDK context and recovery deep link round trip; a changed request is rejected and an authenticated replay preserves the original receipt", async (t) => {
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
    args: ["--disable-background-networking", "--disable-sync"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1100, height: 850 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7000);
  const ui = (id) => page.getByTestId(id);
  const snapshot = () =>
    page.evaluate(() =>
      Object.keys(sessionStorage)
        .map((k) => {
          try {
            return JSON.parse(sessionStorage.getItem(k));
          } catch {
            return null;
          }
        })
        .find((s) => Array.isArray(s?.runs) && Array.isArray(s?.instances)),
    );
  await page.goto(
    entry +
      "#sdk?" +
      new URLSearchParams({
        project: "atlas-search",
        manager: "mgr-core-docker",
        mode: "create",
        scenario: "recovery",
        session: "sdk-fault",
        key,
        traceparent: parent,
      }),
  );
  assert.equal(await ui("sdk-mode").inputValue(), "create");
  assert.equal(await ui("scenario").inputValue(), "recovery");
  assert.equal(await ui("sdk-task").inputValue(), "append");
  assert.equal(await ui("sdk-effective-key").innerText(), key);
  assert.equal(await ui("sdk-traceparent").inputValue(), parent);
  await ui("sdk-traceparent").fill("00-" + "0".repeat(32) + "-" + parent.split("-")[2] + "-01");
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-traceparent").fill(parent);
  await ui("dispatch").click();
  await page.waitForURL(/#traces\//);
  const first = (await snapshot()).runs.find((r) => r.key === key);
  assert.equal(first.trace, parent.split("-")[1]);
  assert.equal(first.parentSpan, parent.split("-")[2]);
  assert.notEqual(first.span, first.parentSpan);
  await page.goto(entry + "#sdk?project=atlas-search&replay=" + first.id);
  await ui("sdk-idempotency-key").waitFor();
  assert.equal(await ui("sdk-idempotency-key").inputValue(), key);
  assert.equal(await ui("sdk-task").inputValue(), "append");
  await ui("sdk-ttl").fill(String((first.request.ttl ?? 30) + 1));
  assert.equal(await ui("dispatch").isDisabled(), true);
  await ui("sdk-load-original").click();
  await ui("lang-Go").click();
  assert.equal(await ui("dispatch").isEnabled(), true);
  await ui("dispatch").click();
  await page.waitForURL(/#traces\//);
  const repeated = (await snapshot()).runs.filter((r) => r.key === key);
  assert.equal(repeated.length, 1);
  assert.equal(repeated[0].id, first.id);
  assert.equal(repeated[0].attempt, first.attempt);
  await page.goto(entry + "#sdk?project=atlas-search&replay=" + first.id);
  await ui("sdk-new-key").click();
  assert.notEqual(await ui("sdk-effective-key").innerText(), key);
  await ui("sdk-mode").selectOption("attach");
  const available = await ui("scenario")
    .locator("option")
    .evaluateAll((options) => options.map((o) => o.value));
  assert.ok(
    available.includes("auditOffline") &&
      !available.includes("createLost") &&
      !available.includes("releaseLag") &&
      !available.includes("recovery") &&
      !available.includes("guestBoot"),
  );
  await ui("sdk-guest-drill").click();
  assert.equal(await ui("scenario").inputValue(), "guestBoot");
  assert.equal(await ui("sdk-image").inputValue(), "windows-server-2022");
  assert.deepEqual(
    await Promise.all(["cpu", "memory", "disk"].map((m) => ui("request-" + m).inputValue())),
    await page.evaluate(() => {const s=JSON.parse(sessionStorage.getItem("agent-sandbox-demo-v1:manager-state"));const size=s.projects.find(p=>p.id==="atlas-search").defaults.size;return [size.cpu,size.memory,size.disk].map(String)}),
  );
  assert.equal(await ui("dispatch").isEnabled(), true);
  for (const backend of ["firecracker", "kata", "kubernetes", "docker"]) {
    await ui("sdk-backend").selectOption(backend);
    assert.equal(
      await ui("scenario").locator("option[value=guestBoot]").count(),
      ["firecracker", "kata"].includes(backend) ? 1 : 0,
    );
  }
  await ui("sdk-mode").selectOption("connect");
  assert.equal(await ui("scenario").locator("option[value=guestBoot]").count(), 0);
  // The URL still points at the preset; loading it again restores the edited form.
  await ui("sdk-guest-drill").click();
  assert.equal(await ui("scenario").inputValue(), "guestBoot");
  await ui("session").fill("windows-guest-ready");
  await ui("dispatch").click();
  await page.waitForURL(/#traces\//);
  const boot = (await snapshot()).runs.find((r) => r.request.session === "windows-guest-ready");
  assert.equal(boot.phase, "provisioning");
  assert.equal(boot.receipt.placement, "guestPending");
  assert.ok(boot.resource.externalId);
  assert.equal(boot.receipt.commandId, null);
});
