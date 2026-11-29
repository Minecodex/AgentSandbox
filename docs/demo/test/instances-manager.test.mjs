import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { projectDefaults, saveProject } from "../src/control.ts";
import { initialStore } from "../src/fixtures.ts";
import { saveExecutionConfig } from "../src/infrastructure.ts";

const file = new URL("../index.html", import.meta.url).href;
const key = "agent-sandbox-demo-v1:manager-state";
const project = "inline-review";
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
  browser = await chromium.launch({
    executablePath,
    args: ["--disable-background-networking", "--disable-sync"],
  });
});
after(async () => browser?.close());

async function openProject(t, initialScope = project) {
  const seed = initialStore();
  const team = projectDefaults(project, seed.clock);
  const created = saveProject(seed, { ...team, name: "Inline review" }, false);
  assert.equal(created.error, undefined);
  const configured = saveExecutionConfig(
    created.store,
    project,
    ["mgr-core-docker", "mgr-core-ssh", "mgr-core-local"],
    {
      ...team.defaults,
      managerId: "mgr-core-docker",
      sshHost: "build-a.example.invalid",
      sshCredentialRef: "vault/inline/identity",
      sshTrustRef: "trust/inline/hosts",
    },
  );
  assert.equal(configured.error, undefined);
  assert.equal(configured.store.templates.filter((v) => v.project === project).length, 0);
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  t.after(() => ctx.close());
  const page = await ctx.newPage(),
    faults = [];
  t.after(() => assert.deepEqual(faults, []));
  page.setDefaultTimeout(8500);
  page.on("pageerror", (e) => faults.push(e.message));
  await page.route(/^https?:\/\//, (route) => {
    faults.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(
    ({ key, store }) => {
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(store));
    },
    { key, store: configured.store },
  );
  await page.goto(file + "#instances" + (initialScope ? "?project=" + initialScope : ""));
  await page.getByTestId("new-box").waitFor();
  return page;
}
const readStore = (p) => p.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), key);

test("selecting SSH preserves the configured manager until a connector is explicitly chosen", async (t) => {
  const p = await openProject(t);
  const ui = (id) => p.getByTestId(id);
  await ui("attach-box").click();
  await ui("box-backend").selectOption("ssh");
  await ui("box-name").fill("explicit-connector");
  assert.equal(await ui("box-manager").inputValue(), "mgr-core-docker");
  assert.ok(await ui("box-create").isDisabled());
  assert.match(await ui("box-admission").innerText(), /不支持请求的运行类型/);
  await ui("box-manager").selectOption("mgr-core-ssh");
  assert.ok(await ui("box-create").isEnabled());
});

test("a runtime-only SDK link preserves Windows and fails on the configured Docker manager", async (t) => {
  const p = await openProject(t);
  const ui = (id) => p.getByTestId(id);
  await p.goto(file + "#sdk?project=atlas-search&workflow=background-service&runtime=windows");
  await ui("sdk-task").waitFor();
  const runtime = await ui("sdk-backend").count()
    ? await ui("sdk-backend").inputValue()
    : await p.locator(".sb-project-binding span").innerText();
  assert.equal(runtime, "windows");
  assert.equal(await ui("sdk-manager").inputValue(), "mgr-core-docker");
  assert.ok(await ui("dispatch").isDisabled());
  assert.match(await ui("sdk-preflight").innerText(), /不支持请求的运行类型/);
  await ui("locale").click();
  assert.match(await ui("sdk-manager-unavailable").innerText(), /does not support the requested runtime/);
});

test("an inline workspace inherits networking and exposes an explicit egress deny", async (t) => {
  const p = await openProject(t);
  await p.getByTestId("new-box").click();
  assert.equal(await p.getByTestId("box-network-mode").inputValue(), "inherit");
  await p.getByTestId("box-name").fill("network-policy-workspace");
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "network-policy-workspace", level: 1 }).waitFor();
  await p.getByTestId("box-tab-network").click();
  await p.getByText("继承目标环境", { exact: true }).waitFor();
  await p.getByRole("button", { name: "编辑网络设置" }).click();
  await p.getByTestId("egress-mode").selectOption("deny");
  await p.getByTestId("save-network").click();
  await p.getByText("拒绝出站", { exact: true }).waitFor();
  const box = (await readStore(p)).instances.find((i) => i.name === "network-policy-workspace");
  assert.deepEqual(box.network, { mode: "deny" });
});

test("empty-template project creates an inline image, traces its backend ID and restores its own workspace", async (t) => {
  const p = await openProject(t);
  await p.getByTestId("new-box").click();
  await p.getByTestId("box-source-template").click();
  assert.equal(await p.getByTestId("box-template").inputValue(), "");
  assert.ok(await p.getByTestId("box-create").isDisabled());
  await p.getByTestId("box-source-image").click();
  await p.getByTestId("box-name").fill("inline-builder");
  await p.getByTestId("box-image").fill("registry.example.invalid/tools:v7");
  await p.getByTestId("box-cpu").fill("2");
  await p.getByTestId("box-memory").fill("3");
  await p.getByTestId("box-disk").fill("8");
  await p.getByTestId("box-ttl").fill("37");
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "inline-builder", level: 1 }).waitFor();
  const state = await readStore(p);
  const original = state.instances.find((v) => v.name === "inline-builder" && v.project === project);
  assert.equal(original.origin, "created");
  assert.equal(original.templateId, "");
  assert.equal(original.managerId, "mgr-core-docker");
  assert.deepEqual(original.size, { cpu: 2, memory: 3, disk: 8 });
  assert.equal(original.expires - original.created, 37 * 60_000);
  assert.equal(await p.getByTestId("box-external-id").innerText(), original.externalId);
  await p.getByTestId("box-tab-workspace").click();
  assert.equal(await p.getByTestId("edit-note").count(), 0);
  await p.goto(file + "#sdk?" + new URLSearchParams({ project, instance: original.id, task: "write" }));
  await p.getByTestId("sdk-note").fill("restore this inline workspace");
  await p.getByTestId("dispatch").click();
  await p.getByRole("heading", { name: "编辑工作区文件", level: 1 }).waitFor();
  await p.getByTestId("diagnostics-toggle").click();
  assert.equal(await p.getByTestId("trace-external-id").innerText(), original.externalId);
  await p.getByText("已齐全", { exact: true }).waitFor();
  await p.getByTestId("trace-instance").click();
  await p.getByTestId("box-tab-snapshots").click();
  await p.getByTestId("capture").click();
  await p.getByTestId("snapshot-name").fill("inline-checkpoint");
  await p.getByTestId("confirm-box-action").click();
  await p.getByRole("button", { name: "恢复为新实例", exact: true }).click();
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "inline-checkpoint-restored", level: 1 }).waitFor();
  const clone = (await readStore(p)).instances.find((v) => v.name === "inline-checkpoint-restored");
  assert.notEqual(clone.externalId, original.externalId);
  assert.deepEqual([clone.templateId, clone.image, clone.size], ["", original.image, original.size]);
  await p.getByTestId("box-tab-workspace").click();
  assert.equal(await p.getByTestId("workspace-note").innerText(), "restore this inline workspace");
  await p.getByRole("button", { name: clone.resourceName, exact: true }).click();
  const [path, qs] = new URL(p.url()).hash.split("?");
  assert.equal(path, "#managers/" + clone.managerId);
  assert.equal(new URLSearchParams(qs).get("node"), clone.resourceId);
  assert.equal(new URLSearchParams(qs).get("tab"), "nodes");
});

test("disconnecting an SSH attachment releases project access and allows a new connection to the same host", async (t) => {
  const p = await openProject(t),
    target = "builder.example.invalid:2222";
  const baseline = await readStore(p);
  async function connect(name) {
    await p.getByTestId("attach-box").click();
    await p.getByTestId("box-backend").selectOption("ssh");
    await p.getByTestId("box-manager").selectOption("mgr-core-ssh");
    assert.equal(await p.getByTestId("box-ssh-host").inputValue(), "build-a.example.invalid");
    assert.equal(await p.getByTestId("box-ssh-identity").inputValue(), "vault/inline/identity");
    await p.getByTestId("box-name").fill(name);
    await p.getByTestId("box-ssh-host").fill(target);
    assert.equal(await p.getByTestId("box-image").count(), 0);
    assert.equal(await p.getByTestId("box-cpu").count(), 0);
    await p.getByTestId("box-create").click();
    await p.getByRole("heading", { name, level: 1 }).waitFor();
  }
  await connect("first-connection");
  const original = (await readStore(p)).instances.find((v) => v.name === "first-connection");
  assert.equal(original.origin, "attached");
  assert.match(original.externalId, /builder\.example\.invalid:2222/);
  assert.equal(await p.getByTestId("terminate-box").count(), 0);
  assert.equal(await p.getByTestId("pause-box").count(), 0);
  assert.equal(await p.getByTestId("box-tab-network").count(), 0);
  await p.getByTestId("detach-box").click();
  await p.getByTestId("confirm-box-action").click();
  await p.getByText("已断开", { exact: true }).waitFor();
  assert.ok(await p.getByTestId("box-sdk").isDisabled());
  await p.getByRole("button", { name: "返回实例列表" }).click();
  await connect("next-connection");
  const state = await readStore(p);
  const first = state.instances.find((i) => i.id === original.id);
  const next = state.instances.find((i) => i.name === "next-connection");
  assert.equal(first.history.at(-1).action, "detach");
  assert.equal(first.phase, "terminated");
  assert.deepEqual(first.size, { cpu: 0, memory: 0, disk: 0 });
  assert.notEqual(next.id, first.id);
  assert.equal(next.externalId, first.externalId);
  assert.equal(next.phase, "running");
  assert.equal(state.managers.find((m) => m.id === original.managerId).state, "verified");
  assert.deepEqual(
    state.resources.map((r) => r.id),
    baseline.resources.map((r) => r.id),
  );
});

test("all instances show their owner and keep the list page when inspecting another project", async (t) => {
  const p = await openProject(t, "");
  assert.equal(await p.getByTestId("instances-project").inputValue(), "");
  await p.getByRole("columnheader", { name: "所属项目" }).waitFor();
  assert.match(await p.locator("tbody").innerText(), /Atlas Search/);
  assert.match(await p.locator("tbody").innerText(), /Agent Lab/);
  await p.getByRole("combobox", { name: "每页数量" }).selectOption("5");
  await p.getByRole("button", { name: "下一页", exact: true }).click();
  const beforePage = await p.locator("tbody .sb-node").allTextContents();
  assert.ok(beforePage.length > 0);
  await p.locator("tbody .sb-node").first().click();
  assert.equal(new URLSearchParams(p.url().split("?")[1]).has("project"), false);
  if (await p.getByRole("dialog").count()) {
    await p.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  } else {
    await p.getByRole("button", { name: "返回实例列表", exact: true }).click();
  }
  await p.getByTestId("instances-project").waitFor();
  assert.equal(await p.getByTestId("instances-project").inputValue(), "");
  assert.equal(new URLSearchParams(p.url().split("?")[1]).get("page"), "2");
  assert.deepEqual(await p.locator("tbody .sb-node").allTextContents(), beforePage);

  await p.getByTestId("instances-project").selectOption("agent-lab");
  await p.locator("tbody .sb-node").first().waitFor();
  const owners = await p.locator("tbody tr td:nth-child(2)").allTextContents();
  assert.ok(owners.length > 0 && owners.every((x) => x === "Agent Lab"));
  assert.equal(await p.getByRole("button", { name: "上一页", exact: true }).isDisabled(), true);
  await p.getByTestId("instances-project").selectOption("");
  await p.getByTestId("instance-manager").selectOption("mgr-lab-docker");
  await p.locator("tbody .sb-node").first().click();
  await p.getByTestId("job-trace").click();
  await p.getByTestId("trace-instance").waitFor();
  assert.equal(new URLSearchParams(p.url().split("?")[1]).get("project"), "agent-lab");
});

test("creating from All requires a target project and discards previous project credentials on change", async (t) => {
  const p = await openProject(t, "");
  await p.getByTestId("attach-box").click();
  assert.equal(await p.getByTestId("box-project").inputValue(), "");
  assert.equal(await p.getByTestId("box-manager").count(), 0);
  assert.ok(await p.getByTestId("box-create").isDisabled());
  await p.getByTestId("box-project").selectOption("atlas-search");
  await p.getByTestId("box-backend").selectOption("ssh");
  await p.getByTestId("box-ssh-host").fill("previous-project.invalid");
  await p.getByTestId("box-ssh-identity").fill("vault/previous/key");
  await p.getByTestId("box-ssh-trust").fill("trust/previous/hosts");
  await p.getByTestId("box-name").fill("old-draft");
  await p.getByTestId("box-project").selectOption(project);
  assert.equal(await p.getByTestId("box-name").inputValue(), "");
  assert.equal(await p.getByTestId("box-ssh-host").inputValue(), "build-a.example.invalid");
  assert.equal(await p.getByTestId("box-ssh-identity").inputValue(), "vault/inline/identity");
  await p.getByTestId("box-manager").selectOption("mgr-core-ssh");
  assert.equal(await p.getByTestId("box-ssh-trust").inputValue(), "trust/inline/hosts");
  await p.getByTestId("box-name").fill("owned-connection");
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "owned-connection", level: 1 }).waitFor();
  const row = (await readStore(p)).instances.find((i) => i.name === "owned-connection");
  assert.equal(row.project, project);
  assert.equal(row.connection.host, "build-a.example.invalid");
  await p.getByTestId("box-tab-activity").click();
  await p.getByRole("button", { name: "返回实例列表", exact: true }).click();
  assert.equal(await p.getByTestId("instances-project").inputValue(), "");
  assert.equal(
    await p
      .getByTestId("box-" + row.id)
      .locator("xpath=ancestor::tr")
      .locator("td")
      .nth(1)
      .innerText(),
    "Inline review",
  );
  await p.getByTestId("instances-project").selectOption(project);
  await p.getByTestId("new-box").click();
  assert.equal(await p.getByTestId("box-project").inputValue(), project);
  await p.getByTestId("box-project").selectOption("agent-lab");
  await p.getByTestId("box-name").fill("lab-from-review");
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "lab-from-review", level: 1 }).waitFor();
  assert.equal(
    (await readStore(p)).instances.find((i) => i.name === "lab-from-review").project,
    "agent-lab",
  );
  await p.getByRole("button", { name: "返回实例列表", exact: true }).click();
  assert.equal(await p.getByTestId("instances-project").inputValue(), project);
  assert.equal(await p.locator("tbody tr").filter({ hasText: "lab-from-review" }).count(), 0);
});

test("template and snapshot links pin their actual owner and reject a contradictory project", async (t) => {
  const p = await openProject(t, ""),
    store = await readStore(p);
  const tpl = store.templates.find((v) => v.project === "atlas-search" && v.backend === "docker");
  const snap = store.snapshots.find((v) => v.project === "atlas-search" && v.templateId === tpl.id);
  for (const [param, id] of [
    ["template", tpl.id],
    ["snapshot", snap.id],
  ]) {
    await p.goto(file + "#instances/new?" + param + "=" + id);
    await p.getByTestId("box-project-locked").waitFor();
    assert.equal(await p.getByTestId("box-project-locked").innerText(), "Atlas Search");
    assert.equal(await p.getByTestId("box-project").count(), 0);
    await p.goto(file + "#instances/new?project=" + project + "&" + param + "=" + id);
    await p
      .getByRole("dialog")
      .getByText("找不到与此项目和来源匹配的模板或快照。", { exact: true })
      .waitFor();
    assert.equal(await p.getByTestId("box-create").count(), 0);
  }
  const other = store.instances.find((i) => i.project === "atlas-search");
  await p.goto(file + "#instances/" + other.id + "?project=" + project);
  await p.getByText("当前项目找不到此实例。", { exact: true }).waitFor();
  assert.equal(await p.getByTestId("box-sdk").count(), 0);
});
