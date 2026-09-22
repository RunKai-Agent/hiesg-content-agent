import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = new Map([
  ["/ops.html", ["text/html; charset=utf-8", "outputs/ops.html"]],
  ["/ops.js", ["application/javascript", "outputs/ops.js"]],
  ["/app.css", ["text/css", "outputs/app.css"]],
  ["/ui-fixes.css", ["text/css", "outputs/ui-fixes.css"]],
]);
let reviewPayload;
let reviewed = false;

const json = (res, body, statusCode = 200) => {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
};

const pendingSample = () => reviewed ? [] : [{
  id: 7,
  report_id: "report-compliance",
  style_code: "compliance",
  item_id: "1",
  draft_text: "候选稿：公司已建立环境合规管理流程。",
  accepted_text: null,
  decision: "approved",
  source_notes: { enterprise_profile: "企业 PDF p3；待人工核验", standard_requirement: "基本准则：治理" },
  validation_status: "passed",
  publish_status: "approved",
}];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
  if (url.pathname === "/api/auth/login" && req.method === "POST") { json(res, { ok: true, token: "qa-token" }); return; }
  if (url.pathname === "/admin/stats") { json(res, { ok: true, data: { total_users: 1, total_revenue: "0" } }); return; }
  if (url.pathname === "/admin/users") { json(res, { ok: true, data: [{ username: "qa", report_count: 3, total_requests: 0, total_cost: "0" }] }); return; }
  if (url.pathname === "/admin/training/feedback" && req.method === "GET") { json(res, { ok: true, data: pendingSample() }); return; }
  if (url.pathname === "/admin/training/feedback/7/review" && req.method === "POST") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    reviewPayload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    reviewed = true;
    json(res, { ok: true, data: { id: 7, ...reviewPayload } });
    return;
  }
  const asset = files.get(url.pathname);
  if (asset) {
    res.setHeader("Content-Type", asset[0]);
    res.end(await fs.readFile(path.join(root, asset[1])));
    return;
  }
  res.statusCode = 404;
  res.end();
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
try {
  await page.goto(`http://127.0.0.1:${address.port}/ops.html`, { waitUntil: "networkidle" });
  await page.locator("[name=username]").fill("qa");
  await page.locator("[name=password]").fill("password");
  await page.locator("[name=secret]").fill("admin-secret");
  await page.locator("#form button").click();
  await page.waitForSelector(".training-review-card");
  assert.match(await page.locator(".training-review-card").innerText(), /训练样本复核/u);
  await page.locator(".training-review-item details summary").click();
  assert.match(await page.locator(".training-review-item").innerText(), /企业 PDF p3/u);
  assert.match(await page.locator(".training-review-item").innerText(), /通过并进入训练集/u);
  await page.locator("[name=reviewNote]").fill("已核对企业资料备注与适用标准，允许进入训练候选集。");
  const responsePromise = page.waitForResponse(response => response.url().endsWith("/admin/training/feedback/7/review"));
  await page.locator("button[data-review-status=approved]").click();
  await responsePromise;
  await page.waitForFunction(() => document.querySelector(".training-review-card")?.innerText.includes("当前没有待复核样本"));
  assert.deepEqual(reviewPayload, {
    reviewStatus: "approved",
    reviewNote: "已核对企业资料备注与适用标准，允许进入训练候选集。",
    qualityScore: 5,
  });
  assert.deepEqual(errors, [], `训练管理员工作台浏览器烟测不应有错误：${errors.join(" | ")}`);
  console.log("[BROWSER] /ops training review approve flow passed at 1440px");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
