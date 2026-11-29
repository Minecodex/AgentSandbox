import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const entry = new URL("../index.html", import.meta.url).href;
const assetRoot = new URL("./", entry).href;
let browser;
const errors = [],
  requests = [];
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
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--disable-background-networking", "--disable-sync"],
  });
});
after(async () => {
  await browser?.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
});
async function open(t, width = 1440) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  t.after(() => ctx.close());
  const p = await ctx.newPage();
  p.setDefaultTimeout(7500);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (request) => {
    if (request.url().startsWith("file:") && !request.url().startsWith(assetRoot))
      requests.push(request.url());
  });
  p.on("requestfailed", (request) => {
    if (request.url().startsWith("file:") && request.failure()?.errorText !== "net::ERR_ABORTED") {
      errors.push(request.url() + " " + request.failure()?.errorText);
    }
  });
  await p.route(/^https?:\/\//, (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  await p.goto(entry);
  await p.getByRole("heading", { name: "运行总览", level: 1 }).waitFor();
  return p;
}
async function rowCount(p, expected) {
  await p.waitForFunction((n) => document.querySelectorAll("tbody tr").length === n, expected);
  assert.equal(await p.locator("tbody tr").count(), expected);
}
test("authorized manager → SDK demand create → trace repair → actual provider instance and node report", async (t) => {
  const p = await open(t);
  assert.equal(await p.getByTestId("nav-resources").count(), 0);
  assert.equal(await p.getByTestId("nav-pools").count(), 0);
  await p.goto(
    p.url().split("#")[0] +
      "#sdk?project=atlas-search&mode=create&manager=mgr-core-docker&scenario=gap&task=fixture",
  );
  await p.getByTestId("session").fill("qa-session");
  for (const lang of ["Go", "Rust", "Node.js", "Python"]) {
    await p.getByTestId("lang-" + lang).click();
    assert.match(await p.getByTestId("sdk-code").innerText(), /qa-session/);
  }
  await p.getByTestId("dispatch").click();
  await p.getByText("执行中", { exact: true }).waitFor();
  const url = p.url();
  await p.reload();
  await p.getByText("成功", { exact: true }).waitFor();
  await p.getByTestId("diagnostics-toggle").click();
  assert.match(await p.getByTestId("lease-state").innerText(), /已释放/);
  await p.getByText("序列缺口", { exact: true }).waitFor();
  assert.equal(await p.getByTestId("watermark").innerText(), "1");
  await p.getByTestId("replay").click();
  await p.getByText("已齐全", { exact: true }).waitFor();
  assert.equal(await p.getByTestId("event-count").innerText(), "6 / 6");
  assert.match(await p.getByTestId("file-diff").innerText(), /revision.*42/);
  await p.getByTestId("replay").click();
  await p.getByRole("status").filter({ hasText: "新增 0 条" }).waitFor();
  assert.equal(p.url(), url);
  assert.match(await p.getByTestId("trace-external-id").innerText(), /^container\//);
  await p.getByTestId("trace-resource").click();
  await p.getByTestId("manager-node-detail").waitFor();
  assert.match(p.url(), /managers\/mgr-core-docker\?/);
  await p.getByTestId("manager-node-trend").waitFor();
  await p.getByTestId("manager-node-samples").waitFor();
  await p.getByTestId("node-runs-atlas-search").click();
  assert.match(await p.locator("tbody").innerText(), /qa-session/);
});
test("SSH lacking coverage is rejected; five original-channel receipt timeouts close the platform call", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("sdk-lifetime").selectOption("job");
  await p.getByTestId("sdk-mode").selectOption("attach");
  await p.getByTestId("sdk-task").selectOption("fixture");
  await p.getByTestId("sdk-backend").selectOption("ssh");
  await p.getByTestId("sdk-manager").selectOption("mgr-core-ssh");
  await p.getByTestId("sdk-ssh-host").fill("build-07.example.invalid");
  await p.getByTestId("sdk-ssh-credential").fill("vault/atlas/ssh");
  await p.getByTestId("sdk-ssh-trust").fill("trust/atlas/hosts");
  await p.getByTestId("need-diff").check();
  assert.equal(await p.getByTestId("dispatch").isDisabled(), true);
  await p.getByTestId("need-diff").uncheck();
  await p.getByTestId("sdk-advanced").click();
  await p.getByTestId("scenario").selectOption("disconnect");
  await p.getByTestId("dispatch").click();
  await p.getByText("待核对", { exact: true }).waitFor();
  await p.getByTestId("diagnostics-toggle").click();
  assert.match(await p.getByTestId("lease-state").innerText(), /仍占用/);
  for (let i = 0; i < 12 && !(await p.getByTestId("trace-exit-source").isVisible()); i++)
    await p.getByTestId("ssh-next-check").click();
  assert.match(await p.getByTestId("trace-exit-source").innerText(), /退出 1.*平台判定/);
  assert.equal(await p.getByTestId("ssh-check-history").locator("tbody tr").count(), 5);
  assert.equal(await p.getByTestId("ssh-remote-exit").innerText(), "未知");
  await p.getByText("失败", { exact: true }).waitFor();
  await p.getByText("部分证据不可用", { exact: true }).first().waitFor();
  await p.getByTestId("missing-workspace").waitFor();
  await p.getByTestId("missing-egress").waitFor();
  assert.equal(await p.getByTestId("file-diff").count(), 0);
  assert.match(await p.getByTestId("lease-state").innerText(), /已释放/);
  await p.getByTestId("ssh-late-original").click();
  await p.getByTestId("ssh-late-result").waitFor();
  assert.match(await p.getByTestId("ssh-late-result").innerText(), /远端退出码/);
  assert.equal(await p.getByTestId("behavior-exit").innerText(), "1");
  assert.equal(await p.getByTestId("ssh-remote-exit").innerText(), "未知");
  const sshDetail = p.url();
  await p.getByTestId("trace-session-operations").click();
  assert.equal(await p.getByTestId("timeline-policy-failed").innerText(), "1");
  assert.equal(await p.getByTestId("timeline-failed").innerText(), "0");
  assert.match(await p.getByTestId("timeline-events").innerText(), /结案后收到原 SSH 回执/);
  await p.goto(sshDetail);
  await p.getByTestId("ssh-late-result").waitFor();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByTestId("locale").click();
  await p.getByTestId("theme").click();
  assert.ok(
    await p.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  );
  assert.equal(
    await p
      .getByTestId("ssh-check-history")
      .locator("tbody tr")
      .last()
      .locator("td")
      .last()
      .getAttribute("data-label"),
    "Outcome",
  );
});
test("mobile, project scope, all management views, themes and languages work offline", async (t) => {
  const p = await open(t, 390);
  await p.getByTestId("locale").click();
  await p.getByTestId("theme").click();
  await p.getByRole("heading", { name: "Operations overview" }).waitFor();
  assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(await p.locator(".sb-top-actions select").count(), 0);
  assert.equal(await p.getByRole("combobox", { name: "Overview scope" }).count(), 0);
  for (const [tab, title] of [
    ["sdk", "SDK integration"],
    ["overview", "Operations overview"],
    ["projects", "Projects"],
    ["managers", "Resource managers"],
    ["instances", "Sandbox instances"],
    ["templates", "Templates & snapshots"],
    ["traces", "Execution observability"],
  ]) {
    await p.getByRole("button", { name: "Open navigation" }).click();
    await p.getByTestId("nav-" + tab).click();
    await p.getByRole("heading", { name: title, level: 1 }).waitFor();
    if (tab === "managers") {
      assert.equal(await p.getByTestId("manager-group-filter").inputValue(), "");
      await p.getByTestId("manager-group-filter").selectOption("lab");
    }
    assert.ok(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      tab + " overflows the viewport",
    );
  }
  await p.getByRole("button", { name: "Open navigation" }).click();
  await p.getByTestId("nav-managers").click();
  assert.equal(await p.getByTestId("manager-group-filter").inputValue(), "lab");
  await rowCount(p, 2);
  assert.doesNotMatch(await p.locator("tbody").innerText(), /core/i);
  await p.getByTestId("manager-nodes-mgr-lab-docker").click();
  await p.getByTestId("manager-node-res-lab-docker-01").click();
  await p.getByTestId("manager-node-detail").waitFor();
});

test("project directory, editable quotas, credential lifecycle and type tabs change actual admission", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-projects").click();
  await p.getByTestId("new-project").click();
  await p.getByTestId("project-name").fill("QA team");
  await p.getByTestId("project-slug").fill("qa-team");
  await p.getByTestId("project-save").click();
  await p.getByRole("heading", { name: "QA team", level: 1 }).waitFor();
  await p.getByTestId("project-tab-keys").click();
  assert.match(await p.locator("tbody").innerText(), /key-qa-team-01/);
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("sdk-project").selectOption("qa-team");
  assert.ok(await p.getByTestId("dispatch").isDisabled());
  await p.getByTestId("nav-projects").click();
  await p.getByTestId("configure-qa-team").click();
  await p.getByTestId("allow-mgr-core-docker").check();
  await p.getByTestId("default-image").fill("registry.example.invalid/qa:2");
  await p.getByTestId("default-ttl").fill("17");
  await p.getByTestId("save-execution").click();
  await p.getByTestId("nav-sdk").click();
  assert.ok(await p.getByTestId("dispatch").isEnabled());
  await p.getByRole("button", { name: "管理凭据" }).click();
  await p.getByRole("button", { name: "吊销", exact: true }).click();
  await p.getByRole("button", { name: "确认吊销" }).click();
  await p.getByTestId("nav-sdk").click();
  await p.getByText("项目凭据不可用", { exact: true }).waitFor();
  assert.ok(await p.getByTestId("dispatch").isDisabled());
  await p.getByRole("button", { name: "管理凭据" }).click();
  await p.getByRole("textbox", { name: "新凭据名称" }).fill("ci");
  await p.getByRole("button", { name: "签发模拟凭据" }).click();
  await p.getByTestId("nav-sdk").click();
  assert.ok(await p.getByTestId("dispatch").isEnabled());
  await p.getByTestId("nav-projects").click();
  await p.getByTestId("open-project-qa-team").click();
  await p.getByRole("button", { name: "编辑项目" }).click();
  await p.getByRole("dialog").getByRole("spinbutton", { name: "CPU (vCPU)", exact: true }).fill("1");
  await p.getByTestId("project-save").click();
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("sdk-spec-mode").selectOption("override");
  await p.getByTestId("request-cpu").fill("2");
  await p.getByText("超出项目资源配额或当前占用", { exact: true }).waitFor();
  assert.ok(await p.getByTestId("dispatch").isDisabled());
  await p.getByTestId("request-cpu").fill("1");
  assert.ok(await p.getByTestId("dispatch").isEnabled());
  await p.reload();
  assert.equal(await p.getByTestId("sdk-project").inputValue(), "qa-team");
  await p.getByTestId("sdk-spec-mode").selectOption("override");
  assert.equal(await p.getByTestId("sdk-image").inputValue(), "registry.example.invalid/qa:2");
  assert.equal(await p.getByTestId("sdk-ttl").inputValue(), "17");
});
test("template → persistent instance → SDK file write → trace → snapshot clone → network policy and lifecycle", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-templates").click();
  await p.getByTestId("templates-project").selectOption("atlas-search");
  await p.getByRole("button", { name: /python-workbench.*python:3/ }).click();
  await p.getByRole("button", { name: "从此版本创建" }).click();
  await p.getByTestId("box-name").fill("review-workbench");
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "review-workbench", level: 1 }).waitFor();
  await p.getByTestId("box-tab-workspace").click();
  assert.equal(
    await p.getByTestId("workspace-preview").locator("input,textarea,[contenteditable=true]").count(),
    0,
  );
  assert.equal(await p.getByTestId("edit-note").count(), 0);
  await p.getByTestId("box-sdk").click();
  await p.getByTestId("sdk-task").selectOption("write");
  await p.getByTestId("sdk-note").fill("verified workspace note");
  await p.getByTestId("lang-Go").click();
  assert.match(await p.getByTestId("sdk-code").innerText(), /WriteText.*notes.md/);
  await p.getByTestId("dispatch").click();
  await p.getByText("已齐全", { exact: true }).waitFor();
  assert.match(await p.getByTestId("file-diff").innerText(), /verified workspace note/);
  await p.getByTestId("evidence-filter-file").click();
  assert.equal(await p.getByTestId("event-command").count(), 0);
  await p.getByTestId("trace-instance").click();
  await p.getByTestId("box-tab-snapshots").click();
  await p.getByTestId("capture").click();
  await p.getByTestId("snapshot-name").fill("validated-note");
  await p.getByTestId("confirm-box-action").click();
  await p.getByRole("button", { name: "恢复为新实例" }).click();
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "validated-note-restored", level: 1 }).waitFor();
  await p.getByTestId("box-tab-workspace").click();
  assert.equal(await p.getByTestId("workspace-note").innerText(), "verified workspace note");
  await p.getByTestId("box-tab-network").click();
  await p.getByRole("button", { name: "编辑网络设置" }).click();
  await p.getByTestId("egress-mode").selectOption("deny");
  await p.getByTestId("service-ports").fill("9090");
  await p.getByTestId("save-network").click();
  await p.getByText("9090/TCP").waitFor();
  await p.getByTestId("box-sdk").click();
  await p.getByTestId("sdk-task").selectOption("probe");
  await p.getByTestId("dispatch").click();
  await p.getByTestId("evidence-decision").filter({ hasText: "拒绝连接" }).waitFor();
  assert.equal(await p.getByTestId("evidence-host").innerText(), "fixtures.example.invalid:443");
  await p.getByText("失败", { exact: true }).waitFor();
  await p.getByTestId("trace-instance").click();
  await p.getByTestId("pause-box").click();
  await p.getByTestId("resume-box").click();
  await p.getByRole("button", { name: "续租", exact: true }).click();
  await p.getByTestId("confirm-box-action").click();
  await p.getByTestId("box-tab-activity").click();
  await p.getByText("延长租期", { exact: true }).waitFor();
  await p.getByTestId("box-tab-summary").click();
  await p.getByRole("button", { name: "终止实例" }).click();
  await p.getByTestId("confirm-box-action").click();
  await p.getByText("已终止", { exact: true }).waitFor();
  assert.ok(await p.getByTestId("box-sdk").isDisabled());
});

test("session drill-down preserves resource filters and separates failed execution from missing evidence", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-traces").click();
  await p.getByTestId("observe-tab-sessions").click();
  await p.getByRole("button", { name: "夹具核验", exact: true }).click();
  await p.getByTestId("timeline-operations").click();
  await p.getByTestId("observe-tab-operations").and(p.locator('[aria-selected="true"]')).waitFor();
  await rowCount(p, 2);
  await p.getByRole("combobox", { name: "追踪状态" }).selectOption("gap");
  await rowCount(p, 1);
  await p.locator("tbody .sb-run-link").click();
  await p.getByText("序列缺口", { exact: true }).waitFor();
  await p.getByRole("button", { name: "执行列表", exact: true }).click();
  await rowCount(p, 1);
});

test("published template revisions remain addressable from earlier persistent instances", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-templates").click();
  await p.getByTestId("templates-project").selectOption("atlas-search");
  await p.getByRole("button", { name: /python-workbench.*python:3/ }).click();
  await p.getByRole("button", { name: "发布新版本" }).click();
  await p.getByTestId("template-image").fill("registry.invalid/python:stable-v2");
  await p.getByTestId("publish-template").click();
  await p.getByRole("dialog").getByRole("heading", { name: "python-workbench · v2" }).waitFor();
  await p.keyboard.press("Escape");
  await p.getByTestId("nav-instances").click();
  await p.getByRole("button", { name: /parser-workbench.*box-/ }).click();
  await p.getByRole("button", { name: "python-workbench · v1", exact: true }).click();
  await p.getByRole("dialog").getByRole("heading", { name: "python-workbench · v1" }).waitFor();
  await p.getByRole("dialog").getByText("python:3.12-slim", { exact: true }).waitFor();
});

test("new manager group → verify provider → auto-reported workers → project defaults → SDK instance; disable blocks further creation", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-managers").click();
  await p.getByTestId("new-manager-group").click();
  await p.getByTestId("group-name").fill("Delivery");
  await p.getByTestId("group-save").click();
  await rowCount(p, 0);
  await p.getByTestId("new-manager").click();
  await p.getByTestId("manager-kind").selectOption("kubernetes");
  await p.getByTestId("manager-name").fill("Delivery Kubernetes");
  await p.getByTestId("manager-endpoint").fill("https://delivery.example.invalid:6443");
  await p.getByTestId("manager-credential").fill("vault/delivery/kubeconfig");
  await p.getByTestId("manager-scope").fill("runners");
  await p.getByTestId("gvisor-handler").fill("runsc");
  await p.getByTestId("kata-handler").fill("kata-qemu");
  await p.getByTestId("manager-warm-pool").fill("team-warm");
  await p.getByTestId("manager-save").click();
  await p.getByTestId("manager-verify").waitFor();
  const id = p.url().split("#managers/")[1].split("?")[0];
  await p.getByTestId("manager-outcome").selectOption("forbidden");
  await p.getByTestId("manager-verify").click();
  assert.match(await p.getByTestId("manager-health").innerText(), /验证失败/);
  await p.getByTestId("manager-outcome").selectOption("noKata");
  await p.getByTestId("manager-verify").click();
  await p.getByTestId("manager-tab-nodes").click();
  assert.equal(await p.locator('[data-testid^="manager-node-node-"]').count(), 2);
  await p.getByTestId("manager-sync").click();
  assert.equal(await p.locator('[data-testid^="manager-node-node-"]').count(), 2);
  await p.getByTestId("nav-projects").click();
  await p.getByTestId("configure-atlas-search").click();
  await p.getByTestId("allow-" + id).check();
  await p.getByTestId("default-manager").selectOption(id);
  await p.getByTestId("default-runtime").selectOption("gvisor");
  await p.getByTestId("save-execution").click();
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("sdk-spec-mode").selectOption("override");
  await p.getByTestId("sdk-backend").selectOption("kata");
  await p.getByTestId("sdk-manager").selectOption(id);
  assert.ok(await p.getByTestId("dispatch").isDisabled());
  await p.getByTestId("sdk-backend").selectOption("gvisor");
  await p.getByTestId("sdk-manager").selectOption(id);
  await p.getByTestId("dispatch").click();
  await p.getByTestId("diagnostics-toggle").click();
  await p.getByTestId("trace-external-id").waitFor();
  assert.match(await p.getByTestId("trace-external-id").innerText(), /^pod\/runners\//);
  await p.getByText("team-warm", { exact: true }).waitFor();
  await p.getByTestId("trace-resource").click();
  await p.getByTestId("manager-node-detail").waitFor();
  await p.getByTestId("manager-tab-connection").click();
  await p.getByTestId("manager-disable").click();
  await p.getByTestId("nav-sdk").click();
  assert.ok(await p.getByTestId("dispatch").isDisabled());
});

test("SDK label arrays round trip into separate operation/session columns, title fallback and scope-aware filters", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("session").fill("s-ui-labels");
  await p.getByTestId("sdk-advanced").click();
  await p.getByTestId("edit-labels").click();
  async function add(scope, n, k, v) {
    await p.getByTestId("add-" + scope + "-label").click();
    await p.getByTestId(scope + "-key-" + n).fill(k);
    await p.getByTestId(scope + "-value-" + n).fill(v);
  }
  await add("session", 0, "title", "UI 验收");
  await add("session", 1, "team", "platform");
  await add("call", 0, "title", "Invocation title");
  await add("call", 1, "stage", "verify");
  await p.getByTestId("apply-labels").click();
  for (const lang of ["Go", "Rust", "Node.js", "Python"]) {
    await p.getByTestId("lang-" + lang).click();
    assert.match(await p.getByTestId("sdk-code").innerText(), /UI 验收/);
    assert.match(await p.getByTestId("sdk-code").innerText(), /Invocation title/);
  }
  await p.getByTestId("dispatch").click();
  await p.getByRole("heading", { name: "读取工作区清单", level: 1 }).waitFor();
  await p.getByTestId("nav-traces").click();
  await p.getByTestId("filter-session-title").fill("验收");
  await rowCount(p, 1);
  const cells = p.locator("tbody tr").first().locator("td");
  assert.equal(await cells.nth(0).innerText(), "读取工作区清单");
  assert.equal(await cells.nth(1).innerText(), "s-ui-labels");
  await p.getByTestId("filter-session-label").selectOption(JSON.stringify(["team", "platform"]));
  await p.getByTestId("filter-call-label").selectOption(JSON.stringify(["stage", "verify"]));
  await rowCount(p, 1);
  await p.getByTestId("filter-call-label").selectOption(JSON.stringify(["stage", "sync"]));
  await rowCount(p, 0);
  await p.getByRole("button", { name: "清除 调用标签 stage=sync" }).click();
  await p.getByTestId("observe-tab-sessions").click();
  await rowCount(p, 1);
  await p.getByRole("button", { name: "UI 验收", exact: true }).waitFor();
  assert.match(await p.locator("tbody").innerText(), /s-ui-labels/);
  await p.getByTestId("nav-traces").click();
  await p.getByTestId("observe-tab-sessions").click();
  await p.getByTestId("filter-session-title").fill("sess-b813");
  await rowCount(p, 1);
  await p.getByRole("button", { name: "sess-b813e2", exact: true }).waitFor();
  await p.getByTestId("nav-sdk").click();
  await p.getByTestId("session").fill("s-ui-second");
  await p.getByTestId("sdk-task").selectOption("inspect");
  await p.getByTestId("sdk-advanced").click();
  await p.getByTestId("edit-labels").click();
  await add("session", 0, "title", "UI 验收");
  await p.getByTestId("apply-labels").click();
  await p.getByTestId("dispatch").click();
  await p.getByRole("heading", { name: "读取工作区清单", level: 1 }).waitFor();
  await p.getByTestId("nav-traces").click();
  await p.getByTestId("observe-tab-sessions").click();
  await p.getByTestId("filter-session-title").fill("UI 验收");
  await rowCount(p, 2);
  const second = p.locator("tbody tr").filter({ hasText: "s-ui-second" });
  await second.getByRole("button", { name: "UI 验收", exact: true }).click();
  await p.getByTestId("timeline-operations").click();
  await rowCount(p, 1);
  assert.equal(await p.locator("tbody tr td").nth(1).innerText(), "s-ui-second");
});

test("project filters belong to their own lists across navigation and reload; SDK receipts and dispatch can use different projects", async (t) => {
  const p = await open(t);
  await p.evaluate(() => localStorage.setItem("agent-sandbox-demo-v1:project", "release-qa"));
  await p.getByTestId("nav-instances").click();
  assert.equal(await p.locator(".sb-top-actions select").count(), 0);
  assert.equal(await p.getByTestId("instances-project").inputValue(), "");
  await p.getByTestId("instances-project").selectOption("agent-lab");
  await rowCount(p, 1);
  assert.match(await p.locator("tbody").innerText(), /Agent Lab/);
  await p.getByTestId("nav-templates").click();
  assert.equal(await p.getByTestId("templates-project").inputValue(), "");
  const family = p.locator("tbody tr").filter({ hasText: "python-workbench" });
  assert.equal(await family.count(), 3);
  await p.getByTestId("templates-project").selectOption("release-qa");
  await rowCount(p, 1);
  await p.getByTestId("catalog-tab-snapshots").click();
  await rowCount(p, 0);
  assert.equal(await p.getByTestId("templates-project").inputValue(), "release-qa");
  await p.reload();
  await p.getByTestId("nav-instances").click();
  assert.equal(await p.getByTestId("instances-project").inputValue(), "agent-lab");
  await p.getByTestId("nav-templates").click();
  assert.equal(await p.getByTestId("templates-project").inputValue(), "release-qa");
  await p.getByTestId("nav-managers").click();
  await p.getByTestId("manager-group-filter").selectOption("");
  await p.getByTestId("managers-project").selectOption("agent-lab");
  await rowCount(p, 3);
  assert.ok((await p.locator("tbody tr").allTextContents()).every((row) => row.includes("Agent Lab")));
  await p.getByTestId("nav-projects").click();
  await p.getByTestId("projects-project").selectOption("atlas-search");
  await rowCount(p, 1);
  await p.getByTestId("nav-sdk").click();
  assert.equal(await p.getByTestId("sdk-project").inputValue(), "atlas-search");
  await p.getByTestId("sdk-project").selectOption("agent-lab");
  await p.getByTestId("sdk-tab-receipts").click();
  assert.equal(await p.getByTestId("receipts-project").inputValue(), "");
  await p.getByTestId("receipts-project").selectOption("atlas-search");
  const receipts = p.locator("main .cp-activity");
  assert.equal(await receipts.count(), 6);
  assert.equal(await p.locator('[data-testid^="sdk-retry-"]').count(), 5);
  assert.equal(await receipts.filter({ hasText: "未执行 · 准入拒绝" }).count(), 1);
  assert.ok((await receipts.allTextContents()).every((x) => x.includes("Atlas Search")));
  await p.getByTestId("sdk-tab-dispatch").click();
  assert.equal(await p.getByTestId("sdk-project").inputValue(), "agent-lab");
  await p.getByTestId("sdk-tab-receipts").click();
  await receipts.first().click();
  assert.match(await p.getByTestId("trace-owner").innerText(), /Atlas Search/);
  await p.getByTestId("nav-traces").click();
  assert.equal(await p.getByTestId("traces-project").inputValue(), "");
});

test("publishing in All or in another filtered project binds only the explicit template owner, and preserves the originating list", async (t) => {
  const p = await open(t);
  await p.getByTestId("nav-templates").click();
  await p.getByTestId("new-template").click();
  assert.equal(await p.getByTestId("template-project").inputValue(), "");
  assert.ok(await p.getByTestId("publish-template").isDisabled());
  await p.getByTestId("template-project").selectOption("agent-lab");
  await p.getByTestId("template-name").fill("lab-asset-qa");
  await p.getByTestId("publish-template").click();
  const dialog = p.getByRole("dialog");
  await dialog.getByRole("heading", { name: "lab-asset-qa · v1" }).waitFor();
  await dialog.getByText("Agent Lab", { exact: true }).waitFor();
  await p.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await p.getByTestId("templates-project").inputValue(), "");
  await p.getByTestId("templates-project").selectOption("atlas-search");
  assert.equal(await p.locator("tbody tr").filter({ hasText: "lab-asset-qa" }).count(), 0);
  await p.getByTestId("new-template").click();
  assert.equal(await p.getByTestId("template-project").inputValue(), "atlas-search");
  await p.getByTestId("template-project").selectOption("agent-lab");
  await p.getByTestId("template-name").fill("other-owner-asset");
  await p.getByTestId("publish-template").click();
  await dialog.getByRole("heading", { name: "other-owner-asset · v1" }).waitFor();
  await dialog.getByText("Agent Lab", { exact: true }).waitFor();
  await p.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await p.getByTestId("templates-project").inputValue(), "atlas-search");
  await p.getByTestId("templates-project").selectOption("agent-lab");
  const asset = p.locator("tbody tr").filter({ hasText: "lab-asset-qa" });
  await asset.getByRole("button", { name: "创建实例", exact: true }).click();
  assert.equal(await p.getByTestId("box-project-locked").innerText(), "Agent Lab");
});
