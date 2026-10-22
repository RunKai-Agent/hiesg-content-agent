import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// An isolated browser and fictional HTTP responses: no production accounts or model calls.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.ESG_TEST_PLAYWRIGHT_PATH || "playwright");
const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputs = path.join(runtime, "outputs");
const artifacts = process.env.ESG_TEST_ARTIFACT_DIR || path.join(os.tmpdir(), "hiesg-onboarding-follow");
await mkdir(artifacts, { recursive: true });
const serverSource = await readFile(path.join(runtime, "src/server/server.mjs"), "utf8");
const transforms = serverSource.match(/const versionedHtml = html([\s\S]*?);\s*res\.setHeader/)[1];
const html = vm.runInNewContext(`html${transforms}`, { html: await readFile(path.join(outputs, "esg-report-static-view.html"), "utf8") });
const report = { id: "guide-report", user_id: "guide-user", name: "教程测试报告", company_name: "教程测试企业", industry_name: "咨询服务", report_year: "2026", report_period: "年度" };
const writes = [], errors = [], checks = [];
const send = (res, body, type = "application/json; charset=utf-8") => { res.writeHead(200, { "Content-Type": type }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/") return send(res, html, "text/html; charset=utf-8");
  if (url.pathname === "/api/auth/login") {
    let body = ""; for await (const chunk of req) body += chunk;
    const { username } = JSON.parse(body);
    return send(res, { ok: true, token: "isolated-guide-fixture", user: { id: username, role: "customer", first_login: username !== "existing-user" } });
  }
  if (url.pathname.startsWith("/api/")) {
    if (req.method !== "GET") writes.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/api/filing/reports") return send(res, { ok: true, data: [report] });
    if (/\/context$/.test(url.pathname)) return send(res, { ok: true, inputs: [], table: { rows: [] } });
    return send(res, { ok: true, data: [] });
  }
  try {
    const file = path.resolve(outputs, `.${url.pathname}`);
    assert.ok(file.startsWith(outputs + path.sep));
    return send(res, await readFile(file), file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : "image/png");
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, currentPage;

async function login(page, username) {
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin, { waitUntil: "networkidle" });
  await page.locator('[name="username"]').fill(username);
  await page.locator('[name="password"]').fill("isolated-test-password");
  await page.locator("#authButton").click();
  await page.locator("#assistantQuickPanel [data-qf-one-click]").waitFor();
}

async function verifyGuide(page, label) {
  await page.locator('.cj-onboarding-mask[data-positioned="true"]').waitFor();
  await page.waitForFunction(() => {
    const dialog = document.querySelector(".cj-onboarding-dialog"), target = document.querySelector(".cj-onboarding-target");
    const focus = document.querySelector(".cj-onboarding-focus");
    if (!dialog || !target || !focus) return false;
    const d = dialog.getBoundingClientRect(), t = target.getBoundingClientRect();
    const x = Number(focus.getAttribute("x")), y = Number(focus.getAttribute("y"));
    return d.left >= 11 && d.top >= 11 && d.right <= innerWidth - 11 && d.bottom <= innerHeight - 11 && t.left >= 0 && t.top >= 0 && t.right <= innerWidth && t.bottom <= innerHeight && x <= t.right && y <= t.bottom && getComputedStyle(focus).display !== "none";
  });
  const geometry = await page.evaluate(() => {
    const dialog = document.querySelector(".cj-onboarding-dialog"), target = document.querySelector(".cj-onboarding-target");
    const focus = document.querySelector(".cj-onboarding-focus"), arrow = document.querySelector(".cj-onboarding-arrow");
    const tip = arrow.getPointAtLength(arrow.getTotalLength());
    const bounds = { x: Number(focus.getAttribute("x")), y: Number(focus.getAttribute("y")), width: Number(focus.getAttribute("width")), height: Number(focus.getAttribute("height")) };
    const d = dialog.getBoundingClientRect();
    const overlapWidth = Math.max(0, Math.min(d.right, bounds.x + bounds.width) - Math.max(d.left, bounds.x));
    const overlapHeight = Math.max(0, Math.min(d.bottom, bounds.y + bounds.height) - Math.max(d.top, bounds.y));
    return { side: dialog.dataset.placement, target: target.id || target.className, bounds, overlap: overlapWidth * overlapHeight, edgeDistance: Math.min(Math.abs(tip.x - bounds.x), Math.abs(tip.x - bounds.x - bounds.width), Math.abs(tip.y - bounds.y), Math.abs(tip.y - bounds.y - bounds.height)) };
  });
  assert.equal(geometry.overlap, 0, `${label}: tooltip must not cover the highlighted control`);
  assert.ok(geometry.edgeDistance <= 4, `${label}: arrow must end at the target frame`);
  checks.push({ label, side: geometry.side, target: geometry.target });
  console.log(`PASS ${label}: ${geometry.side}`);
  return geometry;
}

try {
  browser = await chromium.launch({ headless: true, ...(process.env.ESG_TEST_BROWSER_CHANNEL ? { channel: process.env.ESG_TEST_BROWSER_CHANNEL } : {}) });
  for (const width of [1440, 1024, 768, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    currentPage = page;
    await login(page, `new-guide-user-${width}`);
    for (let step = 0; step < 5; step++) {
      await verifyGuide(page, `${width}px step ${step + 1}`);
      if (step === 0 || step === 3) await page.screenshot({ path: path.join(artifacts, `guide-${width}-step-${step + 1}.png`) });
      if (width === 1440 && step === 1) {
        await page.setViewportSize({ width: 768, height: 900 });
        await page.waitForFunction(() => document.querySelector(".cj-onboarding-target")?.id === "companyName");
        await verifyGuide(page, "resize to mobile during guide");
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForFunction(() => document.querySelector(".cj-onboarding-target")?.classList.contains("report-card"));
        await verifyGuide(page, "resize back to desktop during guide");
      }
      if (width === 1440 && step === 3) {
        await page.setViewportSize({ width: 1440, height: 640 });
        await verifyGuide(page, "short viewport");
        const before = await page.locator(".cj-onboarding-focus").getAttribute("y");
        const scrolled = await page.locator(".cj-onboarding-target").evaluate(node => {
          for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            if (parent.scrollHeight > parent.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
              const old = parent.scrollTop;
              parent.scrollTop += 60;
              return parent.scrollTop !== old;
            }
          }
          return false;
        });
        assert.ok(scrolled, "exercise an actual scrollable assistant container");
        await page.waitForFunction(old => document.querySelector(".cj-onboarding-focus")?.getAttribute("y") !== old, before);
        await verifyGuide(page, "nested assistant scroll");
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await page.locator("[data-tutorial-next]").click();
    }
    assert.equal(await page.locator(".cj-onboarding-mask, .cj-onboarding-target").count(), 0);
    assert.equal(await page.locator(".side.open, .copilot.open").count(), 0, "restore panels after completing the guide");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(800); // Covers the actual 650 ms first-login trigger.
    assert.equal(await page.locator(".cj-onboarding-mask").count(), 0, "completed tutorial must not reopen on refresh");
    await context.close();
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  currentPage = page;
  await login(page, "existing-user");
  await page.waitForTimeout(800);
  assert.equal(await page.locator(".cj-onboarding-mask").count(), 0, "existing users must not receive an automatic tutorial");
  await page.locator("#onboardingLaunch").click();
  await verifyGuide(page, "manual entry for existing user");
  await page.locator("[data-tutorial-next]").click();
  await page.locator("[data-tutorial-prev]").click();
  await verifyGuide(page, "previous step restores arrow target");
  await page.locator("[data-tutorial-skip]").click();
  assert.equal(await page.locator(".cj-onboarding-mask").count(), 0);
  await page.locator("#onboardingLaunch").click();
  await verifyGuide(page, "reopen after skipping");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".cj-onboarding-mask, .cj-onboarding-target").count(), 0);
  assert.equal(await page.locator("#onboardingLaunch").evaluate(node => node === document.activeElement), true, "return keyboard focus to the tutorial entry");
  await context.close();
  assert.deepEqual(errors, [], "browser must not report uncaught errors");
  assert.deepEqual(writes, [], "guide must not change reports or invoke generation");
  console.log(JSON.stringify({ status: "PASS", checks, errors, screenshots: artifacts }, null, 2));
} catch (error) {
  if (currentPage && !currentPage.isClosed()) {
    await currentPage.screenshot({ path: path.join(artifacts, "guide-failure.png") });
    console.error(JSON.stringify({ errors, step: await currentPage.locator(".cj-onboarding-dialog").textContent().catch(() => "not visible"), artifacts }));
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
