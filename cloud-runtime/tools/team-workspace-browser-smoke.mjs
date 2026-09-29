import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.TEAM_UI_BASE;
if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error("仅允许本地浏览器验证地址");
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.locator('#auth [name="username"]').fill(process.env.TEAM_UI_STAFF);
  await page.locator('#auth [name="password"]').fill("local-verification-password");
  await page.locator("#authButton").click();
  await page.locator("#staffClientSelect").waitFor({ timeout: 15000 });
  const choices = await page.locator("#staffClientSelect option:not([disabled])").count();
  assert.ok(choices >= 2, "员工应能切换至少两个负责的客户");
  const current = await page.locator("#staffClientSelect").inputValue();
  const next = await page.locator("#staffClientSelect option:not([disabled])").evaluateAll((options, selected) => options.find(option => option.value !== selected)?.value, current);
  assert.ok(next);
  await page.locator("#staffClientSelect").selectOption(next);
  await page.waitForFunction(expected => sessionStorage.getItem("chengjian_active_client_id") === expected, next);
  await page.locator("#accountCenter").click();
  await page.waitForURL("**/account");
  await page.locator("h1").filter({ hasText: "我的客户" }).waitFor();
  assert.equal(await page.getByText("令牌墙").count(), 0);
  await page.goto(`${base}/ops`, { waitUntil: "domcontentloaded" });
  await page.locator('#form [name="username"]').fill("wang");
  await page.locator('#form [name="password"]').fill("local-verification-password");
  await page.locator('#form [name="secret"]').fill("team-admin-local-verification-only");
  await page.locator("#form button").click();
  await page.locator(".team-management-card").waitFor({ timeout: 15000 });
  assert.ok(await page.locator(".team-member").count() >= 2);
  assert.ok(await page.getByText("Token 上限", { exact: true }).count() >= 1);
  process.stdout.write("team workspace browser PASS\n");
} finally {
  await browser.close();
}
