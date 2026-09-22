import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { sliceReportSourceFile } from "../src/db/evidence-file-slicer.mjs";
import { extractCompanyIdentity } from "../src/service/company-identity.mjs";
import { assessGeneratedDraft, buildFastGenerationPlan, formatReviewDraft } from "../src/service/fast-generation-policy.mjs";
import { runGenerationBatch } from "../src/service/generation-batch.mjs";
import { generate, getModelRuntimeStatus, loadModelConfig } from "../src/service/model-service.mjs";
import { getTemplateItems } from "../src/templates/chengjian-template.mjs";

const args = process.argv.slice(2);
const valueAfter = flag => {
  const index = args.indexOf(flag);
  return index >= 0 ? String(args[index + 1] || "") : "";
};
const pdfPath = path.resolve(valueAfter("--pdf"));
const outputDir = path.resolve(valueAfter("--output") || path.join("tasks", `quality-smoke-${new Date().toISOString().slice(0, 10)}`));
const requestedCompany = valueAfter("--company");
const requestedIds = (valueAfter("--items") || "7,18,67,102,113").split(",").map(value => value.trim()).filter(Boolean);
const concurrency = Math.max(1, Math.min(8, Number(valueAfter("--concurrency") || 6)));
if (!pdfPath || pdfPath === path.resolve(".")) throw new Error("请通过 --pdf 提供测试报告路径。");

const keywordMap = new Map([
  ["7", ["ESG", "可持续发展", "董事会", "治理", "目标", "风险", "监督"]],
  ["18", ["能源", "新能源", "可再生", "电力", "燃料", "光伏", "车辆", "耗能"]],
  ["67", ["气候", "温室气体", "碳", "净零", "SBTi", "范围一", "范围二", "转型"]],
  ["102", ["职业健康", "安全", "事故", "工伤", "隐患", "培训", "死亡", "损失工时"]],
  ["113", ["创新", "科技", "研发", "专利", "数智", "投入", "产品"]],
]);
const numericWithUnit = /\d+(?:,\d{3})*(?:\.\d+)?\s*(?:%|％|人|人次|小时|天|次|项|件|元|万元|亿元|吨|千克|兆瓦时|千瓦时|立方米|亩|个|家|座|辆|tCO2e)/giu;

function evidenceForItem(spans, item) {
  const keywords = keywordMap.get(String(item.id)) || [item.l2, ...String(item.item || "").match(/[\u4e00-\u9fff]{2,6}/gu) || []];
  return spans.map(span => {
    const excerpt = String(span.excerpt || "");
    const hits = keywords.reduce((count, keyword) => count + (excerpt.includes(keyword) ? 1 : 0), 0);
    const score = hits * 8 + (numericWithUnit.test(excerpt) ? 3 : 0);
    numericWithUnit.lastIndex = 0;
    return { span, score };
  }).filter(row => row.score > 0)
    .sort((left, right) => right.score - left.score || left.span.page_number - right.span.page_number)
    .slice(0, 9)
    .sort((left, right) => left.span.page_number - right.span.page_number)
    .map(row => `【PDF第${row.span.page_number}页】${row.span.excerpt}`)
    .join("\n")
    .slice(0, 12000);
}

function promptFor({ companyName, item, evidence, plan }) {
  const tableInstruction = plan.requiresData
    ? "本项涉及定量或结构化信息，请在正文后附一张紧凑的 Markdown 表格，表内只采用证据中出现的数值、单位和期间。"
    : "优先把证据中与本项直接相关的数量、比例、频次、金额、覆盖率或时间写入正文。";
  return [
    { role: "system", content: "你是上市公司ESG报告编制顾问。只依据用户上传的当前企业报告撰写当前披露项，不使用外部案例事实，不补造数字、制度、认证、事故或成效。直接回答披露要求，不以企业简介或‘公司在某某方面’开头。不得使用‘在……方面’作为分段起手式，不按治理、制度、执行、成效排列固定四段；优先以责任主体、业务动作、流程节点或指标结果开句。不写‘暂未、尚未、待补充、待核实、正在完善’。正文采用自然、专业、针对性的报告语言；每段首行缩进两个汉字，段落之间不留空行。不要输出分析过程、标准名称、来源说明、审批提示或引用脚注。" },
    { role: "user", content: `当前企业：${companyName}\n披露项：${item.item}\n披露要求：${item.guidance}\n章节：${item.l1} / ${item.l2}\n\n从本企业上传报告中检索到的页级证据：\n${evidence}\n\n请形成可直接进入人工审批的完整正文，篇幅约${plan.targetLength}。围绕本披露项组织事实、管理动作和结果，不要把整份企业简介重复一遍。${tableInstruction}只输出最终正文。` },
  ];
}

function markdownReport(summary) {
  const lines = [
    "# 真实 API 披露项质量抽检",
    "",
    `- 企业：${summary.companyName}`,
    `- 模型：${summary.runtime.tasks?.draft?.model || ""}（${summary.runtime.tasks?.draft?.reasoningEffort || ""}）`,
    `- 文档解析：${summary.parse.spanCount} 个证据片段，${summary.parse.durationMs} ms`,
    `- 生成总耗时：${summary.generationDurationMs} ms`,
    `- 通过本地质检：${summary.items.filter(item => item.quality.status === "passed").length}/${summary.items.length}`,
    "",
  ];
  for (const item of summary.items) {
    lines.push(`## ${item.id}. ${item.title}`, "", `耗时：${item.durationMs} ms；质量分：${item.quality.score}；状态：${item.quality.status}`, "", item.content, "", `参考页码：${item.pages.map(page => `第${page}页`).join("、")}`, "");
  }
  return lines.join("\n");
}

const startedAt = Date.now();
const bytes = await fs.readFile(pdfPath);
const sourceHash = crypto.createHash("sha256").update(bytes).digest("hex");
const parseStartedAt = Date.now();
const parsed = await sliceReportSourceFile({
  id: "real-api-quality-smoke",
  report_id: "real-api-quality-smoke",
  file_name: path.basename(pdfPath),
  file_type: "pdf",
  file_path: pdfPath,
  source_sha256: sourceHash,
}, { pythonBin: process.env.PYTHON_BIN || "python", parserTimeoutMs: 900000, maxSegmentChars: 5000, minSegmentChars: 80 });
if (!parsed.quality?.eligible_for_generation) throw new Error(`文档解析质量不足：${JSON.stringify(parsed.quality)}`);
const fullText = parsed.spans.map(span => span.excerpt).join("\n");
const identity = extractCompanyIdentity(fullText);
const companyName = requestedCompany || identity.primary?.legal_name || "";
if (!companyName) throw new Error("无法从报告中识别企业名称；请通过 --company 明确指定后再测试。");

await loadModelConfig();
const runtime = getModelRuntimeStatus();
const templates = await getTemplateItems();
const items = requestedIds.map(id => templates.find(item => String(item.id) === id)).filter(Boolean);
if (items.length !== requestedIds.length) throw new Error("存在无效的披露项编号。");
const generationStartedAt = Date.now();
const generated = await runGenerationBatch(items, async item => {
  const itemStartedAt = Date.now();
  const evidence = evidenceForItem(parsed.spans, item);
  const plan = buildFastGenerationPlan({ itemTitle: item.item, guidance: item.guidance, tableRows: item.tableTemplate, industry: "综合物流服务", companyProfile: fullText.slice(0, 5000) });
  const result = await generate("draft", promptFor({ companyName, item, evidence, plan }), {
    maxTokens: Math.min(plan.maxTokens, 1200),
    temperature: plan.temperature,
    reasoningEffort: "low",
    timeoutMs: 180000,
    maxAttempts: 1,
  });
  const content = formatReviewDraft(result.text);
  return {
    id: item.id,
    title: item.item,
    content,
    durationMs: Date.now() - itemStartedAt,
    quality: assessGeneratedDraft(content, plan),
    pages: [...new Set([...evidence.matchAll(/【PDF第(\d+)页】/gu)].map(match => Number(match[1])))],
    usage: result.usage,
  };
}, { concurrency });
const completedItems = generated.results.map(row => row.status === "fulfilled" ? row.value : ({ id: row.item?.id, title: row.item?.item, error: row.reason?.message || "生成失败", content: "", durationMs: 0, quality: { status: "failed", score: 0, issues: [{ code: "generation_failed", severity: "error", message: row.reason?.message || "生成失败" }] }, pages: [] }));
const summary = {
  companyName,
  identity,
  runtime,
  inputFile: pdfPath,
  totalDurationMs: Date.now() - startedAt,
  generationDurationMs: Date.now() - generationStartedAt,
  concurrency,
  parse: { durationMs: generationStartedAt - parseStartedAt, spanCount: parsed.spans.length, quality: parsed.quality },
  items: completedItems,
};
await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(path.join(outputDir, "result.json"), JSON.stringify(summary, null, 2), "utf8");
await fs.writeFile(path.join(outputDir, "report.md"), markdownReport(summary), "utf8");
console.log(JSON.stringify({ outputDir, companyName, runtime, totalDurationMs: summary.totalDurationMs, generationDurationMs: summary.generationDurationMs, items: completedItems.map(item => ({ id: item.id, status: item.quality.status, score: item.quality.score, durationMs: item.durationMs })) }, null, 2));
