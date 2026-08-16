#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { fetchJson, reasoningEffort, responsesEndpoint } from "./openai-compatible.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(ROOT, "hiesg-pages.json");
const TARGET = path.join(ROOT, "hiesg-auto-plan.json");
const REVIEW = path.join(ROOT, "hiesg-api-review.md");
const PROFILE = path.join(ROOT, "company-facts.json");
const STYLE_CORPUS = path.join(ROOT, "hiesg-case-style-corpus.json");
const LEGACY_CASE_REFERENCE = path.join(ROOT, "hiesg-case-reference.json");
const RESULT = path.join(ROOT, "hiesg-style-rewrite-result.json");

function parseArgs(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) result[key] = true;
    else {
      result[key] = next;
      index += 1;
    }
  }
  return result;
}

function clean(value) {
  return String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
}

function stripSectionProgress(value) {
  return clean(value).replace(/\s*[（(](?:已完成|\d+\s*\/\s*\d+)[）)]\s*$/, "");
}

async function readJson(file, fallback = undefined) {
  try {
    return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    if (fallback !== undefined && error.code === "ENOENT") return fallback;
    throw error;
  }
}

function responseText(response) {
  if (typeof response.output_text === "string") return response.output_text;
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("API 响应中没有 output_text。");
}

function parseJsonText(value) {
  const text = String(value || "").trim();
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
    if (fenced) return JSON.parse(fenced);
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("API未返回可解析的JSON文本初稿。");
  }
}

function generationMode(args) {
  if (args.allText || args.rewriteAllText) return "all_text";
  return args.rewriteExisting ? "rewrite_existing" : "draft_empty";
}

function modeLabel(mode) {
  if (mode === "all_text") return "重写现有正文并补齐空白项";
  if (mode === "rewrite_existing") return "重写现有正文";
  return "生成空白项正文";
}

function compactScan(source, mode, fromPage, toPage) {
  return (source.pages || []).flatMap((page) => {
    const pageIndex = Number(page.pageIndex);
    if (pageIndex < fromPage || pageIndex > toPage) return [];
    return (page.cards || []).flatMap((card) => {
      const existing = (card.textBlocks || []).map(clean).filter(Boolean);
      let operationType = "";
      if (mode === "all_text") {
        if (existing.length === 0) operationType = "append_text";
        else if (existing.length === 1) operationType = "replace_text";
        else return [];
      } else if (mode === "rewrite_existing") {
        if (existing.length !== 1) return [];
        operationType = "replace_text";
      } else {
        if (existing.length > 0) return [];
        operationType = "append_text";
      }
      return [{
        pageIndex,
        section: clean(page.section),
        sectionContains: stripSectionProgress(page.section),
        disclosureItem: clean(card.item),
        guidance: clean(card.guidance),
        existingText: existing[0] || "",
        operationType
      }];
    });
  }).filter((item) => item.disclosureItem);
}

function factsText(profile) {
  return Object.entries(profile.facts || {})
    .filter(([key, value]) => clean(key) && clean(value))
    .map(([key, value]) => `${clean(key)}：${clean(value)}`)
    .join("\n");
}

function excerptsFromTopic(topic) {
  return (topic.cases || [])
    .flatMap((caseItem) => (caseItem.descriptions || []).map((text) => ({ caseName: clean(caseItem.name), text: clean(text) })))
    .filter((item) => item.text.length >= 30)
    .slice(0, 10);
}

function limitStyleExcerpts(excerpts, maxChars = 8000) {
  let length = 0;
  const limited = [];
  for (const excerpt of excerpts) {
    const text = excerpt.text.slice(0, 1200);
    if (length + text.length > maxChars) break;
    limited.push({ ...excerpt, text });
    length += text.length;
  }
  return limited;
}

function styleForPage(corpus, pageIndex) {
  const topics = (corpus.topics || []).filter((item) => item.status === "ok");
  const topic = topics.find((item) => Number(item.pageIndex) === Number(pageIndex));
  if (topic) {
    const limited = limitStyleExcerpts(excerptsFromTopic(topic));
    if (limited.length) return { available: true, section: clean(topic.section), excerpts: limited, fallback: false };
  }
  const fallbackExcerpts = topics
    .sort((left, right) => Math.abs(Number(left.pageIndex) - Number(pageIndex)) - Math.abs(Number(right.pageIndex) - Number(pageIndex)))
    .flatMap((item) => excerptsFromTopic(item).map((excerpt) => ({
      ...excerpt,
      caseName: `${clean(item.section) || `第${item.pageIndex}页`}｜${excerpt.caseName}`
    })));
  const limited = limitStyleExcerpts(fallbackExcerpts);
  return {
    available: limited.length > 0,
    section: limited.length ? "跨页优秀案例风格参考" : "",
    excerpts: limited,
    fallback: true
  };
}

const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["operations"],
  properties: {
    operations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["pageIndex", "disclosureItemContains", "shouldApply", "content", "usedFactKeys", "styleNotes", "missingFacts"],
        properties: {
          pageIndex: { type: "integer", minimum: 1 },
          disclosureItemContains: { type: "string" },
          shouldApply: { type: "boolean" },
          content: { type: "string", maxLength: 1800 },
          usedFactKeys: { type: "array", maxItems: 20, items: { type: "string", maxLength: 80 } },
          styleNotes: { type: "string", maxLength: 300 },
          missingFacts: { type: "array", maxItems: 12, items: { type: "string", maxLength: 100 } }
        }
      }
    }
  }
};

async function callApi(apiKey, model, payload, progressLabel = "") {
  const instructions = [
    "你是资深中国企业ESG报告撰稿人。请参照优秀案例的写作层级、语气、段落组织和详略节奏，为目标企业形成原创中文正文。",
    "优秀案例只允许作为风格参照：严禁复制原句、企业名称、制度名称、数字、认证、荣誉、事件结论或其他案例事实。",
    "事实只能来自verifiedCompanyFacts、当前披露项及填报指引。不得根据企业名称、行业常识或案例自行编造具体制度名称、认证、荣誉、数字、处罚、事故、部门名称或绩效结果；但可以基于经营范围写出不含虚构数字的管理边界、责任协同、流程控制、记录留存和风险识别表述。",
    "必须逐项贴合disclosureItem和guidance：披露项问治理就写治理边界和责任链，问环境就写经营环节中的环境管理对象，问员工就写劳务、加工和现场服务相关的人身安全与权益管理，问供应链就写采购、供应商和交付协同，不得跨题发挥。",
    "正文要具体：优先说明与本企业业务链条相关的对象、环节、责任、动作、记录和闭环方式；围绕建筑科技服务、门窗和建筑用金属配件、金属制品、模具、机加工、零部件、工具、建筑材料、工程与销售服务等已知范围展开；避免空泛口号和万能模板。",
    "不要写‘公司将结合’‘正式披露将’‘报告定稿前’‘以经确认资料为准’等占位式未来表达，也不要把披露项机械复述进句子。",
    "所有输入披露项都必须返回shouldApply=true并生成正文；不要因为员工人数、收入、金额、比例、认证、处罚、事故、目标完成等资料缺失而跳过。涉及缺失量化资料时，在正文中用管理边界、流程安排和“未提供经核实量化数据，不披露具体数值”的方式处理，绝不编造数字或结论。missingFacts通常为空数组。",
    "对具备充分事实的治理、流程、风险识别、合规边界和业务实践类问题，写成约180–450字、2–3个自然段；使用优秀案例式的清晰结构和专业但自然的报告语言。",
    "每个输入披露项必须恰好返回一项，pageIndex和disclosureItemContains必须原样返回。"
  ].join("\n");
  const input = [{ role: "user", content: [{ type: "input_text", text: JSON.stringify(payload) }] }];
  const heartbeat = (seconds) => {
    console.log(`${progressLabel}AI 正在撰写中……已等待 ${seconds} 秒（模型输出前不会产生增量内容，属正常现象）`);
  };
  try {
    const response = await fetchJson(apiKey, responsesEndpoint(), {
      method: "POST",
      onProgress: heartbeat,
      body: JSON.stringify({
        model,
        reasoning: { effort: reasoningEffort() },
        instructions,
        input,
        text: { format: { type: "json_schema", name: "hiesg_case_style_rewrite", strict: true, schema: outputSchema } },
        store: false
      })
    });
    return parseJsonText(responseText(response));
  } catch (error) {
    if (!/HTTP (?:400|422)|json_schema|text\.format|reasoning|unsupported/i.test(error.message)) throw error;
    console.log("[API_STYLE_FALLBACK] 服务商不完全支持严格结构化参数，改用兼容JSON模式重试一次。");
    const response = await fetchJson(apiKey, responsesEndpoint(), {
      method: "POST",
      onProgress: heartbeat,
      body: JSON.stringify({
        model,
        instructions: `${instructions}\n只返回符合字段结构的JSON对象，不要使用Markdown。`,
        input,
        store: false
      })
    });
    return parseJsonText(responseText(response));
  }
}

function longOverlap(content, style, length = 32) {
  const target = clean(content).replace(/[，。；：、“”‘’（）()\s]/g, "");
  if (target.length < length) return "";
  for (const excerpt of style.excerpts || []) {
    const source = clean(excerpt.text).replace(/[，。；：、“”‘’（）()\s]/g, "");
    for (let index = 0; index <= target.length - length; index += 1) {
      const fragment = target.slice(index, index + length);
      if (source.includes(fragment)) return fragment;
    }
  }
  return "";
}

function validateGenerated(generated, items, profile, style) {
  const operations = generated.operations || [];
  const expected = new Map(items.map((item) => [`${item.pageIndex}\u241f${item.disclosureItem}`, item]));
  const actual = new Set();
  const allowedText = `${factsText(profile)}\n${items.map((item) => `${item.disclosureItem}\n${item.guidance}`).join("\n")}`;
  for (const operation of operations) {
    const key = `${operation.pageIndex}\u241f${clean(operation.disclosureItemContains)}`;
    if (!expected.has(key) || actual.has(key)) throw new Error("API输出与输入披露项未保持一一对应。");
    actual.add(key);
    if (!operation.shouldApply) {
      operation.content = "";
      if (!(operation.missingFacts || []).length) throw new Error("跳过项未说明缺失的企业事实。");
      continue;
    }
    const content = clean(operation.content);
    if (content.length < 80 || content.length > 1800) throw new Error(`第 ${operation.pageIndex} 页正文长度不符合要求。`);
    if (/(TODO|TBD|请填写|请替换|待核验|待补充|报告定稿前|正式披露将|公司将结合|以经确认.{0,12}为准)/i.test(content)) {
      throw new Error(`第 ${operation.pageIndex} 页仍含模板化或占位式表达。`);
    }
    const overlap = longOverlap(content, style);
    if (overlap) throw new Error(`生成正文与优秀案例存在过长连续重复（${overlap}），已停止以避免复制。`);
    const numericTokens = content.match(/[A-Za-z]*\d+(?:[.,]\d+)?[%％A-Za-z:-]*/g) || [];
    const unsupported = numericTokens.find((token) => !allowedText.includes(token));
    if (unsupported) throw new Error(`生成正文出现未经企业事实或填报指引支持的数字/编号：${unsupported}`);
    const usedKeys = operation.usedFactKeys || [];
    const availableKeys = new Set(Object.keys(profile.facts || {}));
    if (usedKeys.some((keyName) => !availableKeys.has(keyName))) throw new Error("API声称使用了企业事实库中不存在的字段。");
    operation.content = content;
  }
  if (actual.size !== expected.size || [...expected.keys()].some((key) => !actual.has(key))) {
    throw new Error("API未对每个输入披露项返回结果。");
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const sourceFile = path.resolve(args.source || SOURCE);
  const targetFile = path.resolve(args.target || TARGET);
  const model = clean(args.model || "gpt-5.5");
  const mode = generationMode(args);
  const rewriteExisting = mode === "rewrite_existing";
  const allText = mode === "all_text";
  const source = await readJson(sourceFile);
  const profile = await readJson(path.resolve(args.profile || PROFILE), { facts: {} });
  const corpus = await readJson(path.resolve(args.styleCorpus || STYLE_CORPUS), { topics: [] });
  const legacyReference = await readJson(LEGACY_CASE_REFERENCE, {});
  if (legacyReference.pageIndex && (legacyReference.cases || []).length
    && !(corpus.topics || []).some((item) => Number(item.pageIndex) === Number(legacyReference.pageIndex))) {
    corpus.topics = [...(corpus.topics || []), {
      pageIndex: Number(legacyReference.pageIndex),
      section: clean(legacyReference.section),
      cases: legacyReference.cases,
      status: "ok",
      source: "单页优秀案例扫描缓存"
    }];
  }
  const pageNumbers = (source.pages || []).map((page) => Number(page.pageIndex)).filter(Number.isInteger);
  const defaultLastPage = pageNumbers.length ? Math.max(...pageNumbers) : 1;
  const fromPage = Number(args.fromPage || 1);
  const toPage = Number(args.toPage || defaultLastPage);
  const items = compactScan(source, mode, fromPage, toPage);
  const profileFacts = Object.entries(profile.facts || {}).filter(([key, value]) => clean(key) && clean(value));
  if (args.selfTest) {
    console.log(JSON.stringify({
      status: "ok",
      mode,
      targets: items.length,
      replaceTargets: items.filter((item) => item.operationType === "replace_text").length,
      appendTargets: items.filter((item) => item.operationType === "append_text").length,
      fromPage,
      toPage,
      verifiedFacts: profileFacts.length,
      stylePages: (corpus.topics || []).filter((item) => item.status === "ok").length,
      model,
      endpoint: responsesEndpoint(),
      reasoningEffort: reasoningEffort()
    }));
    return;
  }
  if (profileFacts.length < 4) {
    throw new Error("企业事实库不足：至少填写并保存4项经核实事实（必须包含主营业务和主要经营环节）后再生成。 ");
  }
  const apiKey = process.env.OPENAI_API_KEY || "";
  if (!apiKey) throw new Error("未设置 API Key。请在软件侧栏安全保存后重试。");
  if (!items.length) throw new Error(allText ? "指定范围没有可安全处理的单一正文或空白披露项。" : (rewriteExisting ? "指定范围没有可安全重写的单一正文。" : "指定范围没有空白披露项。"));

  const byPage = new Map();
  for (const item of items) {
    if (!byPage.has(item.pageIndex)) byPage.set(item.pageIndex, []);
    byPage.get(item.pageIndex).push(item);
  }
  const allGenerated = [];
  const skippedNoStyle = [];
  let pageCounter = 0;
  for (const [pageIndex, pageItems] of byPage.entries()) {
    pageCounter += 1;
    const style = styleForPage(corpus, pageIndex);
    if (!style.available) {
      for (const item of pageItems) skippedNoStyle.push({ ...item, reason: "该页尚未扫描到优秀案例风格素材" });
      console.log(`[STYLE ${pageCounter}/${byPage.size}] 第 ${pageIndex} 页无案例风格缓存，已列入缺失清单。`);
      continue;
    }
    const styleNote = style.fallback ? "跨页参考" : "本页参考";
    console.log(`[STYLE ${pageCounter}/${byPage.size}] 第 ${pageIndex} 页：${styleNote} ${style.excerpts.length} 段案例风格，生成 ${pageItems.length} 项……`);
    const payload = {
      verifiedCompanyFacts: profile.facts,
      companyFactsSource: clean(profile.sourceNote),
      styleReference: style,
      disclosureItems: pageItems.map((item) => ({
        pageIndex: item.pageIndex,
        section: item.section,
        disclosureItem: item.disclosureItem,
        guidance: item.guidance,
        currentText: item.existingText
      }))
    };
    const generated = await callApi(apiKey, model, payload, `[页面 ${pageCounter}/${byPage.size}｜第 ${pageIndex} 页] `);
    validateGenerated(generated, pageItems, profile, style);
    allGenerated.push(...generated.operations.map((operation) => ({ ...operation, styleSection: style.section })));
    console.log(`[页面 ${pageCounter}/${byPage.size}] 第 ${pageIndex} 页 API 生成完成：${generated.operations.length} 项。`);
  }

  const sourceMap = new Map(items.map((item) => [`${item.pageIndex}\u241f${item.disclosureItem}`, item]));
  const operations = [];
  const skippedMissingFacts = [];
  for (const generated of allGenerated) {
    const sourceItem = sourceMap.get(`${generated.pageIndex}\u241f${clean(generated.disclosureItemContains)}`);
    if (!generated.shouldApply) {
      skippedMissingFacts.push({ ...generated, section: sourceItem?.section || "" });
      continue;
    }
    const operationType = sourceItem.operationType || (rewriteExisting ? "replace_text" : "append_text");
    const replacing = operationType === "replace_text";
    const stable = `${operationType}\u241f${generated.pageIndex}\u241f${generated.disclosureItemContains}`;
    operations.push({
      id: `api_style_${crypto.createHash("sha256").update(stable).digest("hex").slice(0, 16)}`,
      enabled: false,
      pageIndex: generated.pageIndex,
      sectionContains: sourceItem.sectionContains,
      disclosureItemContains: sourceItem.disclosureItem,
      type: operationType,
      content: generated.content,
      expectedExistingText: replacing ? sourceItem.existingText : "",
      reviewStatus: "待审核",
      evidence: `企业事实字段：${(generated.usedFactKeys || []).join("、") || "披露项及填报指引"}；参考${generated.styleSection || "本页"}优秀案例的结构与语气，未复制案例事实或原句。`,
      notes: generated.styleNotes || "请逐项核对企业事实后再批准。"
    });
  }
  const plan = {
    $schema: "./hiesg-plan.schema.json",
    version: 1,
    description: `由 Responses API（${model}）按优秀案例风格和企业事实库${modeLabel(mode)}；可执行 ${operations.length} 项，默认待审核。`,
    operations
  };
  await fs.writeFile(targetFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  const result = {
    version: 2,
    generatedAt: new Date().toISOString(),
    mode,
    model,
    fromPage,
    toPage,
    executable: operations.length,
    replaceTargets: operations.filter((item) => item.type === "replace_text").length,
    appendTargets: operations.filter((item) => item.type === "append_text").length,
    skippedMissingFacts,
    skippedNoStyle,
    planFile: targetFile
  };
  await fs.writeFile(RESULT, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  const review = [
    "# 优秀案例风格·企业化正文复核单",
    "",
    `- 模型：${model}`,
    `- 模式：${modeLabel(mode)}`,
    `- 页码：第 ${fromPage}–${toPage} 页`,
    `- 可执行：${operations.length} 项（全部待审核、未启用）`,
    `- 其中替换已有正文：${operations.filter((item) => item.type === "replace_text").length} 项`,
    `- 其中补齐空白正文：${operations.filter((item) => item.type === "append_text").length} 项`,
    `- 因企业事实不足跳过：${skippedMissingFacts.length} 项`,
    `- 因尚无案例风格缓存跳过：${skippedNoStyle.length} 项`,
    "- 案例只迁移结构和语气；程序已检查长句重复、占位话术和无依据数字。",
    "",
    ...operations.flatMap((item) => [
      `## 第 ${item.pageIndex} 页｜${item.disclosureItemContains}`,
      "",
      `栏目：${item.sectionContains}`,
      "",
      item.type === "replace_text" ? `原文：${item.expectedExistingText}` : "原文：空白",
      "",
      `改写：${item.content}`,
      "",
      `依据：${item.evidence}`,
      "",
      `复核：${item.notes}`,
      ""
    ]),
    ...(skippedMissingFacts.length ? [
      "# 因事实不足未生成",
      "",
      ...skippedMissingFacts.flatMap((item) => [
        `- 第 ${item.pageIndex} 页｜${item.disclosureItemContains}`,
        `  需要：${(item.missingFacts || []).join("；")}`
      ]),
      ""
    ] : []),
    ...(skippedNoStyle.length ? [
      "# 尚未扫描案例风格的页面",
      "",
      ...skippedNoStyle.map((item) => `- 第 ${item.pageIndex} 页｜${item.disclosureItem}`),
      ""
    ] : [])
  ].join("\n");
  await fs.writeFile(REVIEW, review, "utf8");
  console.log(`[STYLE_RESULT] 可执行 ${operations.length} 项；事实不足跳过 ${skippedMissingFacts.length} 项；无案例风格跳过 ${skippedNoStyle.length} 项。`);
  console.log(`重写计划：${targetFile}`);
  console.log(`复核文件：${REVIEW}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
