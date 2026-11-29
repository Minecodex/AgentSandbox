import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { test } from "node:test";
import {
  connectionDefaults,
  connectionIssue,
  declaredProfiles,
  probeManager,
  saveExecutionConfig,
  saveManager,
} from "../src/infrastructure.ts";
import { initialStore } from "../src/fixtures.ts";
import { createInstance } from "../src/control.ts";
import { defaultRequest, placementIssue, submit } from "../src/model.ts";
import { providerGuidance, providerLaunchIssue, providerPolicy } from "../src/provider-policy.ts";

function lifecycle(kind, extra = {}) {
  return {
    kind,
    clusterId: "core",
    name: "policy-" + kind,
    config: {
      ...connectionDefaults(kind, "opensandbox"),
      endpoint: "https://" + kind + ".example.invalid",
      credentialRef: "vault/test/opensandbox",
      ...extra,
    },
  };
}
function connect(s, input) {
  const saved = saveManager(s, input);
  assert.equal(saved.error, undefined);
  const checked = probeManager(saved.store, saved.id, "success");
  const manager = checked.store.managers.find((m) => m.id === saved.id);
  assert.equal(manager.state, "verified");
  const p = checked.store.projects.find((v) => v.id === "atlas-search");
  const grant = saveExecutionConfig(checked.store, p.id, [...p.managerIds, manager.id], p.defaults);
  assert.equal(grant.error, undefined);
  return { s: grant.store, manager };
}

test("only the OpenSandbox Windows profile enforces documented 2 vCPU, 4 Gi and 64 Gi minima", () => {
  const m = lifecycle("windows"),
    policy = providerPolicy(m);
  assert.equal(connectionIssue(m), null);
  assert.deepEqual(policy.minimum, { cpu: 2, memory: 4, disk: 64 });
  assert.equal(policy.preset.image, "dockurr/windows:latest");
  assert.match(
    providerGuidance(m, (zh) => zh),
    /64 GiB 磁盘/,
  );
  const request = { backend: "windows", image: policy.preset.image, size: policy.preset.size };
  for (const [key, value] of [
    ["cpu", 1.9],
    ["memory", 3.99],
    ["disk", 63.99],
  ]) {
    assert.equal(
      providerLaunchIssue(m, { ...request, size: { ...request.size, [key]: value } }),
      "providerMinimum",
    );
  }
  assert.equal(providerLaunchIssue(m, request), null);
  assert.equal(
    providerLaunchIssue(m, { ...request, instance: "existing", size: { cpu: 1, memory: 1, disk: 1 } }),
    null,
  );
  for (const mode of ["hyperv", "qemu"]) {
    const legacy = { ...m, config: { ...connectionDefaults("windows"), mode } };
    delete legacy.config.adapter;
    assert.equal(providerPolicy(legacy).adapter, "native");
    assert.equal(providerPolicy(legacy).minimum, undefined);
    assert.equal(
      providerLaunchIssue(legacy, { ...request, size: { cpu: 1, memory: 1, disk: 1 } }),
      null,
    );
  }
});
test("one OpenSandbox endpoint advertises one container runtime; native handlers retain partial service", () => {
  for (const kind of ["docker", "kubernetes"]) {
    for (const isolationProfile of ["standard", "gvisor", "kata"]) {
      const endpoint = lifecycle(kind, {
        isolationProfile,
        gvisorHandler: "runsc",
        kataHandler: "kata-qemu",
      });
      assert.equal(connectionIssue(endpoint), null);
      assert.deepEqual(declaredProfiles(endpoint), [
        isolationProfile === "standard" ? kind : isolationProfile,
      ]);
    }
    const native = {
      ...lifecycle(kind),
      config: { ...connectionDefaults(kind), gvisorHandler: "runsc", kataHandler: "kata-qemu" },
    };
    assert.deepEqual(declaredProfiles(native), [kind, "gvisor", "kata"]);
  }
  const k = connect(initialStore(), lifecycle("kubernetes", { isolationProfile: "kata" }));
  const missing = probeManager(k.s, k.manager.id, "runtime").store.managers.find(
    (v) => v.id === k.manager.id,
  );
  assert.equal(missing.state, "failed");
  assert.deepEqual(missing.profiles, []);
  assert.equal(connectionIssue(lifecycle("kubernetes", { warmPoolRef: "pool/x" })), "profile");
  assert.equal(connectionIssue(lifecycle("kubernetes", { isolationProfile: "unexpected" })), "profile");
  assert.equal(connectionIssue(lifecycle("ssh")), "mode");
  assert.equal(connectionIssue(lifecycle("windows", { mode: "hyperv" })), "mode");
  assert.equal(
    connectionIssue(lifecycle("windows", { endpoint: "tcp://host.invalid:2376" })),
    "endpoint",
  );
  assert.equal(connectionIssue(lifecycle("windows", { credentialRef: "" })), "identity");
});
test("fast-sandbox golden template carries its own ID and fixed CPU, memory, disk", () => {
  const m = lifecycle("firecracker", {
    scope: "tools-golden-v3",
    fixedShape: { cpu: 2, memory: 3, disk: 12 },
  });
  assert.equal(connectionIssue(m), null);
  assert.deepEqual(providerPolicy(m).preset, { image: m.config.scope, size: m.config.fixedShape });
  const q = { backend: m.kind, image: m.config.scope, size: { ...m.config.fixedShape } };
  assert.equal(providerLaunchIssue(m, q), null);
  assert.equal(providerLaunchIssue(m, { ...q, image: "python:3.12" }), "providerShape");
  assert.equal(providerLaunchIssue(m, { ...q, size: { ...q.size, cpu: 4 } }), "providerShape");
  assert.equal(connectionIssue(lifecycle("firecracker", { scope: "" })), "scope");
  assert.equal(
    connectionIssue(
      lifecycle("firecracker", { scope: "tools", fixedShape: { cpu: 1, memory: 2, disk: -1 } }),
    ),
    "shape",
  );
  const native = {
    ...m,
    config: { ...connectionDefaults("firecracker"), scope: "native-kernel-rootfs" },
  };
  assert.equal(providerPolicy(native).templateId, undefined);
  assert.equal(
    providerLaunchIssue(native, {
      ...q,
      image: "project/custom-rootfs",
      size: { cpu: 1, memory: 1, disk: 5 },
    }),
    null,
  );
});
test("persistent and SDK creates use the same Windows minima and golden template checks even for pinned nodes", () => {
  const windows = connect(initialStore(), lifecycle("windows"));
  const win = providerPolicy(windows.manager).preset;
  const request = {
    ...defaultRequest("atlas-search"),
    managerId: windows.manager.id,
    backend: "windows",
    image: win.image,
    ttl: 30,
    size: { cpu: 2, memory: 3, disk: 64 },
  };
  assert.equal(placementIssue(windows.s, request), "providerMinimum");
  assert.equal(submit(windows.s, request, "small-windows", 0).run, null);
  assert.equal(
    createInstance(windows.s, { ...request, name: "small-windows" }).error,
    "providerMinimum",
  );
  const team = windows.s.projects.find((p) => p.id === request.project);
  assert.equal(
    saveExecutionConfig(windows.s, team.id, team.managerIds, { ...team.defaults, ...request }).error,
    "providerMinimum",
  );
  const accepted = submit(windows.s, { ...request, size: win.size }, "minimum-windows", 0);
  assert.ok(accepted.run);
  assert.equal(accepted.run.resource.managerId, windows.manager.id);
  const fc = connect(
    initialStore(),
    lifecycle("firecracker", { scope: "fsb-tools", fixedShape: { cpu: 2, memory: 2, disk: 8 } }),
  );
  const node = fc.s.resources.find((r) => r.managerId === fc.manager.id);
  const req = {
    ...defaultRequest("atlas-search"),
    target: node.id,
    managerId: fc.manager.id,
    backend: "firecracker",
    image: "different",
    ttl: 30,
    size: { cpu: 2, memory: 2, disk: 8 },
  };
  assert.equal(placementIssue(fc.s, req), "providerShape");
  assert.equal(createInstance(fc.s, { ...req, name: "wrong-template" }).error, "providerShape");
  assert.equal(submit(fc.s, req, "wrong-template", 0).run, null);
  const ok = createInstance(fc.s, { ...req, image: "fsb-tools", name: "golden" });
  assert.ok(ok.id);
  assert.equal(ok.store.instances.find((i) => i.id === ok.id).image, "fsb-tools");
});

test("manager and instance forms expose one server profile, Windows remediation and immutable golden inputs", async (t) => {
  const windows = connect(
    initialStore(),
    lifecycle("windows", { endpoint: "https://policy-win.example.invalid" }),
  );
  const golden = connect(
    windows.s,
    lifecycle("firecracker", { scope: "golden-demo-v5", fixedShape: { cpu: 2, memory: 3, disk: 12 } }),
  );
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
    args: ["--disable-background-networking", "--disable-sync"],
  });
  t.after(() => browser.close());
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" }),
    faults = [];
  t.after(() => assert.deepEqual(faults, []));
  p.setDefaultTimeout(7500);
  p.on("pageerror", (e) => faults.push(e.message));
  await p.route(/^https?:\/\//, (route) => {
    faults.push(route.request().url());
    return route.abort();
  });
  await p.addInitScript((store) => {
    const key = "agent-sandbox-demo-v1:manager-state";
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(store));
  }, golden.s);
  const entry = new URL("../index.html", import.meta.url).href;
  await p.goto(entry + "#managers");
  await p.getByTestId("new-manager").click();
  await p.getByTestId("manager-name").fill("Isolated server endpoint");
  await p.getByTestId("manager-kind").selectOption("kubernetes");
  await p.getByTestId("manager-adapter").selectOption("opensandbox");
  assert.equal(await p.getByTestId("manager-mode").inputValue(), "lifecycle");
  assert.equal(await p.getByTestId("gvisor-handler").count(), 0);
  await p.getByTestId("manager-isolation").selectOption("kata");
  await p.getByTestId("manager-endpoint").fill("https://kata.example.invalid");
  await p.getByTestId("manager-credential").fill("vault/test/kata");
  await p.getByTestId("manager-save").click();
  await p.getByTestId("manager-verify").click();
  await p.getByTestId("manager-health").getByText("已验证", { exact: true }).waitFor();
  assert.equal(await p.locator(".manager-profiles li").count(), 1);
  assert.match(await p.locator(".manager-profiles").innerText(), /Kata/);
  await p.goto(entry + "#managers/" + windows.manager.id);
  assert.equal(await p.getByTestId("manager-preset-artifact").innerText(), "dockurr/windows:latest");
  assert.match(await p.getByTestId("manager-policy").innerText(), /64 GiB/);
  await p.goto(entry + "#instances/new?project=atlas-search");
  await p.getByTestId("box-name").fill("policy-workspace");
  await p.getByTestId("box-backend").selectOption("windows");
  await p.getByTestId("box-manager").selectOption(windows.manager.id);
  await p.getByTestId("box-disk").fill("63");
  assert.ok(await p.getByTestId("box-create").isDisabled());
  await p.getByTestId("box-provider-preset").click();
  assert.deepEqual(
    await Promise.all(
      ["box-image", "box-cpu", "box-memory", "box-disk"].map((k) => p.getByTestId(k).inputValue()),
    ),
    ["dockurr/windows:latest", "2", "4", "64"],
  );
  assert.ok(await p.getByTestId("box-create").isEnabled());
  await p.getByTestId("box-backend").selectOption("firecracker");
  await p.getByTestId("box-manager").selectOption(golden.manager.id);
  assert.equal(await p.getByTestId("box-image").inputValue(), "golden-demo-v5");
  for (const k of ["box-image", "box-cpu", "box-memory", "box-disk"])
    assert.equal(await p.getByTestId(k).evaluate((e) => e.readOnly), true);
  assert.match(await p.getByTestId("box-provider-policy").innerText(), /templateId/);
  await p.getByTestId("box-create").click();
  await p.getByRole("heading", { name: "policy-workspace", level: 1 }).waitFor();
  await p.getByText("golden-demo-v5", { exact: true }).waitFor();
});
