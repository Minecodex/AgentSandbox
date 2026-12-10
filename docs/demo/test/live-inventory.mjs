import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const state = JSON.parse(readFileSync(new URL("../../../artifacts/live/run.json", import.meta.url)));
assert.ok(!state.cleaned && state.prefix.startsWith("asb-test-"), "Use the isolated acceptance environment");
const base = process.env.ASB_BROWSER_URL || state.url.replace(/\/api\/v1$/, "");
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  args: ["--disable-dev-shm-usage"],
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const suffix = Date.now().toString(36),
    group = "GUI group " + suffix,
    template = "GUI template " + suffix;
  page.setDefaultTimeout(18000);
  await page.goto(base);
  await page.getByLabel("密码", { exact: true }).fill(process.env.ASB_CHECK_PASSWORD || "admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByTestId("nav-managers").click();
  await page.getByTestId("new-manager-group").click();
  await page.getByLabel("分组名称", { exact: true }).fill(group);
  await page.getByRole("dialog").getByRole("button", { name: "确认", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByLabel("筛选管理器分组", { exact: true }).selectOption({ label: group });
  await page.waitForFunction(()=>document.querySelectorAll("#workspace tbody tr").length===0);
  assert.equal(await page.locator("#workspace tbody tr").count(), 0);
  const shared = page.url();
  await page.reload();
  await page.getByRole("heading", { name: "资源管理器", level: 1 }).waitFor();
  assert.equal(page.url(), shared);
  assert.equal(await page.getByLabel("筛选管理器分组").locator("option:checked").innerText(), group);
  await page.getByTestId("nav-projects").click();
  await page.getByRole("heading", { name: "项目列表", level: 1 }).waitFor();
  const search=page.getByLabel("搜索项目或负责人");
  await search.pressSequentially("Search team",{delay:60});
  assert.equal(await search.inputValue(),"Search team");
  assert.ok(await search.evaluate(el=>el===document.activeElement),"Filtering must preserve input focus");
  await page.locator("tbody tr").filter({hasText:"Search team"}).first().waitFor();
  assert.ok((await page.locator("tbody").innerText()).includes("Search team"));
  await page.getByTestId("nav-templates").click();
  await page.getByTestId("new-template").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project", { exact: true }).selectOption("acceptance");
  await dialog.getByLabel("模板名称", { exact: true }).fill(template);
  await dialog.getByLabel("Runtime", { exact: true }).selectOption("docker");
  await dialog.getByLabel("镜像或来宾构件", { exact: true }).fill("rust:1.97.1-slim-bookworm");
  for (const [label, v] of [
    ["CPU (vCPU)", "0.125"],
    ["内存 (GiB)", "0.125"],
    ["磁盘 (GiB)", "1"],
  ])
    await dialog.getByLabel(label, { exact: true }).fill(v);
  await dialog.getByRole("button", { name: "发布版本", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByLabel("搜索名称或来源").fill(template);
  const row = page.locator("tbody tr").filter({ hasText: template });
  await row.waitFor();
  await row.getByRole("button", { name: "创建实例", exact: true }).click();
  await dialog.waitFor();
  assert.equal(await dialog.getByLabel("Project", { exact: true }).inputValue(), "acceptance");
  assert.ok(await dialog.getByLabel("Template", { exact: true }).inputValue());
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByTestId("instance-type-job").click();
  const backend = await (
    await fetch(base + "/api/v1/projects/acceptance/environments", {
      headers: { Authorization: "Bearer " + state.token },
    })
  ).json();
  const expectedJobs=Math.min(10,backend.items.filter(e=>e.one_shot).length);
  await page.waitForFunction(n=>document.querySelectorAll("#workspace tbody tr").length===n&&!document.querySelector("#workspace tbody [role=status]"),expectedJobs);
  assert.equal(await page.locator("#workspace tbody tr").count(),expectedJobs);
  await page.getByTestId("nav-traces").click();
  await page.getByTestId("observe-tab-attention").click();
  await page.getByLabel("筛选项目", { exact: true }).selectOption({ label: "Acceptance" });
  await page.getByLabel("SDK", { exact: true }).selectOption("Python");
  await page.getByTestId("observe-tab-operations").click();
  await page.waitForFunction(()=>{const rows=[...document.querySelectorAll("#workspace tbody tr")];return rows.length>0&&rows.every(r=>r.textContent.includes("Python"))});
  assert.ok((await page.locator("#workspace tbody tr").count()) > 0);
  assert.ok(
    (await page.locator("#workspace tbody tr").allTextContents()).every((line) => line.includes("Python")),
  );
  await page.getByTestId("nav-managers").click();
  assert.equal(await page.getByLabel("筛选管理器分组").locator("option:checked").innerText(), group);
  console.log(
    "Real console verified group creation and filtering, per-list history, project owner lookup, template publication, restore targeting, one-shot and SDK filters",
  );
} finally {
  await browser.close();
}
