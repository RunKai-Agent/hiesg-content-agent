import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outputRoot = path.join(root, "outputs");
const report = { id: "r1", name: "虚拟制造企业 ESG 报告", company_name: "虚拟制造企业", report_year: "2025", report_period: "年度" };
const preview = {
  report,
  rows: [
    { item_id: "0", content: "【【治理】公司在环境合规管理方面的管理流程和措施。｜快速参考底稿】\n\n报告年度：2026\n\n虚拟制造企业围绕主营业务开展经营活动。", review_status: "approved", table_data: { rows: [{ metric: "员工人数", value: "120", unit: "人" }] } },
    { item_id: "7", content: "公司建立可持续发展治理机制。", review_status: "pending_review", table_data: null },
    { item_id: "13", content: "公司识别气候相关物理风险和转型风险。", review_status: "pending_review", table_data: { rows: [{ metric: "气候物理风险", value: "待确认", series: "短期 / 中期 / 长期" }] } },
  ],
  compilation: [{ field_label: "编制依据", content: "企业可持续披露准则—基本准则（试行）；IFRS S1" }],
  coverage_matrix: [
    { item_id: "0", standards: [{ name: "基本准则" }], key_metrics: [{ name: "员工人数", unit: "人" }], evidence: [{ id: 1 }] },
    { item_id: "13", standards: [{ name: "IFRS S2" }], key_metrics: [{ name: "温室气体排放量", unit: "吨二氧化碳当量" }], evidence: [] },
  ],
  report_sources: [{ id: "source-1", file_name: "企业资料.pdf" }],
};
const focusItems = {
  schema_version: "focus-priority-v1",
  report,
  selection_mode: "dynamic",
  limit: 20,
  total_candidates: 192,
  focus_items: [
    { rank: 1, item_id: "13", item_title: "气候相关风险与机遇", l1: "环境", l2: "气候", score: 91, dimensions: { regulatory_intensity: 88, materiality_business_signal: 94, data_risk: 90, current_gap: 92 }, reasons: ["监管强度高", "缺少与企业事实对应的证据"], status: "evidence_missing", next_action: "补充来源证据并完成事实回链", standards: [{ name: "IFRS S2" }], metrics: [{ name: "温室气体排放量" }] },
    { rank: 2, item_id: "7", item_title: "可持续发展治理机制", l1: "治理", l2: "治理结构", score: 86, dimensions: { regulatory_intensity: 86, materiality_business_signal: 81, data_risk: 84, current_gap: 89 }, reasons: ["企业事实待复核"], status: "pending_review", next_action: "复核企业事实并确认是否可披露", standards: [{ name: "证监会治理准则" }], metrics: [] },
  ],
  candidates: [
    { rank: 3, item_id: "0", item_title: "环境合规管理流程", l1: "环境", l2: "合规", score: 82, dimensions: { regulatory_intensity: 80, materiality_business_signal: 78, data_risk: 82, current_gap: 88 }, reasons: ["缺少企业事实"], status: "missing_fact", next_action: "补充企业事实、期间、边界和责任部门", standards: [{ name: "基本准则" }], metrics: [] },
  ],
  selection_version: null,
};
const focusQuality = {
  schema_version: "deep-quality-score-summary-v1",
  report_id: "r1",
  summary: { selected_count: 2, generated_count: 1, not_generated_count: 1, item_count: 1, passed_count: 0, target_pass_count: 2, target_met: false, critical_blocked_count: 0 },
  items: [
    { item_id: "13", item_title: "气候相关风险与机遇", generated: true, quality: { total_score: 76, meets_threshold: false, critical_blocked: false, status: "needs_revision", dimension_scores: { standard_coverage: 18, factual_accuracy: 16, data_completeness: 15, evidence_traceability: 12, language_professionalism: 15 }, key_errors: [], low_score_revisions: [{ code: "missing_enterprise_evidence", action: "补充企业证据" }] } },
    { item_id: "7", item_title: "可持续发展治理机制", generated: false, quality: null },
  ],
};
const compilationFields = [
  ["report-overview", "报告编制说明（总述）", "已建立报告编制流程"], ["report-scope", "报告范围", ""], ["report-period", "报告期间", "2025 年度"], ["report-basis", "编制依据", "企业可持续披露准则—基本准则（试行）"], ["data-note", "数据说明", ""],
  ["principles-overview", "报告编制原则（总述）", ""], ["sustainability-context", "可持续发展背景", ""], ["accuracy", "准确性", ""], ["balance", "平衡性", ""], ["clarity", "清晰性", ""], ["quantification", "量化性", ""], ["comparability", "可比性", ""], ["completeness", "完整性", ""], ["timeliness", "时效性", ""], ["verifiability", "可验证性", ""],
  ["report-access", "报告获取方式", ""], ["contact", "联系我们", ""],
].map(([key, label, content]) => ({ key, label, content, placeholder: `请依据企业已核实资料填写“${label}”。` }));

const json = body => JSON.stringify(body);
const send = (res, status, body, type = "application/json") => { res.writeHead(status, { "Content-Type": type }); res.end(body); };

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/") {
    let html = await readFile(path.join(outputRoot, "esg-report-static-view.html"), "utf8");
    html = html.replace("</head>", '<link rel="stylesheet" href="/professional-content.css"><link rel="stylesheet" href="/draft-overrides.css"><link rel="stylesheet" href="/focus-priority.css"></head>')
      .replace("</body>", '<script src="/professional-content.js"></script><script src="/focus-priority.js"></script></body>');
    return send(res, 200, html, "text/html; charset=utf-8");
  }
  if (url.pathname.startsWith("/api/filing/reports/r1/preview")) return send(res, 200, json({ ok: true, data: preview }));
  if (url.pathname === "/api/filing/reports/r1/focus-items" && req.method === "GET") return send(res, 200, json({ ok: true, data: focusItems }));
  if (url.pathname === "/api/filing/reports/r1/focus-items/quality" && req.method === "GET") return send(res, 200, json({ ok: true, data: focusQuality }));
  if (url.pathname === "/api/filing/reports/r1/focus-items/selection" && req.method === "POST") return send(res, 201, json({ ok: true, data: { id: 1, schema_version: "focus-priority-v1", source: "manual", item_ids: ["13", "7"], note: "浏览器回放" } }));
  if (url.pathname.endsWith("/compilation")) return send(res, 200, json({ ok: true, data: compilationFields }));
  if (url.pathname === "/api/filing/reports") return send(res, 200, json({ ok: true, data: [report] }));
  if (url.pathname === "/api/filing/" || url.pathname === "/api/filing") return send(res, 200, json({ ok: true, report, data: [{ item_id: "0", content: preview.rows[0].content, review_status: "approved" }] }));
  if (url.pathname.includes("/context")) return send(res, 200, json({ ok: true, inputs: [], table: { rows: [] } }));
  if (url.pathname.includes("/drafts")) return send(res, 200, json({ ok: true, data: [] }));
  if (url.pathname.includes("/chat")) return send(res, 200, json({ ok: true, data: [] }));
  if (url.pathname.includes("/assets")) return send(res, 200, json({ ok: true, data: [] }));
  if (url.pathname.startsWith("/api/")) return send(res, 200, json({ ok: true, data: [] }));
  const filePath = path.join(outputRoot, url.pathname.replace(/^\//u, ""));
  try {
    const content = await readFile(filePath);
    const type = filePath.endsWith(".css") ? "text/css" : filePath.endsWith(".js") ? "text/javascript" : "application/octet-stream";
    return send(res, 200, content, type);
  } catch {
    return send(res, 404, "not found", "text/plain");
  }
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
await page.addInitScript(() => {
  localStorage.setItem("chengjian_token", "browser-smoke-token");
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const url = String(input);
    if (url.includes("/facts/import")) {
      return new Response(JSON.stringify({ ok: true, data: { input_format: "csv", rows: [{ source_row_number: 2, metric_code: "employee_total", metric_name: "员工总人数", value_numeric: 120, unit: "人", evidence_ids: [1] }], errors: [], warnings: [], summary: { input_rows: 1, valid_rows: 1, error_count: 0, warning_count: 0, numeric_rows: 1, pending_evidence_rows: 0, ready_for_generation: true } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("/api/")) {
      const response = await originalFetch(input, options);
      if (response.status !== 404) return response;
    }
    return new Response(JSON.stringify({ ok: true, data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
});
await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
await page.waitForSelector("#professionalOverview", { state: "visible" });
await page.waitForSelector("#pcItemFramework", { state: "visible" });
await page.waitForSelector("#focusPriorityLauncher", { state: "visible" });
await page.click("#focusPriorityLauncher");
await page.waitForSelector("#focusPriorityOverlay .fp-dialog", { state: "visible" });
const focusText = await page.locator("#focusPriorityOverlay").innerText();
assert.match(focusText, /重点 20 项/u);
assert.match(focusText, /监管 · 重要性 · 数据风险 · 缺口/u);
assert.match(focusText, /补充来源证据并完成事实回链/u);
assert.match(focusText, /深度质量：已评分 1\/2 项/u);
assert.match(focusText, /关键错误 0 项/u);
assert.equal(await page.locator("#focusPriorityOverlay .fp-item").count(), 3);
await page.click("#focusPriorityOverlay [data-fp-save]");
await page.waitForFunction(() => document.querySelector("#focusPriorityOverlay [data-fp-status]")?.innerText.includes("已保存"));
await page.click("#focusPriorityOverlay [data-fp-close]");
assert.equal(await page.locator("#focusPriorityOverlay").count(), 0);
const editorText = await page.locator("#editor").inputValue();
assert.doesNotMatch(editorText, /快速参考底稿/u);
assert.doesNotMatch(editorText, /报告年度\s*[：:]\s*2026/u);
assert.match(editorText, /虚拟制造企业围绕主营业务开展经营活动/u);
const itemFrameworkText = await page.locator("#pcItemFramework").innerText();
assert.match(itemFrameworkText, /本项专业填报框架/u);
assert.match(itemFrameworkText, /建议核对的标准框架/u);
assert.match(itemFrameworkText, /当前页面填写状态/u);
assert.match(itemFrameworkText, /案例化表达骨架/u);
await page.waitForSelector("#metricImportShortcut", { state: "visible" });
await page.locator("#tableSection").evaluate(node => { node.open = true; });
const downloadPromise = page.waitForEvent("download");
await page.click("#metricImportTemplate");
const templateDownload = await downloadPromise;
assert.match(templateDownload.suggestedFilename(), /ESG指标事实导入模板\.csv/u);
await page.setInputFiles("#metricImportFile", { name: "facts.csv", mimeType: "text/csv", buffer: Buffer.from("item_id,metric_code,value,unit,period_start,period_end,boundary,evidence_ids\n179,employee_total,120,人,2025-01-01,2025-12-31,合并口径,1\n", "utf8") });
await page.waitForSelector(".metric-import-dialog", { state: "visible" });
const importPreviewText = await page.locator(".metric-import-dialog").innerText();
assert.match(importPreviewText, /CSV 导入校验结果/u);
assert.match(importPreviewText, /确认写入 1 条/u);
await page.click(".metric-import-cancel");
const factInput = page.locator('#main .contextInput[data-key="fact"]');
await factInput.evaluate((node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); }, "已核实的企业主体、业务范围和报告边界");
await page.waitForFunction(() => [...document.querySelectorAll("#pcItemFramework .pc-check-row")].some(row => row.innerText.includes("企业事实") && row.innerText.includes("已具备")));
await page.click("#professionalProfile");
await page.waitForSelector("#pcProfileOverlay .pc-profile-field");
const profileText = await page.locator("#pcProfileOverlay").innerText();
assert.match(profileText, /报告范围/u);
assert.match(profileText, /编制依据/u);
assert.match(profileText, /可验证性/u);
const scopeField = page.locator('#pcProfileOverlay [data-pc-profile-field="report-scope"]');
await scopeField.evaluate((node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); }, "合并纳入公司总部及纳入报告边界的主要运营单位");
await page.click("#pcProfileOverlay [data-pc-profile-save]");
await page.waitForSelector("#pcProfileOverlay", { state: "detached" });
await page.screenshot({ path: path.join(root, "tmp", "professional-content-item-framework.png"), fullPage: false });
await page.click("#professionalOverview");
await page.waitForSelector("#pcOverviewOverlay .pc-standard-card");
const overviewText = await page.locator("#pcOverviewOverlay").innerText();
assert.equal(await page.locator("#pcOverviewOverlay .pc-standard-link").count(), 10);
assert.match(overviewText, /标准登记/u);
assert.match(overviewText, /企业可持续披露准则/u);
assert.match(overviewText, /IFRS S1/u);
assert.match(overviewText, /Scope 1|数据项应同时具备/u);
assert.match(overviewText, /待复核/u);
assert.match(overviewText, /标准 \/ 指标 \/ 证据清单/u);
assert.match(overviewText, /具体映射/u);
assert.equal(await page.locator("#pcOverviewOverlay .pc-audit-row").count(), 12);
await page.screenshot({ path: path.join(root, "tmp", "professional-content-standard-traceability.png"), fullPage: false });
await page.locator('#pcOverviewOverlay [data-pc-standard-filter="standard-ifrs-s2"]').click();
await page.waitForFunction(() => [...document.querySelectorAll("#pcOverviewOverlay .pc-audit-row")].filter(row => !row.hidden).length === 1);
assert.match(await page.locator("#pcOverviewOverlay .pc-audit-row:not([hidden]) .pc-audit-reference").first().innerText(), /IFRS S2/u);
assert.match(await page.locator("#pcOverviewOverlay [data-pc-audit-count]").innerText(), /1 项显示中/u);
await page.selectOption("[data-pc-audit-filter]", "standard-csrc");
assert.equal(await page.locator("#pcOverviewOverlay [data-pc-audit-empty]").isVisible(), true);
await page.selectOption("[data-pc-audit-filter]", "all");
await page.selectOption("[data-pc-audit-filter]", "missing-evidence");
assert.ok(await page.locator("#pcOverviewOverlay .pc-audit-row:not([hidden])").count() > 0);
await page.selectOption("[data-pc-audit-filter]", "all");
await page.setViewportSize({ width: 768, height: 900 });
assert.equal(await page.locator("#pcOverviewOverlay .pc-overview-dialog").count(), 1);
await page.setViewportSize({ width: 360, height: 900 });
assert.equal(await page.locator("#pcOverviewOverlay").count(), 1);
assert.equal(await page.locator("#pcOverviewOverlay .pc-overview-dialog").count(), 1);
const firstAuditItem = await page.locator("#pcOverviewOverlay .pc-audit-row").first().getAttribute("data-pc-item");
await page.locator("#pcOverviewOverlay .pc-audit-row").first().click();
await page.waitForSelector(`.tree-item.active[data-id="${firstAuditItem}"]`, { state: "attached" });
assert.equal(await page.locator("#pcOverviewOverlay").count(), 0);
await page.waitForSelector("#pcItemFramework", { state: "visible" });
assert.equal(await page.locator("#pcItemFramework").count(), 1);
assert.deepEqual(errors, [], `浏览器页面不应有错误：${errors.join(" | ")}`);
await page.screenshot({ path: path.join(root, "tmp", "professional-content-browser-smoke.png"), fullPage: false });
await browser.close();
await new Promise(resolve => server.close(resolve));
console.log(`[BROWSER] professional overview passed at 1440px and 360px: ${baseUrl}`);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = 0;
