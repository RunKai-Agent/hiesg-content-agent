#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PAGES_FILE = path.join(ROOT, "hiesg-pages.json");
const SINGLE_GENERATOR = path.join(ROOT, "api-artifact-generator.mjs");
const SINGLE_RESULT = path.join(ROOT, "hiesg-api-artifact-result.json");
const SINGLE_PLAN = path.join(ROOT, "hiesg-api-artifact-plan.json");
const OUTPUT_DIR = path.join(ROOT, "batch-artifacts");
const REQUEST_DIR = path.join(OUTPUT_DIR, "requests");
const CACHE_DIR = path.join(OUTPUT_DIR, "cache");
const RESULT_FILE = path.join(ROOT, "hiesg-batch-artifact-result.json");
const PLAN_FILE = path.join(ROOT, "hiesg-batch-artifact-plan.json");
const REVIEW_FILE = path.join(ROOT, "API批量图表复核.md");
const BATCH_VERSION = 2;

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

function stableHash(value, length = 20) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, length);
}

function stripSectionProgress(section) {
  return clean(section).replace(/\s*[（(](?:已完成|\d+\s*\/\s*\d+)[）)]\s*$/, "");
}

function hasExistingTable(card) {
  return (card.tables || []).some((table) => {
    if (clean(table?.title)) return true;
    return (table?.matrix || []).flat().some((cell) => clean(cell));
  });
}

function hasExistingFlowchart(card) {
  return Array.isArray(card.flowcharts) && card.flowcharts.length > 0;
}

// 披露项的填报指引决定它需要什么形态：流程/步骤/环节类条目才配流程图，
// 指标/数据/表格类条目才配管理表；两类互斥，文字描述类两者都不配，
// 避免与网页需求不对应。
function modeFitsCard(mode, card) {
  const text = `${clean(card.item)}\n${clean(card.guidance)}`;
  const wantsFlow = /流程|步骤|环节|路径|工序/.test(text);
  const wantsTable = /表格|指标|数据|一览|清单|明细|量化|数值/.test(text);
  if (mode === "flowchart") return { fits: wantsFlow && !wantsTable, reason: "填报指引未要求流程说明，或该条目更适合表格/文字" };
  return { fits: wantsTable && !wantsFlow, reason: "填报指引未要求表格或指标类内容，或该条目更适合流程图/文字" };
}

function selectTargets(pages, mode, fromPage, toPage, skipExisting) {
  const selected = [];
  const skipped = [];
  for (const page of pages) {
    const pageIndex = Number(page.pageIndex);
    if (!Number.isInteger(pageIndex) || pageIndex < fromPage || pageIndex > toPage) continue;
    for (const card of page.cards || []) {
      const disclosureItem = clean(card.item);
      if (!disclosureItem) continue;
      const modeFit = modeFitsCard(mode, card);
      const alreadyExists = mode === "table" ? hasExistingTable(card) : hasExistingFlowchart(card);
      const target = {
        pageIndex,
        section: clean(page.section),
        disclosureItem,
        guidance: clean(card.guidance),
        sourceContent: (Array.isArray(card.textBlocks) ? card.textBlocks : [])
          .map(clean)
          .filter(Boolean)
          .join("\n")
          .slice(0, 16000),
        sourceTables: (Array.isArray(card.tables) ? card.tables : [])
          .map((table) => ({
            title: clean(table?.title),
            matrix: (Array.isArray(table?.matrix) ? table.matrix : [])
              .filter((row) => Array.isArray(row) && row.some((cell) => clean(cell)))
              .map((row) => row.map(clean))
          }))
          .filter((table) => table.matrix.length)
          .slice(0, 8),
        sourceFlowcharts: Array.isArray(card.flowcharts) ? card.flowcharts.slice(0, 4) : [],
        existing: alreadyExists
      };
      if (!modeFit.fits) {
        skipped.push(target);
        console.log(`[过滤] 第 ${pageIndex} 页｜${disclosureItem.slice(0, 30)} → ${modeFit.reason}，跳过${mode === "table" ? "管理表" : "流程图"}模式。`);
        continue;
      }
      if (skipExisting && alreadyExists) skipped.push(target);
      else selected.push(target);
    }
  }
  return { selected, skipped };
}

function operationId(mode, target) {
  return `batch_${mode}_${stableHash(`${mode}\u241f${target.pageIndex}\u241f${target.disclosureItem}`, 18)}`;
}

function cacheSignature(mode, model, request, mock) {
  return stableHash(JSON.stringify({ version: BATCH_VERSION, mode, model, request, mock: Boolean(mock) }), 32);
}

function sourceGroundingText(request) {
  return [
    request?.disclosureItem,
    request?.guidance,
    request?.sourceContent,
    JSON.stringify(request?.sourceTables || []),
    JSON.stringify(request?.sourceFlowcharts || [])
  ].map(clean).join("\n").toLowerCase();
}

function validateSourceGrounding(values, request) {
  const source = sourceGroundingText(request);
  const numericTokens = /\d+(?:[.,]\d+)?(?:\s*[%％]|\s*(?:万元|亿元|吨|千克|人次|人|项|件|家|年|月|日))?/g;
  const sensitivePhrases = /(零事故|无事故|未发生|获得认证|通过认证|受到处罚|未受处罚|同比|环比)/g;
  const ungrounded = [];
  for (const value of values) {
    const text = String(value || "");
    for (const token of text.match(numericTokens) || []) {
      if (!source.includes(token.toLowerCase())) ungrounded.push(token);
    }
    for (const phrase of text.match(sensitivePhrases) || []) {
      if (!source.includes(phrase.toLowerCase())) ungrounded.push(phrase);
    }
  }
  return [...new Set(ungrounded)];
}

function validateSafeArtifact(result, mode, request) {
  const placeholders = /(请填写|请替换|待核验|待补充|TBD|TODO)/i;
  const values = [];
  if (mode === "table") {
    const table = result.managementTable || {};
    if (!table.enabled || !table.title || !Array.isArray(table.headers) || !Array.isArray(table.rows)) {
      throw new Error("API未生成可用管理表。");
    }
    values.push(table.title, ...table.headers, ...table.rows.flat());
  } else {
    const flow = result.flowchart || {};
    if (!flow.enabled || !flow.title || !Array.isArray(flow.steps) || flow.steps.length < 4 || flow.steps.length > 6) {
      throw new Error("API未生成可用的4–6步流程图。");
    }
    values.push(flow.title, ...flow.steps);
  }
  if (values.some((value) => placeholders.test(String(value)))) throw new Error("生成内容包含占位词，批量任务已停止。 ");
  const ungrounded = validateSourceGrounding(values, request);
  if (ungrounded.length) throw new Error(`生成内容包含网站来源未出现的量化或结果性表述（${ungrounded.join("、")}），批量任务已停止。`);
}

async function readJson(file, fallback = undefined) {
  try {
    return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    if (fallback !== undefined && error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.rename(temporary, file).catch(async () => {
    await fs.rm(file, { force: true });
    await fs.rename(temporary, file);
  });
}

async function cachedArtifact(cacheFile, signature, mode) {
  const cached = await readJson(cacheFile, null);
  if (!cached || cached.signature !== signature || !cached.result || !cached.operation) return null;
  if (mode === "flowchart") {
    try {
      const stats = await fs.stat(path.resolve(cached.operation.file || ""));
      if (!stats.isFile()) return null;
    } catch {
      return null;
    }
  }
  return cached;
}

const STYLE_POOL = ["timeline", "staircase", "swimlane", "cycle", "cards", "radial"];
const THEME_POOL = ["esg", "ocean", "forest", "gold", "violet"];

async function loadWebsiteTemplates() {
  try {
    const data = JSON.parse(await fs.readFile(path.join(ROOT, "hiesg-card-templates.json"), "utf8"));
    const lookup = new Map();
    for (const card of data.cards || []) {
      const key = clean(card.item);
      if (!key || !(card.templates || []).length) continue;
      lookup.set(key, (card.templates || []).slice(0, 3).map((template) => ({
        source: clean(template.source).slice(0, 24),
        title: clean(template.title).slice(0, 60),
        headers: (template.tables || []).flatMap((table) => (table.headers || []).map(clean)).filter(Boolean).slice(0, 8),
        rows: (template.tables || []).flatMap((table) => (table.rows || []).map((row) => row.map((cell) => cell.slice(0, 40)))).slice(0, 8),
        textExcerpt: clean(template.text).slice(0, 400)
      })));
    }
    console.log(`[模板库] 已加载 ${lookup.size} 个披露项的网站参考模板（hiesg-card-templates.json）。`);
    return lookup;
  } catch {
    console.log("[模板库] 未找到 hiesg-card-templates.json，将按自由风格生成（可先运行 node hiesg-card-templates.mjs 提取网站模板）。");
    return new Map();
  }
}

async function generateOne(args, target, index, total, templateLookup) {
  const mode = args.mode;
  const websiteTemplates = templateLookup.get(target.disclosureItem) || [];
  const styleSeed = stableHash(`${mode}\u241f${target.pageIndex}\u241f${target.disclosureItem}`, 12);
  const styleIndex = Number.parseInt(styleSeed, 36) || 0;
  const request = {
    pageIndex: target.pageIndex,
    section: target.section,
    disclosureItem: target.disclosureItem,
    guidance: target.guidance,
    sourceContent: target.sourceContent,
    sourceTables: target.sourceTables,
    sourceFlowcharts: target.sourceFlowcharts,
    websiteTemplates,
    mode: mode === "table" ? "table" : "flowchart",
    userInstructions: clean(args.instructions || (mode === "table"
      ? (websiteTemplates.length
        ? "网站已为该披露项提供参考模板：必须沿用模板的表头结构与列口径，行内容结合公司实际情况改写，保持模板的专业措辞风格；来源未出现的事实不要新增"
        : "以网站当前披露正文和表格为主要依据，生成与实际披露内容一致的管理结构；无参考模板时自行设计专业且多样的表格结构（列数、组织视角随披露项变化，避免千篇一律）；来源未出现的事实不要新增")
      : "以网站当前披露正文和表格为主要依据，提取其中实际出现的业务或管理动作，生成4–6步简洁单线流程；节点措辞随披露项特点变化，避免套用同一模板；来源未出现的事实不要新增")),
    visualStyle: clean(args.visualStyle) || STYLE_POOL[styleIndex % STYLE_POOL.length],
    colorTheme: clean(args.colorTheme) || THEME_POOL[(styleIndex >> 2) % THEME_POOL.length]
  };
  const key = stableHash(`${mode}\u241f${target.pageIndex}\u241f${target.disclosureItem}`, 24);
  const requestFile = path.join(REQUEST_DIR, `${key}.json`);
  const cacheFile = path.join(CACHE_DIR, `${key}.json`);
  const signature = cacheSignature(mode, args.model, request, args.mock);
  const cached = await cachedArtifact(cacheFile, signature, mode);
  if (cached && !args.force) {
    console.log(`[BATCH ${index}/${total}] 复用API缓存：第 ${target.pageIndex} 页｜${target.disclosureItem}`);
    return { ...cached, reused: true };
  }

  await writeJsonAtomic(requestFile, request);
  console.log(`[BATCH ${index}/${total}] 调用API：第 ${target.pageIndex} 页｜${target.disclosureItem}`);
  const childArgs = [SINGLE_GENERATOR, "--request", requestFile, "--model", args.model];
  if (args.mock) childArgs.push("--mock");
  const execution = await execFileAsync(process.execPath, childArgs, {
    cwd: ROOT,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
    env: process.env
  });
  process.stdout.write(execution.stdout || "");
  const result = await readJson(SINGLE_RESULT);
  const generatedPlan = await readJson(SINGLE_PLAN);
  const operation = (generatedPlan.operations || []).find((item) => item.type === (mode === "table" ? "management_table" : "flowchart_upload"));
  if (!operation) throw new Error(`第 ${target.pageIndex} 页未生成${mode === "table" ? "管理表" : "流程图"}操作。`);
  validateSafeArtifact(result, mode, request);
  operation.id = operationId(mode, target);
  operation.enabled = true;
  operation.reviewStatus = "已审核";
  operation.sectionContains = stripSectionProgress(target.section);
  operation.disclosureItemContains = target.disclosureItem;
  operation.evidence = "用户在批量任务确认框中授权；API草案已通过结构、占位词、数字和未经核验结论拦截。";
  operation.notes = mode === "table"
    ? "批量生成的通用管理表；实时发现该披露项已有管理表时自动跳过；程序不提交、不发布报告。"
    : "批量生成的简洁流程图；实时发现该披露项已有流程图时自动跳过；程序不提交、不发布报告。";
  if (mode === "table") operation.skipIfAnyTable = true;
  const artifact = {
    signature,
    generatedAt: new Date().toISOString(),
    model: args.model,
    request,
    result,
    operation
  };
  await writeJsonAtomic(cacheFile, artifact);
  return artifact;
}

function reviewSection(artifact, index) {
  const request = artifact.request;
  const result = artifact.result;
  const lines = [
    `## ${index}. 第 ${request.pageIndex} 页｜${request.disclosureItem}`,
    "",
    `- 缓存：${artifact.reused ? "已复用" : "本次新生成"}`,
    `- 状态：已纳入批量执行计划`,
    ""
  ];
  if (result.managementTable?.enabled) {
    const table = result.managementTable;
    lines.push(`表名：${table.title}`, "", `| ${table.headers.join(" | ")} |`, `| ${table.headers.map(() => "---").join(" | ")} |`);
    lines.push(...table.rows.map((row) => `| ${row.join(" | ")} |`), "");
  }
  if (result.flowchart?.enabled) {
    lines.push(`流程图：${result.flowchart.title}`, "");
    lines.push(...result.flowchart.steps.map((step, stepIndex) => `${stepIndex + 1}. ${step}`), "");
  }
  return lines;
}

async function main() {
  const rawArgs = parseArgs(process.argv);
  const mode = rawArgs.mode === "table" ? "table" : rawArgs.mode === "flowchart" ? "flowchart" : "";
  if (!mode) throw new Error("--mode 只能是 table 或 flowchart。");
  const fromPage = Number(rawArgs.fromPage);
  const toPage = Number(rawArgs.toPage);
  if (!Number.isInteger(fromPage) || !Number.isInteger(toPage) || fromPage < 1 || fromPage > toPage) {
    throw new Error("页码范围无效。");
  }
  const model = clean(rawArgs.model || (rawArgs.mock ? "local-structure-test" : ""));
  if (!model) throw new Error("缺少 Responses API 对话模型。");
  if (!rawArgs.mock && !process.env.OPENAI_API_KEY) throw new Error("未设置 API Key。");
  const pagesDocument = await readJson(PAGES_FILE);
  const skipExisting = rawArgs.includeExisting ? false : true;
  const { selected, skipped } = selectTargets(pagesDocument.pages || [], mode, fromPage, toPage, skipExisting);
  if (rawArgs.selfTest) {
    console.log(JSON.stringify({
      status: "ok",
      mode,
      fromPage,
      toPage,
      targets: selected.length,
      skippedExisting: skipped.length,
      firstOperationId: selected[0] ? operationId(mode, selected[0]) : null
    }, null, 2));
    return;
  }
  if (!selected.length) throw new Error("指定范围没有需要生成的披露项；可能都已有对应图表。 ");

  await fs.mkdir(REQUEST_DIR, { recursive: true });
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const args = {
    ...rawArgs,
    mode,
    model,
    fromPage,
    toPage
  };
  console.log(`批量任务：第 ${fromPage}–${toPage} 页；待生成 ${selected.length} 项；扫描缓存已排除已有内容 ${skipped.length} 项。`);
  const templateLookup = await loadWebsiteTemplates();
  const withTemplates = selected.filter((target) => templateLookup.has(target.disclosureItem)).length;
  if (selected.length) console.log(`[模板库] 待生成条目中 ${withTemplates} 项将沿用网站参考模板，其余按自由风格多样化生成。`);
  const artifacts = [];
  for (let index = 0; index < selected.length; index += 1) {
    const artifact = await generateOne(args, selected[index], index + 1, selected.length, templateLookup);
    artifacts.push(artifact);
    await writeJsonAtomic(RESULT_FILE, {
      version: BATCH_VERSION,
      generatedAt: new Date().toISOString(),
      mode,
      model,
      fromPage,
      toPage,
      completed: artifacts.length,
      total: selected.length,
      skippedExisting: skipped,
      artifacts
    });
  }

  const operations = artifacts.map((artifact) => artifact.operation);
  const plan = {
    $schema: "./hiesg-plan.schema.json",
    version: 1,
    description: `Responses API（${model}）批量生成；用户已在批量确认框授权；共 ${operations.length} 项。`,
    operations
  };
  await writeJsonAtomic(PLAN_FILE, plan);
  const review = [
    "# API批量图表执行复核单",
    "",
    `- 类型：${mode === "table" ? "管理表" : "流程图"}`,
    `- 页码：第 ${fromPage}–${toPage} 页`,
    `- 模型：${model}`,
    `- 执行项：${operations.length} 项`,
    `- 扫描缓存排除已有内容：${skipped.length} 项`,
    "- 安全规则：拦截占位词，以及网站来源中未出现的量化、认证、事故、处罚或绩效结论；来源已有信息可保留。",
    "- 网站规则：按页保存并回读；实时发现已有对应内容自动跳过；不提交、不发布报告。",
    "",
    ...artifacts.flatMap((artifact, index) => reviewSection(artifact, index + 1))
  ].join("\n");
  await fs.writeFile(REVIEW_FILE, `${review}\n`, "utf8");
  console.log(`[BATCH_RESULT] 已生成 ${operations.length} 项；复用缓存 ${artifacts.filter((item) => item.reused).length} 项；排除已有内容 ${skipped.length} 项。`);
  console.log(`批量执行计划：${PLAN_FILE}`);
  console.log(`批量复核文件：${REVIEW_FILE}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
