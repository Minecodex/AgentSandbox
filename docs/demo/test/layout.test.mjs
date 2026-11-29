import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";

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
  browser = await chromium.launch({
    executablePath,
    headless: true,
    // Headless Chromium otherwise hides the classic Windows scrollbar that exposed both regressions.
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: [
      "--disable-background-networking",
      "--disable-sync",
      "--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar",
    ],
  });
});
after(async () => browser?.close());

async function newPage(t, width, height, deviceScaleFactor) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor,
    reducedMotion: "reduce",
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  return page;
}

async function navigate(page, route) {
  await page.goto(entry + "#" + route);
  await page.locator(".sb-title").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function openCreationDialog(page) {
  await page.locator(".sb-title .sb-primary").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.locator(".sb-dialog-head button").click({ trial: true });
  return dialog;
}

function dialogGeometry(dialog) {
  return dialog.evaluate((node) => {
    const backdrop = node.closest(".sb-backdrop").getBoundingClientRect();
    const body = node.querySelector(".sb-dialog-body");
    const header = node.querySelector(".sb-dialog-head");
    const footer = node.querySelector(".sb-footer-actions");
    const rect = node.getBoundingClientRect();
    const actions = Array.from(footer.querySelectorAll("button:enabled"));
    const reachable = (element) => {
      const r = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    };
    return {
      width: rect.width,
      leftInset: rect.left - backdrop.left,
      rightInset: backdrop.right - rect.right,
      topInset: rect.top - backdrop.top,
      bottomInset: backdrop.bottom - rect.bottom,
      overflowX: Math.max(node.scrollWidth - node.clientWidth, body.scrollWidth - body.clientWidth),
      bodyOverflowY: body.scrollHeight - body.clientHeight,
      bodyScrollTop: body.scrollTop,
      headerTop: header.getBoundingClientRect().top,
      closeReachable: reachable(header.querySelector("button")),
      footerReachable: actions.length > 0 && actions.every(reachable),
    };
  });
}

function assertFits(rect) {
  assert.ok(rect.leftInset >= 5 && rect.rightInset >= 5, "the dialog stays within side margins");
  assert.ok(rect.topInset >= 5 && rect.bottomInset >= 5, "the dialog stays inside the viewport");
  assert.ok(Math.abs(rect.leftInset - rect.rightInset) < 2, "the dialog is centered");
  assert.equal(rect.overflowX, 0, "neither the dialog nor its body has horizontal overflow");
  assert.ok(rect.closeReachable, "the title bar close control receives pointer events");
  assert.ok(rect.footerReachable, "all enabled footer actions receive pointer events");
}

test("manager, project execution and instance forms use desktop working width at fractional device scale", async (t) => {
  const page = await newPage(t, 1440, 900, 1.25);
  for (const route of ["projects", "templates", "instances", "managers"]) {
    await navigate(page, route);
    const dialog = await openCreationDialog(page);
    const rect = await dialogGeometry(dialog);
    assert.ok(rect.width >= 760, route + " keeps enough width for its form");
    assertFits(rect);
    await dialog.locator(".sb-dialog-head button").click();
    await dialog.waitFor({ state: "hidden" });
  }
  await navigate(page, "projects/atlas-search");
  await page.getByTestId("execution-settings").click();
  const detailDialog = page.getByRole("dialog");
  await detailDialog.locator(".sb-dialog-head button").click({ trial: true });
  const detail = await dialogGeometry(detailDialog);
  assert.ok(detail.width >= 760, "project execution settings use the same working width");
  assertFits(detail);
});

test("narrow long forms scroll inside the dialog with title and actions reachable", async (t) => {
  const page = await newPage(t, 360, 480, 1.5);
  await navigate(page, "projects/atlas-search");
  await page.getByTestId("locale").click();
  await page.getByTestId("theme").click();
  await page.getByTestId("execution-settings").click();
  const dialog = page.getByRole("dialog");
  await dialog.locator(".sb-dialog-head button").click({ trial: true });
  const first = await dialogGeometry(dialog);
  assertFits(first);
  assert.ok(first.bodyOverflowY > 10, "the real form extends below the available body height");
  await dialog.locator(".sb-dialog-body").evaluate((body) => {
    body.scrollTop = body.scrollHeight;
  });
  const last = await dialogGeometry(dialog);
  assert.ok(last.bodyScrollTop > 0, "the body can scroll to the final form fields");
  assert.equal(last.headerTop, first.headerTop, "scrolling the fields keeps the title visible");
  assertFits(last);
  const finalField = dialog.locator(".sb-field :is(input, select, textarea):visible").last();
  const fieldBox = await finalField.boundingBox();
  const footerBox = await dialog.locator(".sb-footer-actions").boundingBox();
  assert.ok(fieldBox.y + fieldBox.height <= footerBox.y + 1, "final field clears the sticky actions");
  await dialog.locator(".sb-dialog-head button").click();
  await dialog.waitFor({ state: "hidden" });
});

test("type tabs fit vertically with classic scrollbars and remain horizontally navigable", async (t) => {
  const page = await newPage(t, 1440, 900, 1.25);
  await navigate(page, "instances?type=managed&origin=created");
  await page.getByTestId("locale").click();
  await page.locator(".sb-table tbody .sb-node").first().click();
  await page.getByTestId("box-tab-summary").waitFor();
  const nativeGutter = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:-200px;width:100px;height:100px;overflow:scroll";
    document.body.append(probe);
    const gutter = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    return gutter;
  });
  if (process.platform === "win32") assert.ok(nativeGutter > 0, "Windows uses non-overlay scrollbars");

  const tabs = page.locator(".cp-tabs").first();
  const dimensions = () =>
    tabs.evaluate((el) => {
      const style = getComputedStyle(el);
      const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
      return {
        overflowX: el.scrollWidth - el.clientWidth,
        overflowY: el.scrollHeight - el.clientHeight,
        verticalGutter: el.offsetWidth - el.clientWidth - borders,
        scrollLeft: el.scrollLeft,
      };
    });
  const desktop = await dimensions();
  assert.equal(desktop.overflowX, 0);
  assert.equal(desktop.overflowY, 0, "the selected underline fits inside the strip");
  assert.ok(Math.abs(desktop.verticalGutter) < 1, "fractional borders reserve no scrollbar gutter");

  await page.setViewportSize({ width: 360, height: 640 });
  const narrow = await dimensions();
  assert.ok(narrow.overflowX > 0, "the type list overflows in one direction on a narrow screen");
  assert.equal(narrow.overflowY, 0);
  assert.ok(Math.abs(narrow.verticalGutter) < 1, "the narrow strip has no vertical scrollbar gutter");
  const tab = tabs.getByRole("tab");
  await tab.first().press("End");
  assert.equal(await tab.last().getAttribute("aria-selected"), "true");
  assert.ok((await dimensions()).scrollLeft > 0, "the focused last tab scrolls into view");
  await tab.last().press("Home");
  assert.equal(await tab.first().getAttribute("aria-selected"), "true");
});
