import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assets = new Map([
  ["/report-training-index.js", ["application/javascript", "outputs/report-training-index.js"]],
  ["/report-training-index.css", ["text/css", "outputs/report-training-index.css"]],
  ["/review-workbench.js", ["application/javascript", "outputs/review-workbench.js"]],
  ["/review-workbench.css", ["text/css", "outputs/review-workbench.css"]],
]);
const indexPayload = {
  ok: true,
  data: {
    company: { legal_name: "北京市金言玉策管理咨询有限公司", pdf_name_variant: "北京金言玉策管理咨询有限公司", legal_name_status: "pending_confirmation" },
    variants: [
      { style_code: "compliance", style_name: "合规审慎版", report_id: "report-compliance", company_name: "北京市金言玉策管理咨询有限公司", disclosure_item_count: 192, filled_items: 3, pending_review_items: 1, approved_items: 0, draft_items: 188, source_pdf_sha256: "5ba41efd9c9fded439664bd3e9083fd071312c11e48c942f8b1ec80c054c7466", source_fact_policy: "企业 PDF 与适用标准，逐项人工确认。" },
      { style_code: "strategy", style_name: "战略价值版", report_id: "report-strategy", company_name: "北京市金言玉策管理咨询有限公司", disclosure_item_count: 192, filled_items: 2, pending_review_items: 0, approved_items: 0, draft_items: 190, source_pdf_sha256: "5ba41efd9c9fded439664bd3e9083fd071312c11e48c942f8b1ec80c054c7466", source_fact_policy: "企业 PDF 与适用标准，逐项人工确认。" },
      { style_code: "practice", style_name: "专业服务实践版", report_id: "report-practice", company_name: "北京市金言玉策管理咨询有限公司", disclosure_item_count: 192, filled_items: 1, pending_review_items: 0, approved_items: 0, draft_items: 191, source_pdf_sha256: "5ba41efd9c9fded439664bd3e9083fd071312c11e48c942f8b1ec80c054c7466", source_fact_policy: "企业 PDF 与适用标准，逐项人工确认。" },
    ],
  },
};
const queuePayload = { ok: true, data: { report: { company_name: "北京市金言玉策管理咨询有限公司", name: "合规审慎版" }, summary: { total: 1, by_status: { draft: 0, pending_review: 1, approved: 0, not_applicable: 0 } }, items: [{ item_id: "1", item_title: "公司治理", l1: "治理", l2: "治理机制", content: "待人工确认的候选正文", review_status: "pending_review", standards: [{ standard_name: "基本准则" }], coverage: { facts: [{ metric_name: "治理责任", approval_status: "pending" }], evidence: [{ section_heading: "PDF p3" }] } }] } };

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname === "/favicon.ico") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (pathname === "/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><head><link rel="stylesheet" href="/report-training-index.css"><link rel="stylesheet" href="/review-workbench.css"></head><body><div id="app"><div class="top"><div class="top-actions"></div></div></div><script src="/report-training-index.js"></script><script src="/review-workbench.js"></script></body></html>`);
    return;
  }
  if (pathname === "/api/filing/reports/training-index") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(indexPayload));
    return;
  }
  if (pathname === "/api/filing/") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, data: [] }));
    return;
  }
  if (pathname.endsWith("/review-queue")) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(queuePayload));
    return;
  }
  const asset = assets.get(pathname);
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
  await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-cji-action="open-index"]');
  await page.click('[data-cji-action="open-index"]');
  await page.waitForSelector(".cji-index-card");
  assert.equal(await page.locator(".cji-index-card").count(), 3);
  assert.match(await page.locator(".cji-index-dialog").innerText(), /192/u);
  assert.match(await page.locator(".cji-index-dialog").innerText(), /主体名称待确认/u);
  assert.match(await page.locator(".cji-index-dialog").innerText(), /PDF正文名称/u);
  assert.match(await page.locator(".cji-index-dialog").innerText(), /PDF指纹/u);
  await fs.mkdir(path.join(root, "tmp"), { recursive: true });
  await page.screenshot({ path: path.join(root, "tmp", "v6-report-training-index-1440.png"), fullPage: false });
  await page.click('[data-cji-action="open-review"]');
  await page.waitForSelector(".cji-review-dialog");
  await page.waitForSelector(".cji-review-sources");
  assert.match(await page.locator(".cji-review-dialog").innerText(), /标准、事实与证据/u);
  assert.ok(await page.locator(".cji-review-action.approve").count() > 0);
  await page.setViewportSize({ width: 360, height: 900 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.screenshot({ path: path.join(root, "tmp", "v6-review-workbench-360.png"), fullPage: false });
  assert.deepEqual(errors, [], `v6 UI 浏览器烟测不应有错误：${errors.join(" | ")}`);
  console.log("[BROWSER] v6 report-training index and review workbench passed at 1440px and 360px");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
