const baseUrl = process.env.HIESG_QA_BASE_URL || "http://111.228.24.171";
const username = `qa_flowchart_content_${Date.now()}`;
const password = process.env.HIESG_QA_PASSWORD;
if (!password) throw new Error("缺少 HIESG_QA_PASSWORD；禁止在脚本中硬编码测试密码");

async function request(route, options = {}) {
  const response = await fetch(baseUrl + route, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const raw = await response.text();
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch (_) { /* 统一按接口错误处理 */ }
  if (!response.ok || !body?.ok) throw new Error(`${route}: HTTP ${response.status} ${body?.error || "非 JSON 响应"}`);
  return body;
}

const decodeAsset = dataUrl => Buffer.from(String(dataUrl || "").split(",", 2)[1] || "", "base64").toString("utf8");
const contentCases = [
  { name: "碳目标", keywords: ["碳达峰", "碳中和", "净零排放", "减排目标"], steps: ["核定基准年", "盘点排放源", "设定阶段目标"], styles: ["systems", "dashboard", "ribbon"] },
  { name: "水风险", keywords: ["水资源风险", "水风险", "水压力"], steps: ["识别取水点", "评估依赖", "确定用水边界"], styles: ["orbit", "impact", "ledger"] },
  { name: "大气污染物", keywords: ["大气污染物", "废气排放"], steps: ["识别废气来源", "确定污染因子", "采集运行"], styles: ["signal", "compliance", "poster"] },
  { name: "供应商尽调", keywords: ["供应商尽职调查", "供应链尽职调查", "供应商审核"], steps: ["按采购类别", "开展准入调查", "评估劳动"], styles: ["ledger", "matrix", "paper"] },
  { name: "员工多元", keywords: ["员工多元", "性别多样性", "多元化与平等"], steps: ["确认员工结构", "分析性别", "识别平等机会"], styles: ["editorial", "orbit", "ribbon"] },
  { name: "客户安全", keywords: ["客户健康与安全", "消费者安全", "产品召回"], steps: ["识别产品用途", "落实设计", "监测投诉"], styles: ["compliance", "signal", "clean"] },
  { name: "董事会组成", keywords: ["董事会多元化", "董事会独立性", "董事会组成"], steps: ["核对董事会组成", "评估独立性", "明确委员会"], styles: ["seal", "matrix", "dashboard"] },
  { name: "举报保护", keywords: ["举报保护", "举报机制", "申诉渠道"], steps: ["建立安全", "登记诉求", "调查事实"], styles: ["compliance", "signal", "seal"] },
  { name: "社区影响", keywords: ["社区影响", "受影响社区", "社区参与"], steps: ["识别运营点", "开展沟通", "评估影响范围"], styles: ["orbit", "ribbon", "poster"] },
  { name: "业务连续性", keywords: ["业务连续性", "运营中断", "灾害应对"], steps: ["识别关键业务", "评估供应", "确定恢复优先级"], styles: ["dashboard", "systems", "signal"] },
];

const registration = await request("/api/auth/register", { method: "POST", body: JSON.stringify({ username, password }) });
const auth = { Authorization: `Bearer ${registration.token}` };
const report = await request("/api/filing/reports", { method: "POST", headers: auth, body: JSON.stringify({ name: "专属流程库内容回归测试", reportYear: "2026", reportPeriod: "年度" }) });
const reportId = report.data.id;
const template = await request("/api/filing/template", { headers: auth });
const selected = contentCases.map(test => ({ test, item: template.data.find(row => test.keywords.some(keyword => `${row.item} ${row.l1 || ""} ${row.l2 || ""}`.includes(keyword))) })).filter(row => row.item);
if (!selected.length) throw new Error("线上目录中没有可用于专属流程回归的细分主题");

const results = [];
for (const { test, item } of selected) {
  const payload = { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, mode: "quick", flowTheme: "jade", flowLayout: "horizontal", force: true };
  const generated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify(payload) });
  const svg = decodeAsset(generated.asset?.dataUrl);
  const edgeCount = (svg.match(/data-graph-role="edge"/g) || []).length;
  const matchedStyle = test.styles.find(style => generated.asset.prompt.includes(`${style}风格`));
  const matchedStep = test.steps.find(step => generated.asset.prompt.includes(step));
  if (!svg.startsWith("<svg") || edgeCount !== 17 || !svg.includes('data-node-id="quality"') || !svg.includes("arrow-feedback") || !matchedStyle || !matchedStep || generated.asset.model !== "flowchart-auto-v11.8-case-library") {
    throw new Error(`${test.name} 未命中专属流程：${generated.asset.prompt}`);
  }
  const repeated = await request("/api/filing/generate-flowchart", { method: "POST", headers: auth, body: JSON.stringify({ ...payload, force: false }) });
  if (repeated.reused !== true) throw new Error(`${test.name} 重复生成未复用`);
  results.push({ name: test.name, itemId: item.id, style: matchedStyle, edgeCount, reused: true });
}

process.stdout.write(JSON.stringify({ ok: true, reportId, tested: results.length, skipped: contentCases.length - selected.length, skippedNames: contentCases.filter(test => !selected.some(row => row.test.name === test.name)).map(test => test.name), results }));
