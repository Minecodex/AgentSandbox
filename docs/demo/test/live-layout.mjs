import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const state = JSON.parse(readFileSync(process.env.ASB_TEST_STATE || "../../artifacts/live/run.json"));
const base = process.env.ASB_BROWSER_URL || state.url.replace(/\/api\/v1$/, "");
const username = process.env.ASB_CHECK_USER || "admin", password = process.env.ASB_CHECK_PASSWORD || "admin123";
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ["--disable-dev-shm-usage"] });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(20000);
  async function noOverflow() { assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); }
  async function icons(scope = page) {
    const values = await scope.locator(".sb-icononly:visible").evaluateAll((nodes) => nodes.map((node) => {
      const a = node.getBoundingClientRect(), b = node.querySelector("svg")?.getBoundingClientRect();
      return b ? [Math.abs(a.x + a.width / 2 - b.x - b.width / 2), Math.abs(a.y + a.height / 2 - b.y - b.height / 2)] : [0, 0];
    }));
    assert.ok(values.every(([x, y]) => x < 1.5 && y < 1.5), JSON.stringify(values));
  }
  await page.goto(base);
  for (const width of [2043, 1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    const a = await page.getByLabel("用户名", { exact: true }).boundingBox();
    const b = await page.getByLabel("密码", { exact: true }).boundingBox();
    const c = await page.getByRole("button", { name: "登录", exact: true }).boundingBox();
    assert.ok(a && b && c);
    assert.ok(Math.abs(a.x - b.x) < 1 && Math.abs(a.x - c.x) < 1);
    assert.ok(Math.abs(a.width - b.width) < 1 && Math.abs(a.width - c.width) < 1);
    assert.equal(a.height, 48); assert.equal(b.height, 48);
    await icons(); await noOverflow();
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByLabel("密码", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("alert").getByText("用户名或密码错误").waitFor();
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByLabel("密码", { exact: true }).press("Enter");
  await page.getByRole("heading", { name: "资源利用率" }).waitFor();
  const cookie = (await context.cookies(base + "/api/v1")).find((v) => v.name === "asb_console");
  assert.ok(cookie?.httpOnly && cookie.sameSite === "Strict");
  assert.ok(!await page.evaluate(() => document.cookie.includes("asb_console")));
  await page.reload();
  await page.getByRole("heading", { name: "资源利用率" }).waitFor();
  for (const label of ["项目列表", "资源管理器", "沙箱实例", "模板与快照", "执行观测", "SDK 接入", "运行总览"]) {
    await page.getByRole("link", { name: label, exact: true }).click();
    await page.getByRole("heading", { name: label, level: 1 }).waitFor();
    await icons(); await noOverflow();
    const widths=await page.locator("#workspace .sb-listpanel .sb-table-scroll").evaluateAll((nodes)=>nodes.map(n=>[n.clientWidth, n.closest(".sb-listpanel").clientWidth]));
    assert.ok(widths.every(([actual,panel])=>Math.abs(actual-panel)<2), label+": "+JSON.stringify(widths));
    await page.setViewportSize({ width: 390, height: 844 }); await noOverflow();
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  for (const [link, action] of [["项目列表", "新建项目"], ["资源管理器", "接入管理器"], ["沙箱实例", "创建实例"], ["模板与快照","新建模板"]]) {
    await page.getByRole("link", { name: link, exact: true }).click();
    await page.getByRole("button", { name: action, exact: true }).click();
    const dialog = page.getByRole("dialog"); await dialog.waitFor();
    assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
    await icons(dialog);
    const height = await dialog.locator("input:not([type=checkbox]), select").evaluateAll((nodes) => nodes.filter((n) => n.getClientRects().length).map((n) => n.getBoundingClientRect().height));
    assert.ok(height.every((h) => Math.abs(h - 36) < 1), link + ": " + height);
    await page.getByRole("button", { name: "关闭", exact: true }).click();
  }
  await page.getByTestId("locale").click();
  await page.getByTestId("theme").click();
  await page.setViewportSize({ width: 390, height: 844 }); await noOverflow(); await icons();
  await page.getByRole("button",{name:"Open navigation"}).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("heading", { name: "Sign in to the console" }).waitFor();
  await page.reload(); await page.getByLabel("Password", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Console layout verified fixed-account login, reload/logout, shared control alignment, seven pages, dialogs, bilingual themes and 320–2043px widths");
} finally { await browser.close(); }
