import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const state = JSON.parse(
  readFileSync(process.env.ASB_TEST_STATE || "../../artifacts/live/run.json"),
);
const base = process.env.ASB_BROWSER_URL || state.url.replace(/\/api\/v1$/, "");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  args: ["--disable-dev-shm-usage"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByLabel("用户名", { exact: true }).fill(process.env.ASB_CHECK_USER || "admin");
  await page.getByLabel("密码", { exact: true }).fill(process.env.ASB_CHECK_PASSWORD || "admin123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("heading", { name: "资源利用率" }).waitFor();
  await page.getByRole("link", { name: "执行观测" }).click();
  await page.getByTestId("observe-tab-sessions").click();
  await page
    .getByPlaceholder("搜索会话、命令或 ID")
    .fill("docker-verification");
  await page
    .getByRole("button", { name: "真实 Docker 读改测", exact: true })
    .click();
  await page.getByRole("heading", { name: "会话行为时间线" }).waitFor();
  assert.ok(
    (await page.locator(".live-timeline [data-event-kind='file']").count()) >=
      1,
  );
  await page.getByTestId("timeline-tab-operations").click();
  await page.waitForFunction(()=>document.querySelectorAll(".live-table tbody tr").length>=3&&!document.querySelector(".live-table tbody [role=status]"));
  assert.ok((await page.locator(".live-table tbody tr").count()) >= 3);

  await page
    .getByRole("button", { name: /files.write notes\.md/ })
    .first()
    .click();
  await page.getByRole("heading",{name:/files.write/,level:1}).waitFor();
  await page.getByText("notes.md", { exact: true }).first().waitFor();
  assert.ok((await page.locator("#workspace").innerText()).includes("first"));
  await page
    .getByText("文件 API 操作前后的变化", { exact: true })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "返回执行观测", exact: true }).click();
  await page.getByRole("button", { name: "返回会话列表", exact: true }).click();
  await page.getByTestId("observe-tab-operations").click();
  await page.getByPlaceholder("搜索会话、命令或 ID").fill("overlapping");
  await page
    .getByRole("button", { name: /overlapping/ })
    .first()
    .click();
  await page.locator("#workspace").getByRole("note").waitFor();
  await page
    .getByText("命令执行期间的工作区净变化", { exact: true })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "返回执行观测", exact: true }).click();
  await page.getByRole("link", { name: "沙箱实例" }).click();
  await page.getByRole("button", { name: "真实 Docker 读改测" }).count();
  await page.getByRole("link", { name: "资源管理器" }).click();
  await page.getByRole("button", { name: "Acceptance Docker" }).click();
  await page.getByTestId("manager-tab-nodes").click();
  const managers = await (
    await fetch(base + "/api/v1/admin/managers", {
      headers: { Authorization: "Bearer " + state.admin },
    })
  ).json();
  const node = managers.items.find((m) => m.id === "test-docker").report
    .nodes[0];
  assert.ok(
    (await page.locator("#workspace").innerText()).includes(node.id),
    "real Engine node identity",
  );

  await page.getByRole("link", { name: "SDK 接入" }).click();
  await page.getByRole("button", { name: "Go", exact: true }).click();
  assert.match(await page.getByTestId("sdk-code").innerText(), /CreateContainer/);
  await page.getByLabel("Project", { exact: true }).selectOption("acceptance");
  await page.getByLabel("Configuration source",{exact:true}).selectOption("custom");
  await page
    .getByLabel("镜像，留空继承项目配置", { exact: true })
    .fill("rust:1.97.1-slim-bookworm");
  await page.getByLabel("CPU，留空继承", { exact: true }).fill("0.25");
  await page.getByLabel("内存 GiB，留空继承", { exact: true }).fill("0.125");
  await page
    .getByLabel("用于此次执行的项目密钥", { exact: true })
    .fill(state.token);
  await page.getByRole("button",{name:"核对准入",exact:true}).click();
  await page.getByText("服务端准入核对通过",{exact:true}).waitFor();
  const uiSession = "ui-" + Date.now();
  await page.getByLabel("业务会话 ID", { exact: true }).fill(uiSession);
  await page
    .getByLabel("会话标题", { exact: true })
    .fill("UI reusable workspace");
  await page
    .getByLabel("命令参数 argv", { exact: true })
    .fill(JSON.stringify(["sh", "-c", "printf first > ui.txt; cat ui.txt"]));
  await page
    .getByLabel("产物数组 [{path, required}]", { exact: true })
    .fill(JSON.stringify([{ path: "ui.txt", required: true }]));
  await page.getByRole("button", { name: "执行命令", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText("ui.txt", { exact: true })
    .first()
    .waitFor();
  const boxID = await page
    .getByLabel("Workspace", { exact: true })
    .inputValue();
  assert.notEqual(boxID, "new");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .getByLabel("命令参数 argv", { exact: true })
    .fill(JSON.stringify(["sh", "-c", "printf second >> ui.txt; cat ui.txt"]));
  await page.getByRole("button", { name: "执行命令", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText("firstsecond", { exact: true })
    .first()
    .waitFor();
  assert.equal(
    await page.getByLabel("Workspace", { exact: true }).inputValue(),
    boxID,
  );
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .getByLabel("Execution method", { exact: true })
    .selectOption("shell");
  await page
    .getByRole("button", { name: "创建持久 Shell", exact: true })
    .click();
  await page.waitForFunction(
    () => !!document.querySelector('input[aria-label="Shell 会话 ID"]')?.value,
  );
  await page
    .getByLabel("Shell 命令", { exact: true })
    .fill("export UI_VALUE=retained; cd /tmp");
  await page.getByRole("button", { name: "执行命令", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText("成功", { exact: true })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .getByLabel("Shell 命令", { exact: true })
    .fill('printf "$UI_VALUE:$PWD"');
  await page.getByRole("button", { name: "执行命令", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText("retained:/tmp", { exact: true })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page
    .getByLabel("Execution method", { exact: true })
    .selectOption("exec");
  await page.getByLabel("后台启动，返回原命令 ID", { exact: true }).check();
  await page
    .getByLabel("命令参数 argv", { exact: true })
    .fill(JSON.stringify(["sh", "-c", "printf UI-LOG; sleep 40"]));
  await page.getByRole("button", { name: "执行命令", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByText("按原命令 ID 查回", { exact: true }).click();
  await page.waitForFunction(
    () => !!document.querySelector('input[aria-label="原生命令 ID"]')?.value,
  );
  const original = await page
    .getByLabel("原生命令 ID", { exact: true })
    .inputValue();
  await page.getByRole("button", { name: "查询原命令", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "运行中" })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "读取新增日志", exact: true }).click();
  await page.getByText("UI-LOG", { exact: true }).waitFor();
  await page.getByRole("button", { name: "读取新增日志", exact: true }).click();
  assert.equal(await page.getByText("UI-LOG", { exact: true }).count(), 1);
  await page.getByRole("button", { name: "中断原命令", exact: true }).click();
  await page.waitForFunction(
    async ({ base, box, id, token }) => {
      const r = await fetch(
        base +
          "/api/v1/projects/acceptance/environments/" +
          box +
          "/commands/" +
          id +
          "/status",
        { headers: { Authorization: "Bearer " + token } },
      );
      return r.ok && !(await r.json()).running;
    },
    { base, box: boxID, id: original, token: state.token },
  );
  await page.getByRole("button", { name: "查询原命令", exact: true }).click();
  const terminated = await fetch(
    base + "/api/v1/projects/acceptance/environments/" + boxID,
    { method: "DELETE", headers: { Authorization: "Bearer " + state.token } },
  );
  assert.ok(terminated.ok);
  await page.getByTestId("locale").click();
  await page.getByTestId("theme").click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Real console verified session, file changes, manager, SDK code and narrow-screen English theme",
  );
} finally {
  await browser.close();
}
