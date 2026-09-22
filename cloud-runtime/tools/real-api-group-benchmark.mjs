import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { sliceReportSourceFile } from "../src/db/evidence-file-slicer.mjs";
import { extractCompanyIdentity } from "../src/service/company-identity.mjs";
import { assessGeneratedDraft, buildFastGenerationPlan, formatReviewDraft } from "../src/service/fast-generation-policy.mjs";
import { generate, getModelRuntimeStatus, loadModelConfig } from "../src/service/model-service.mjs";
import { getTemplateItems } from "../src/templates/chengjian-template.mjs";

const args = process.argv.slice(2);
const valueAfter = flag => {
  const index = args.indexOf(flag);
  return index >= 0 ? String(args[index + 1] || "") : "";
};
const pdfPath = path.resolve(valueAfter("--pdf"));
const outputDir = path.resolve(valueAfter("--output") || path.join("tasks", `group-benchmark-${new Date().toISOString().slice(0, 10)}`));
const requestedCompany = valueAfter("--company");
const requestedIds = (valueAfter("--items") || "7,18,22,67,72,102,113,122,135,138").split(",").map(value => value.trim()).filter(Boolean);
if (!pdfPath || pdfPath === path.resolve(".")) throw new Error("请通过 --pdf 提供测试报告路径。");

const keywordSets = {
  "7": ["ESG", "可持续发展", "董事会", "治理", "风险", "监督"],
  "18": ["能源", "新能源", "可再生", "电力", "燃料", "光伏"],
  "22": ["能源", "节能", "车辆", "园区", "用电", "管理"],
  "67": ["气候", "温室气体", "碳", "净零", "SBTi", "转型风险"],
  "72": ["气候", "目标", "范围一", "范围二", "减排", "净零"],
  "102": ["职业健康", "安全", "事故", "工伤", "隐患", "培训"],
  "113": ["创新", "科技", "研发", "专利", "数智", "投入"],
  "122": ["质量", "客户", "服务", "投诉", "满意度", "安全寄递"],
  "135": ["数据安全", "隐私", "客户信息", "网络安全", "目标", "事件"],
  "138": ["供应商", "供应链", "安全", "审核", "采购", "风险"],
};
const numberSignal = /\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|人|人次|小时|次|项|件|万元|亿元|吨|兆瓦时|千瓦时|立方米|个|家|辆)/u;

function evidenceFor(spans, item) {
  const keywords = keywordSets[item.id] || [item.l2];
  return spans.map(span => {
    const excerpt = String(span.excerpt || "");
    const hits = keywords.reduce((count, keyword) => count + Number(excerpt.includes(keyword)), 0);
    return { span, score: hits * 8 + Number(numberSignal.test(excerpt)) * 2 };
  }).filter(row => row.score > 0)
    .sort((left, right) => right.score - left.score || left.span.page_number - right.span.page_number)
    .slice(0, 4)
    .sort((left, right) => left.span.page_number - right.span.page_number)
    .map(row => `【第${row.span.page_number}页】${row.span.excerpt}`)
    .join("\n")
    .slice(0, 5200);
}

function parseModelJson(raw) {
  const source = String(raw || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("分组模型返回不是 JSON 对象。");
  const parsed = JSON.parse(source.slice(start, end + 1));
  if (!Array.isArray(parsed.items)) throw new Error("分组模型返回缺少 items 数组。");
  return parsed.items;
}

function buildPrompt(companyName, items) {
  const tasks = items.map(({ item, evidence }) => ({
    id: item.id,
    title: item.item,
    requirement: item.guidance,
    section: `${item.l1}/${item.l2}`,
    evidence,
    length: buildFastGenerationPlan({ itemTitle: item.item, guidance: item.guidance, tableRows: item.tableTemplate }).type === "complex" ? "650—900字" : "400—650字",
  }));
  return [
    { role: "system", content: `你是上市公司ESG报告编制顾问。一次处理${items.length}个相互独立的披露项，但必须逐项阅读要求和本企业证据后分别写作。只使用当前企业资料，不复制其他企业事实，不补造数字、制度、认证、事故或成效。每项直接回答要求，不以企业简介或‘公司在某某方面’开头，不重复‘在……方面’，不写‘暂未、尚未、待补充、待核实、正在完善’。即使资料不完整，也要利用已有事实写出有业务含义的管理安排、执行动作和结果，不要用缺省声明搪塞。正文不出现标准名称、来源说明、审批提示或引用脚注。每段首行缩进两个汉字，段落之间不留空行。` },
    { role: "user", content: `当前企业：${companyName}\n请为下列${items.length}个披露项分别生成可直接审批的正文。相同企业背景不要在各项重复，正文要有明显的议题差异。严格返回 JSON，不要使用代码围栏，结构为 {"items":[{"id":"披露项编号","content":"正文"}]}，不得遗漏或增加编号。\n\n${JSON.stringify(tasks)}` },
  ];
}

const totalStartedAt = Date.now();
const bytes = await fs.readFile(pdfPath);
const sourceHash = crypto.createHash("sha256").update(bytes).digest("hex");
const parseStartedAt = Date.now();
const parsed = await sliceReportSourceFile({ id: "real-api-group-benchmark", report_id: "real-api-group-benchmark", file_name: path.basename(pdfPath), file_type: "pdf", file_path: pdfPath, source_sha256: sourceHash }, { pythonBin: process.env.PYTHON_BIN || "python", parserTimeoutMs: 900000, maxSegmentChars: 5000, minSegmentChars: 80 });
if (!parsed.quality?.eligible_for_generation) throw new Error("上传文档未达到可生成质量。");
const fullText = parsed.spans.map(span => span.excerpt).join("\n");
const identity = extractCompanyIdentity(fullText);
const companyName = requestedCompany || identity.primary?.legal_name || "";
if (!companyName) throw new Error("无法识别企业名称，请使用 --company 指定。");
const templates = await getTemplateItems();
const selected = requestedIds.map(id => templates.find(item => item.id === id)).filter(Boolean).map(item => ({ item, evidence: evidenceFor(parsed.spans, item) }));
if (selected.length !== requestedIds.length) throw new Error("存在无效披露项编号。");

await loadModelConfig();
const generationStartedAt = Date.now();
const response = await generate("draft", buildPrompt(companyName, selected), { maxTokens: 7600, temperature: 0.32, reasoningEffort: "low", thinkingMode: "disabled", responseFormat: "json_object", timeoutMs: 420000, maxAttempts: 1 });
const returned = parseModelJson(response.text);
const byId = new Map(returned.map(row => [String(row.id), row]));
const results = selected.map(({ item, evidence }) => {
  const content = formatReviewDraft(byId.get(item.id)?.content || "");
  const plan = buildFastGenerationPlan({ itemTitle: item.item, guidance: item.guidance, tableRows: item.tableTemplate, industry: "综合物流服务", companyProfile: fullText.slice(0, 5000) });
  return {
    id: item.id,
    title: item.item,
    content,
    quality: assessGeneratedDraft(content, plan),
    pages: [...new Set([...evidence.matchAll(/【第(\d+)页】/gu)].map(match => Number(match[1])))],
  };
});
const summary = {
  companyName,
  inputFile: pdfPath,
  runtime: getModelRuntimeStatus(),
  parseDurationMs: generationStartedAt - parseStartedAt,
  generationDurationMs: Date.now() - generationStartedAt,
  totalDurationMs: Date.now() - totalStartedAt,
  usage: response.usage,
  quality: { passed: results.filter(row => row.quality.status === "passed").length, total: results.length },
  items: results,
};
const markdown = [
  "# 10项合并生成速度与质量报告", "",
  `企业：${companyName}`, `生成耗时：${summary.generationDurationMs} ms`, `质量通过：${summary.quality.passed}/${summary.quality.total}`, "",
  ...results.flatMap(row => [`## ${row.id}. ${row.title}`, "", row.content, "", `文本检查：${row.quality.status}（${row.quality.score}分）；参考页码：${row.pages.join("、")}`, ""]),
].join("\n");
await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(path.join(outputDir, "result.json"), JSON.stringify(summary, null, 2), "utf8");
await fs.writeFile(path.join(outputDir, "report.md"), markdown, "utf8");
console.log(JSON.stringify({ outputDir, companyName, generationDurationMs: summary.generationDurationMs, totalDurationMs: summary.totalDurationMs, quality: summary.quality, usage: summary.usage, items: results.map(row => ({ id: row.id, status: row.quality.status, score: row.quality.score, issues: row.quality.issues })) }, null, 2));
