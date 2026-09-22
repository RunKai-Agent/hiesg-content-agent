import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const baseUrl = process.env.HIESG_QA_BASE_URL || "http://111.228.24.171";
const username = `qa_flowchart_branched_${Date.now()}`;
const password = process.env.HIESG_QA_PASSWORD;
if (!password) throw new Error("缺少 HIESG_QA_PASSWORD；禁止在脚本中硬编码测试密码");

async function request(route, options = {}) {
  const response = await fetch(baseUrl + route, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const raw = await response.text();
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch (_) { /* 非 JSON 响应由下方统一报告 */ }
  if (!response.ok || !body?.ok) throw new Error(`${route}: HTTP ${response.status} ${body?.error || "非 JSON 响应"}`);
  return body;
}

const decodeAsset = dataUrl => Buffer.from(String(dataUrl || "").split(",", 2)[1] || "", "base64").toString("utf8");
const assertRich = (svg, label) => {
  const edgeCount = (svg.match(/data-graph-role="edge"/g) || []).length;
  if (!svg.startsWith("<svg") || edgeCount < 8 || !svg.includes('data-graph-role="decision"') || !svg.includes('data-target="review"') || !svg.includes("arrow-feedback")) {
    throw new Error(`${label} 未生成分支、判断、汇聚和反馈回路`);
  }
  return edgeCount;
};

const registration = await request("/api/auth/register", { method: "POST", body: JSON.stringify({ username, password }) });
const auth = { Authorization: `Bearer ${registration.token}` };
const report = await request("/api/filing/reports", {
  method: "POST",
  headers: auth,
  body: JSON.stringify({ name: "快速流程图多风格分支回归测试", reportYear: "2026", reportPeriod: "年度" }),
});
const reportId = report.data.id;
const template = await request("/api/filing/template", { headers: auth });
const cases = ["公司信息", "双重重要性", "能源利用", "水资源", "生物多样性", "气候变化"];
const dynamicItem = template.data.find(row => String(row.item).includes("能源利用") || String(row.l2).includes("能源利用"));
if (!dynamicItem) throw new Error("未找到能源利用动态上下文测试项");
await request(`/api/filing/reports/${reportId}/items/${dynamicItem.id}/context`, {
  method: "PUT",
  headers: auth,
  body: JSON.stringify({
    inputs: [{ key: "qa-boundary", label: "能源边界", answer: "生产基地与办公场所（分支流程图回归测试）" }],
    table: { tables: [{ id: "qa-energy", name: "能源台账（分支流程图回归测试）", columns: [
      { key: "metric", label: "指标 / 披露项" }, { key: "value", label: "报告期数值 / 描述" }, { key: "unit", label: "单位" }, { key: "series", label: "统计期间 / 系列" }, { key: "note", label: "数据口径 / 备注" },
    ], rows: [{ metric: "外购电力", value: "120", unit: "MWh", series: "2026", note: "仅用于回归测试" }] }] },
  }),
});

const results = [];
const expectedStyles = {
  "公司信息": ["clean", "ledger", "dashboard"],
  "双重重要性": ["editorial", "matrix", "seal"],
  "能源利用": ["impact", "nature", "ribbon"],
  "水资源": ["timeline", "impact", "orbit"],
  "生物多样性": ["nature", "orbit", "paper"],
  "气候变化": ["dashboard", "systems", "signal", "terminal"],
};
for (const keyword of cases) {
  const item = template.data.find(row => String(row.item).includes(keyword) || String(row.l2).includes(keyword));
  if (!item) throw new Error(`未找到测试披露项：${keyword}`);
  const payload = { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, mode: "quick", flowTheme: "jade", flowLayout: "horizontal", force: true };
  const generated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify(payload) });
  const svg = decodeAsset(generated.asset?.dataUrl);
  const edgeCount = assertRich(svg, keyword);
  const matchedStyle = expectedStyles[keyword].find(style => generated.asset.prompt.includes(`${style}风格`));
  if (generated.asset.model !== "flowchart-auto-v11.8-case-library" || !generated.asset.prompt.includes("流程图 v11.8") || !matchedStyle) {
    throw new Error(`${keyword} 未命中 v11.8 专属流程库`);
  }
  if (keyword === "能源利用" && (!generated.asset.prompt.includes("外购电力") || !generated.asset.prompt.includes("资料1项") || !generated.asset.prompt.includes("数据行1"))) {
    throw new Error("能源利用流程图未带入资料与数据表上下文");
  }
  const repeated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify({ ...payload, force: false }) });
  if (repeated.reused !== true) throw new Error(`${keyword} 重复生成未复用已落地模板`);
  results.push({ keyword, itemId: item.id, edgeCount, svgBytes: Buffer.byteLength(svg), style: matchedStyle, reused: repeated.reused === true, model: generated.asset.model, prompt: generated.asset.prompt });
}

const manualItem = template.data.find(row => String(row.item).includes("公司信息") || String(row.l2).includes("公司信息"));
if (!manualItem) throw new Error("未找到手动风格切换测试项");
const manualPayload = { reportId, itemId: manualItem.id, itemTitle: manualItem.item, guidance: manualItem.guidance, pageIndex: manualItem.pageIndex, l1: manualItem.l1, l2: manualItem.l2, mode: "quick", flowTheme: "jade", flowLayout: "horizontal", flowStyle: "poster", force: true };
const manualGenerated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify(manualPayload) });
const manualSvg = decodeAsset(manualGenerated.asset?.dataUrl);
 if (!manualSvg.startsWith("<svg") || !manualSvg.includes('data-node-id="quality"') || manualGenerated.asset.model !== "flowchart-auto-v11.8-case-library" || !manualGenerated.asset.prompt.includes("poster风格")) {
  throw new Error("手动流程图风格切换未生效");
}
const manualRepeated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify({ ...manualPayload, force: false }) });
if (manualRepeated.reused !== true) throw new Error("手动风格流程图重复生成未复用");
results.push({ keyword: "手动风格切换", itemId: manualItem.id, edgeCount: (manualSvg.match(/data-graph-role="edge"/g) || []).length, style: "poster", reused: true, model: manualGenerated.asset.model, prompt: manualGenerated.asset.prompt });

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "flowchart-branched-live");
await fs.mkdir(outDir, { recursive: true });
process.stdout.write(JSON.stringify({ ok: true, reportId, tested: results.length, results }));
