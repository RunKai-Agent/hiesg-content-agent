import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import { completeReportItems, finalizeReportRow } from "../src/service/report-visibility.mjs";
import { configuredPricing, loadModelConfig, getPricing, generate } from "../src/service/model-service.mjs";

test("正文、资料和数据表记录取并集，0 有效，空项不占位", () => {
  const templates = [{ id: "1", pageIndex: 1, item: "资料" }, { id: "2", pageIndex: 2, item: "表格" }];
  const rows = completeReportItems([], [{ item_id: "1", answer: "事实" }], [{ item_id: "2" }], templates);
  assert.equal(rows.length, 2);
  assert.equal(finalizeReportRow({ inputs: [{ answer: "事实" }] }).content, "事实");
  assert.equal(finalizeReportRow({ content: "" }), null);
});

test("成稿模板居中、标题整体分页、合并同名编制说明", async () => {
  const context = { window: {}, Date };
  vm.runInNewContext(await fs.readFile(new URL("../outputs/report-template-final.js", import.meta.url), "utf8"), context);
  const html = context.window.ChengjianReportTemplate.build({ report: { name: "测试报告" }, compilation: [{ field_label: "期间", content: "2026年度" }], rows: [{ l1: "报告编制说明", l2: "范围", item_title: "范围", content: "涵盖全部业务" }] });
  assert.equal((html.match(/<h1>报告编制说明<\/h1>/g) || []).length, 1);
  assert.equal((html.match(/<b>报告编制说明<\/b>/g) || []).length, 1);
  assert.doesNotMatch(html, /<h3>范围<\/h3>/);
  assert.match(html, /\.chapter\{margin:18px auto 12mm/);
  assert.match(html, /\.chapter-head\{break-inside:avoid/);
});

test("专用模型费率独立配置，不自动继承不同模型费率", () => {
  assert.equal(configuredPricing({}, "ESG_DRAFT", null), null);
  assert.deepEqual(configuredPricing({ ESG_DRAFT_INPUT_PRICE_PER_TOKEN: "0.01", ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN: "0.02", ESG_BILLING_CURRENCY: "CNY" }, "ESG_DRAFT", null), { input: .01, output: .02, currency: "CNY" });
  assert.throws(() => configuredPricing({ ESG_DRAFT_INPUT_PRICE_PER_TOKEN: "bad" }, "ESG_DRAFT", null));
});

test("专用模型缺失费率时在模型请求之前拒绝，不以零费用放行", async () => {
  const env = { ESG_MODEL_API_URL: "http://127.0.0.1:9/chat/completions", ESG_MODEL_API_KEY: "test-only", ESG_MODEL_NAME: "analysis-model", ESG_MODEL_PROTOCOL: "chat", ESG_DRAFT_API_KEY: "test-only", ESG_DRAFT_MODEL: "draft-model" };
  await loadModelConfig({ env });
  assert.throws(() => getPricing("draft"), /ESG_DRAFT_INPUT_PRICE_PER_TOKEN/);
  await assert.rejects(generate("draft", []), /ESG_DRAFT_INPUT_PRICE_PER_TOKEN/);
  await loadModelConfig({ env: { ...env, ESG_DRAFT_INPUT_PRICE_PER_TOKEN: "0.01", ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN: "0.02", ESG_BILLING_CURRENCY: "TEST" } });
  assert.equal(getPricing("draft").input, .01);
  assert.equal(getPricing("draft").currency, "TEST");
  assert.notEqual(getPricing("draft").input, getPricing("chat").input);
});

test("真实数据库与浏览器修复回归（只允许隔离测试库）", { skip: process.env.REPAIR_BROWSER_TEST !== "1", timeout: 120000 }, async t => {
  assert.equal(process.env.PG_DATABASE, "verify_db");
  assert.match(process.env.PG_HOST || "", /^\/tmp\/hiesg-verify\./);
  const base = "http://127.0.0.1:4173";
  const [{ default: POOL }, { default: bcrypt }, { chromium }] = await Promise.all([import("../src/db/pool.mjs"), import("bcryptjs"), import("playwright")]);
  const password = "local-verification-password";
  const username = `repair_${Date.now()}`;
  await POOL.query("INSERT INTO users(username,password_hash,role) VALUES($1,$2,'employee')", [username, await bcrypt.hash(password, 4)]);
  const api = async (url, token, body, method = body ? "POST" : "GET") => {
    const response = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    assert.equal(result.ok, true, `${method} ${url}: ${JSON.stringify(result)}`);
    return result;
  };
  const token = (await api("/api/auth/login", "", { username, password })).token;
  const legacyEntry = await fetch(base + "/esg-report-static-view.html", { redirect: "manual" });
  assert.equal(legacyEntry.status, 302);
  assert.equal(legacyEntry.headers.get("location"), "/");
  const report = (await api("/api/filing/reports", token)).data[0];
  const url = `/api/filing/reports/${report.id}/items/179/context`;
  await api(url, token, { inputs: [{ questionKey: "fact", questionLabel: "事实", answer: "回写后不丢失" }], table: { columns: [{ key: "metric", label: "指标" }, { key: "value", label: "数值" }], rows: [{ metric: "排放量", value: "0" }] } }, "PUT");
  const original = await api(url, token);
  await api(url, token, { inputs: original.inputs, table: original.table }, "PUT");
  assert.equal((await api(url, token)).inputs[0].answer, "回写后不丢失");
  await api(url, token, { table: original.table }, "PUT");
  assert.equal((await api(url, token)).inputs[0].answer, "回写后不丢失");
  await api(url, token, { inputs: original.inputs }, "PUT");
  assert.equal((await api(url, token)).table.rows[0].value, "0");
  assert.equal((await POOL.query("SELECT COUNT(*)::int AS n FROM filing_data WHERE report_id=$1", [report.id])).rows[0].n, 0);
  assert.ok((await api(`/api/filing/reports/${report.id}/preview`, token)).data.rows.some(row => String(row.item_id) === "179"));
  const exported = await fetch(`${base}/api/filing/reports/${report.id}/export`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(exported.status, 200);
  assert.equal(Buffer.from(await exported.arrayBuffer()).subarray(0, 2).toString(), "PK");
  const userId = (await POOL.query("SELECT id FROM users WHERE username = $1", [username])).rows[0].id;
  const { recordUsage } = await import("../src/service/accounting-service.mjs");
  await recordUsage(userId, "draft", { inputTokens: 2, outputTokens: 3 });
  const usage = (await POOL.query("SELECT cost, pricing_snapshot FROM usage_logs WHERE user_id=$1 ORDER BY id DESC LIMIT 1", [userId])).rows[0];
  assert.equal(Number(usage.cost), .08);
  assert.equal(usage.pricing_snapshot.currency, "TEST");
  assert.equal(usage.pricing_snapshot.rate_version.length, 16);
  await api(`/api/filing/reports/${report.id}/listing-place`, token, { listingPlace: "上交所" }, "PATCH");
  assert.equal((await api(`/api/filing/reports/${report.id}/context`, token)).data.listing_place, "上交所");
  await api(`/api/filing/reports/${report.id}`, token, { name: "验收报告" }, "PATCH");
  assert.equal((await api(`/api/filing/reports/${report.id}/context`, token)).data.listing_place, "上交所");
  const save = content => api("/api/filing/", token, { reportId: report.id, items: [{ itemId: "0", pageIndex: 1, l1: "报告编制说明", l2: "范围", itemTitle: "范围", content }] });
  await save("第一次正文"); await save("第二次正文");
  assert.equal((await POOL.query("SELECT revision FROM filing_data WHERE report_id=$1 AND item_id='0'", [report.id])).rows[0].revision, 2);
  const upload = await api(`/api/filing/reports/${report.id}/analyze-file`, token, { fileName: "参考资料.txt", sourceRole: "reference", dataUrl: `data:text/plain;base64,${Buffer.from("仅用于本地验收的参考资料，不代表企业事实，不向外部模型发送数据。").toString("base64")}` });
  for (let i = 0; i < 20; i++) {
    const row = (await api(`/api/filing/reports/${report.id}/sources`, token)).data.find(row => row.id === upload.sourceId);
    if (row.analysisStatus === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await api(`/api/filing/reports/${report.id}/sources`, token)).data.find(row => row.id === upload.sourceId).analysisStatus, "failed");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  const page = await context.newPage(); const errors = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss());
  await page.addInitScript(token => sessionStorage.setItem("chengjian_token", token), token);
  try {
    await page.goto(base); await page.locator("#editor").waitFor(); await page.waitForTimeout(1000);
    const mutations = await page.evaluate(() => new Promise(resolve => { let n = 0; const observer = new MutationObserver(rows => n += rows.length); observer.observe(document.body, { subtree: true, childList: true }); setTimeout(() => { observer.disconnect(); resolve(n); }, 500); }));
    assert.ok(mutations < 50, `静置500ms出现${mutations}次DOM更新`);
    await page.locator("#editor").fill("立即跳转也要保存的正文"); await page.locator("#accountCenter").click(); await page.waitForURL("**/account");
    assert.ok((await api("/api/filing/?reportId=" + report.id, token)).data.some(row => row.content === "立即跳转也要保存的正文"));
    await page.goto(base); await page.locator("#editor").waitFor();
    await page.route("**/api/filing/reports/*/items/*/context", route => route.request().method() === "PUT" ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: "模拟保存失败" }) }) : route.continue());
    await page.locator("#editor").fill("刷新后恢复的未保存正文");
    await page.locator("#accountCenter").click();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.ok(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith("cj_unsaved_"))));
    await page.reload(); await page.locator(".editor-recovery").waitFor();
    await page.unroute("**/api/filing/reports/*/items/*/context");
    await page.locator(".editor-recovery button").first().click();
    await page.locator("#accountCenter").click(); await page.waitForURL("**/account");
    assert.ok((await api("/api/filing/?reportId=" + report.id, token)).data.some(row => row.content === "刷新后恢复的未保存正文"));
    await page.goto(base); await page.locator("#editor").waitFor();
    await page.locator("#createReport").click(); await page.locator(".modal-mask").waitFor(); await page.keyboard.press("Escape"); assert.equal(await page.locator(".modal-mask").count(), 0);
    await page.locator("#professionalOverview").click(); await page.locator(".pc-overview-overlay").waitFor();
    await page.waitForTimeout(250); assert.equal(await page.locator("[data-pc-venue]").getAttribute("data-cji-choice"), "1");
    await page.locator(".pc-venue-field .cji-select-trigger").click();
    await page.keyboard.press("Escape"); assert.equal(await page.locator(".pc-overview-overlay").count(), 1);
    await page.keyboard.press("Escape"); assert.equal(await page.locator(".pc-overview-overlay").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), "professionalOverview");
    await page.locator("#preview").click(); await page.locator(".report-preview-mask iframe").waitFor();
    const frame = page.frames().find(frame => frame !== page.mainFrame()); await frame.waitForSelector(".chapter");
    const centered = await frame.locator(".page").evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return Math.abs(r.left - (innerWidth - r.right)) < 2; }));
    assert.ok(centered.every(Boolean), JSON.stringify(centered));
    await page.keyboard.press("Escape");
    for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(300);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px横向溢出`);
    }
    await page.locator("#mobileActionToggle").click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#mobileActionToggle").getAttribute("aria-expanded"), "false");
    await page.locator("#mobileActionToggle").click();
    await page.locator('[data-mobile-action="upload"]').click();
    assert.ok(await page.locator("#fileAnalysisCard").evaluate(node => node.open));
    assert.ok(await page.locator(".top-file-analysis-panel").isVisible());
    await page.locator("#editor").click();
    const staffName = `staff_${Date.now()}`, clientName = `验收企业_${Date.now()}`;
    const staff = (await POOL.query("INSERT INTO users(username,password_hash,role) VALUES($1,$2,'staff') RETURNING id", [staffName, await bcrypt.hash(password, 4)])).rows[0];
    const client = (await POOL.query("INSERT INTO users(username,password_hash,role,manager_user_id,login_enabled) VALUES($1,$2,'client',$3,FALSE) RETURNING id", [clientName, await bcrypt.hash(password, 4), staff.id])).rows[0];
    const staffToken = (await api("/api/auth/login", "", { username: staffName, password })).token;
    await page.evaluate(({ staffToken, clientId }) => { sessionStorage.clear(); sessionStorage.setItem("chengjian_staff_token", staffToken); sessionStorage.setItem("chengjian_active_client_id", String(clientId)); }, { staffToken, clientId: client.id });
    await page.goto(base); await page.locator("#staffClientSelect").waitFor({ state: "attached" }); await page.locator("#editor").waitFor(); await page.waitForTimeout(600);
    const overlap = await page.locator(".top .brand,#navToggle,.staff-client-switch,#aiToggle,#mobileActionToggle").evaluateAll(nodes => {
      const rects = nodes.map(node => node.getBoundingClientRect());
      return rects.some((a, i) => rects.slice(i + 1).some(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2));
    });
    assert.equal(overlap, false, "员工手机顶栏控件不应相互覆盖");
    await page.locator("#mobileActionToggle").click(); await page.locator('[data-mobile-action="createReport"]').click();
    await page.locator('.report-modal input[name="name"]').fill("首次建档验收");
    await page.locator('.report-modal input[name="companyName"]').fill(clientName);
    await page.locator('.report-modal input[name="industryName"]').fill("制造业");
    const chooser = page.waitForEvent("filechooser");
    await page.locator('.report-modal [type="submit"]').click(); await chooser;
    assert.equal((await api("/api/filing/reports", (await api(`/api/staff/clients/${client.id}/workspace`, staffToken, {})).data.token)).data.length, 1, "首次创建应复用自动空报告");
    assert.ok(await page.locator("#fileAnalysisCard").evaluate(node => node.open));
    await page.locator("#editor").click();
    await page.goto(base + "/ops");
    await page.locator('#form [name="username"]').fill("wang");
    await page.locator('#form [name="password"]').fill(password);
    await page.locator('#form [name="secret"]').fill("local-repair-admin");
    await page.locator("#form button").click(); await page.locator(".team-management-card").waitFor();
    const staffPanel = page.locator(".team-member").filter({ has: page.locator("summary b", { hasText: staffName }) });
    await staffPanel.locator("summary").click();
    await staffPanel.locator("[data-client-save]").click();
    await page.locator(".team-action-notice").waitFor();
    assert.ok(await page.locator(".team-member").filter({ has: page.locator("summary b", { hasText: staffName }) }).evaluate(node => node.open));
    assert.equal(await page.locator("#createClient select").getAttribute("data-cji-choice"), "1");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#createStaff [name="username"]').fill(`new_${Date.now()}`);
    await page.locator('#createStaff [name="password"]').fill(password);
    await page.locator("#createStaff button").click(); await page.getByRole("status").filter({ hasText: "员工已创建" }).waitFor();
    assert.deepEqual(errors, []);
    t.diagnostic(`报告${report.id}；空闲DOM更新${mutations}次；6种宽度验证通过`);
    if (process.env.REPAIR_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.REPAIR_EVIDENCE_DIR}/mobile-fixed.png` });
  } finally { await browser.close(); await POOL.end(); }
});
