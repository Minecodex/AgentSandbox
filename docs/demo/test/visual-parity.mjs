import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const state = process.env.ASB_BROWSER_URL
  ? {}
  : JSON.parse(readFileSync(new URL("../../../artifacts/live/run.json", import.meta.url)));
const base = (process.env.ASB_BROWSER_URL || state.url.replace(/\/api\/v1$/, "")).replace(/\/$/, "") + "/";
const demo = new URL("../index.html", import.meta.url).href;
const dest = process.env.ASB_PARITY_DIR;
const pages = [
  ["overview", "运行总览", ".sb-stats", ".sb-overview-grid", ".cp-capacity", ".cp-two"],
  ["traces", "执行观测", ".sb-trace-kpi", ".sb-listpanel", ".cp-tabs", ".cp-filterbar"],
  ["managers", "资源管理器", ".sb-stat", ".sb-listpanel", ".cp-filterbar"],
  ["projects", "项目列表", ".sb-trace-kpi", ".sb-listpanel", ".cp-filterbar"],
  ["instances", "沙箱实例", ".sb-listpanel", ".cp-tabs", ".cp-filterbar", ".sb-table"],
  ["templates", "模板与快照", ".sb-listpanel", ".cp-tabs", ".cp-filterbar", ".sb-table"],
  ["sdk", "SDK 接入", ".sdk-tabs", ".sb-sdkgrid", ".sb-formpanel", ".sb-codepanel", ".sb-placement"],
];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  args: ["--disable-dev-shm-usage"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  const reference = await context.newPage(),
    live = await context.newPage();
  const errors = [],
    measurements = {};
  for (const p of [live, reference]) p.on("pageerror", (e) => errors.push(e.message));
  await live.goto(base);
  await live.getByLabel("用户名", { exact: true }).fill(process.env.ASB_CHECK_USER || "admin");
  await live.getByLabel("密码", { exact: true }).fill(process.env.ASB_CHECK_PASSWORD || "admin123");
  await live.getByRole("button", { name: "登录", exact: true }).click();
  if (dest) for (const side of ["demo", "live"]) await mkdir(join(dest, side), { recursive: true });
  async function shot(page, side, key) {
    if (dest) await page.screenshot({ path: join(dest, side, key + ".png"), animations: "disabled" });
  }
  async function geometry(page, selectors) {
    return page.evaluate(async (selectors) => {
      await document.fonts.ready;
      return Object.fromEntries(
        selectors.map((s) => {
          const el = document.querySelector(s);
          if (!el) throw Error("Missing section: " + s);
          const { x, y, width, height } = el.getBoundingClientRect();
          return [s, { x, y, width, height }];
        }),
      );
    }, selectors);
  }
  for (const [id, title, ...panels] of pages) {
    await reference.goto(demo + "#" + id);
    await live.goto(base + "#" + id);
    const selectors = [".sb-side", ".sb-brand", ".sb-top", "#workspace", ".sb-title", ".sb-crumb", ...panels];
    for (const [p, side] of [
      [reference, "demo"],
      [live, "live"],
    ]) {
      await p.getByRole("heading", { name: title, level: 1, exact: true }).waitFor();
      await p.locator(panels[0]).first().waitFor();
      assert.deepEqual(await p.locator(".sb-sidebar-heading").allTextContents(), [
        "运行",
        "基础设施",
        "项目工作区",
        "开发者",
      ]);
      assert.deepEqual(
        await p
          .locator("nav .cp-navgroup")
          .evaluateAll((groups) => groups.map((g) => [...g.querySelectorAll("a")].map((a) => a.textContent))),
        [["运行总览", "执行观测"], ["资源管理器"], ["项目列表", "沙箱实例", "模板与快照"], ["SDK 接入"]],
      );
      assert.equal(await p.locator('nav [aria-current="page"]').innerText(), title);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await shot(p, side, id);
    }
    const a = await geometry(reference, selectors),
      b = await geometry(live, selectors);
    measurements[id] = { demo: a, live: b };
    // Position and width of the layout. Row counts, observed values and form actions vary by deployment.
    for (const s of selectors) {
      for (const key of ["x", "width"])
        assert.ok(
          Math.abs(a[s][key] - b[s][key]) <= 2,
          id + " " + s + " " + key + " " + a[s][key] + " / " + b[s][key],
        );
      if ([".sb-side", ".sb-brand", ".sb-top", ".sb-crumb", "#workspace", ".sb-title", panels[0]].includes(s))
        assert.ok(Math.abs(a[s].y - b[s].y) <= 2, id + " " + s + " top: " + a[s].y + " / " + b[s].y);
    }
  }
  for (const [p, root, side] of [
    [reference, demo, "demo"],
    [live, base, "live"],
  ]) {
    await p.goto(root + "#overview");
    await p.getByRole("heading", { name: "运行总览", level: 1 }).waitFor();
    await p.setViewportSize({ width: 390, height: 844 });
    await shot(p, side, "mobile-overview");
    const drawer = p.getByRole("button", { name: "打开导航", exact: true });
    await drawer.click();
    assert.ok(await p.getByTestId("nav-projects").isVisible());
    await shot(p, side, "mobile-navigation");
    await p.keyboard.press("Escape");
    assert.equal(await drawer.getAttribute("aria-expanded"), "false");
  }
  if (dest) await writeFile(join(dest, "geometry.json"), JSON.stringify(measurements, null, 2));
  await live.goto(base + "#instances/new?template=unavailable-visual-parity-version");
  const missing = live.getByRole("dialog");
  await missing.getByText("找不到与此项目匹配的模板或快照版本。", { exact: true }).waitFor();
  assert.equal(await missing.getByRole("button", { name: "创建实例", exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Compared navigation, page origin, card/table/SDK layout on all seven pages and the mobile drawer against the offline reference.",
  );
} finally {
  await browser.close();
}
