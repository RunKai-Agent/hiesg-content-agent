#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { fetchJson, reasoningEffort, responsesEndpoint } from "./openai-compatible.mjs";

const execFileAsync = promisify(execFile);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const REQUEST_FILE = path.join(ROOT, "api-artifact-request.json");
const RESULT_FILE = path.join(ROOT, "hiesg-api-artifact-result.json");
const PLAN_FILE = path.join(ROOT, "hiesg-api-artifact-plan.json");
const REVIEW_FILE = path.join(ROOT, "API图表生成复核.md");
const FLOW_REQUEST = path.join(ROOT, "flowchart-request.json");
const FLOW_MANIFEST = path.join(ROOT, "flowchart-manifest.json");
const FLOW_PLAN = path.join(ROOT, "hiesg-flowchart-plan.json");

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
    throw new Error("API未返回可解析的JSON图表草案。");
  }
}

const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "reviewChecklist", "flowchart", "managementTable"],
  properties: {
    summary: { type: "string", minLength: 10, maxLength: 400 },
    reviewChecklist: {
      type: "array",
      minItems: 3,
      maxItems: 8,
      items: { type: "string", minLength: 4, maxLength: 100 }
    },
    flowchart: {
      type: "object",
      additionalProperties: false,
      required: ["enabled", "title", "steps"],
      properties: {
        enabled: { type: "boolean" },
        title: { type: "string", maxLength: 80 },
        steps: {
          type: "array",
          maxItems: 6,
          items: { type: "string", minLength: 2, maxLength: 24 }
        }
      }
    },
    managementTable: {
      type: "object",
      additionalProperties: false,
      required: ["enabled", "title", "headers", "rows"],
      properties: {
        enabled: { type: "boolean" },
        title: { type: "string", maxLength: 80 },
        headers: {
          type: "array",
          maxItems: 5,
          items: { type: "string", minLength: 1, maxLength: 20 }
        },
        rows: {
          type: "array",
          maxItems: 6,
          items: {
            type: "array",
            maxItems: 5,
            items: { type: "string", minLength: 1, maxLength: 100 }
          }
        }
      }
    }
  }
};

async function readRequest(fileName) {
  const request = JSON.parse((await fs.readFile(path.resolve(fileName || REQUEST_FILE), "utf8")).replace(/^\uFEFF/, ""));
  request.pageIndex = Number(request.pageIndex);
  request.section = clean(request.section);
  request.disclosureItem = clean(request.disclosureItem);
  request.guidance = clean(request.guidance);
  request.sourceContent = clean(request.sourceContent).slice(0, 16000);
  request.sourceTables = Array.isArray(request.sourceTables) ? request.sourceTables.slice(0, 8) : [];
  request.sourceFlowcharts = Array.isArray(request.sourceFlowcharts) ? request.sourceFlowcharts.slice(0, 4) : [];
  request.websiteTemplates = Array.isArray(request.websiteTemplates)
    ? request.websiteTemplates.slice(0, 3).map((template) => ({
      source: clean(template.source).slice(0, 24),
      title: clean(template.title).slice(0, 60),
      headers: (Array.isArray(template.headers) ? template.headers : []).map((cell) => clean(cell).slice(0, 20)).filter(Boolean),
      rows: (Array.isArray(template.rows) ? template.rows : []).slice(0, 8).map((row) => (Array.isArray(row) ? row : []).map((cell) => clean(cell).slice(0, 40))),
      textExcerpt: clean(template.textExcerpt).slice(0, 400)
    }))
    : [];
  request.mode = ["flowchart", "table", "both"].includes(request.mode) ? request.mode : "flowchart";
  request.userInstructions = clean(request.userInstructions);
  request.visualStyle = clean(request.visualStyle || "timeline");
  request.colorTheme = clean(request.colorTheme || "esg");
  if (!Number.isInteger(request.pageIndex) || request.pageIndex < 1) throw new Error("pageIndex 必须为扫描得到的正整数。");
  if (!request.section || !request.disclosureItem) throw new Error("缺少目标栏目或披露项。");
  return request;
}

async function callApi(apiKey, model, request) {
  const outputRequirement = request.mode === "flowchart"
    ? "只生成流程图；managementTable.enabled 必须为 false，其他管理表字段为空。"
    : request.mode === "table"
      ? "只生成管理表；flowchart.enabled 必须为 false，其他流程图字段为空。"
      : "同时生成一张流程图和一张管理表。";
  const instructions = [
    "你是企业 ESG 报告的图表草稿助手。优先依据网站当前披露正文、管理表结构和流程图信息，生成与当前网页内容一致、可复核的草案。",
    outputRequirement,
    "【网站参考模板优先】若 target.websiteTemplates 非空（优秀模板/咨询顾问推荐等）：管理表必须沿用模板的表头结构与列口径，行数与模板相当，措辞保持模板的专业风格；行内容结合披露正文与公司实际改写，不得照抄模板示例数据，也不得新增来源没有的事实。此时列数以模板为准（最多5列）。",
    "【无模板时的多样性】若 target.websiteTemplates 为空：管理表自行设计，2–5列、2–6行；不同披露项采用不同的组织视角（管理环节/责任分工/指标口径/证据留痕等），避免所有表格都是同一种四列结构。",
    "流程图必须是单线、简单、4–6个步骤；节点应优先来自网站当前正文中的真实业务或管理动作，不同披露项的节点措辞与流程主题要有差异，不要默认套用“数据采集/复核/披露”等通用模板。",
    "管理表使用2–5列、2–6行（有模板时以模板列结构为准）。优先表达管理环节、主要要求、责任角色、记录材料等通用结构，不编造公司已执行的具体频次、绩效、认证、事故或处罚结论。",
    "网站来源中已有的数字、年份、制度名称和业务环节可以保留；不得新增来源中没有的量化、认证、事故、处罚或绩效结论。不得输出请填写、待核验、待补充、TBD、TODO等占位词。不要复述其他企业案例，不要虚构法律结论。",
    "如果网站正文为空，再参考披露项和填报指引生成审慎的流程骨架；手工模板或手工步骤不是本次API生成的约束。",
    "每一项最终都由用户在本机编辑和确认；当前只生成待审核草案。"
  ].join("\n");
  const prompt = {
    target: {
      pageIndex: request.pageIndex,
      section: request.section,
      disclosureItem: request.disclosureItem,
      guidance: request.guidance,
      websiteCurrentContent: request.sourceContent || "（当前披露正文为空）",
      websiteCurrentTables: request.sourceTables || [],
      websiteCurrentFlowcharts: request.sourceFlowcharts || [],
      websiteTemplates: request.websiteTemplates || []
    },
    requiredMode: request.mode,
    additionalRequirement: request.userInstructions || "无"
  };
  const input = [{ role: "user", content: [{ type: "input_text", text: JSON.stringify(prompt) }] }];
  const heartbeat = (seconds) => {
    console.log(`AI 正在构思图表结构……已等待 ${seconds} 秒（模型输出前不会产生增量内容，属正常现象）`);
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
        text: { format: { type: "json_schema", name: "hiesg_selected_item_artifacts", strict: true, schema: outputSchema } },
        store: false
      })
    });
    return parseJsonText(responseText(response));
  } catch (error) {
    if (!/HTTP (?:400|422)|json_schema|text\.format|reasoning|unsupported/i.test(error.message)) throw error;
    console.log("[API_ARTIFACT_FALLBACK] 服务商不完全支持严格结构化参数，改用兼容JSON文本模式重试一次。");
    const response = await fetchJson(apiKey, responsesEndpoint(), {
      method: "POST",
      onProgress: heartbeat,
      body: JSON.stringify({
        model,
        instructions: `${instructions}\n严格只返回一个符合所需字段结构的JSON对象，不要使用Markdown。`,
        input,
        store: false
      })
    });
    return parseJsonText(responseText(response));
  }
}

function cleanSummary(value) {
  const junk = /(assistant|judge|json|schema|invalid|final output|need (?:correct|inspect|valid)|i (?:accidentally|see)|wait\b|```)/i;
  const lines = String(value || "").split(/\r?\n/);
  const kept = lines.filter((line) => line.trim() && !junk.test(line));
  const text = kept.join(" ").replace(/[\u200b-\u200f`]/g, "").replace(/\s+/g, " ").trim();
  return text || "依据网站当前披露正文与填报指引生成的待审核草案。";
}

function validateGenerated(generated, mode) {
  const errors = [];
  const flow = generated.flowchart || {};
  const table = generated.managementTable || {};
  if (["flowchart", "both"].includes(mode)) {
    if (!flow.enabled || !flow.title || !Array.isArray(flow.steps) || flow.steps.length < 4 || flow.steps.length > 6) {
      errors.push("API未生成有效的4–6步简洁流程图。");
    }
  }
  if (mode === "table" && flow.enabled) errors.push("仅管理表模式不应返回流程图。");
  if (["table", "both"].includes(mode)) {
    if (!table.enabled || !table.title || !Array.isArray(table.headers) || table.headers.length < 2 || table.headers.length > 5 || !Array.isArray(table.rows) || table.rows.length < 2 || table.rows.length > 6) {
      errors.push("API未生成有效的2–5列、2–6行管理表。");
    } else if (table.rows.some((row) => row.length !== table.headers.length)) {
      errors.push("管理表存在行列数量不一致。");
    }
  }
  if (mode === "flowchart" && table.enabled) errors.push("仅流程图模式不应返回管理表。");
  const placeholders = /(请填写|请替换|待核验|待补充|TBD|TODO)/i;
  if (table.enabled && [table.title, ...(table.headers || []), ...(table.rows || []).flat()].some((item) => placeholders.test(String(item)))) {
    errors.push("管理表包含占位词。");
  }
  if (errors.length) throw new Error(`API图表草案无效：${errors.join("；")}`);
}

function mockGenerated(mode) {
  return {
    summary: "本地结构测试草案，用于验证流程图渲染和管理表执行计划，不代表企业实际情况。",
    reviewChecklist: ["核对流程是否符合现行制度", "核对责任角色名称", "核对记录材料是否实际留存"],
    flowchart: ["flowchart", "both"].includes(mode)
      ? { enabled: true, title: "员工权益管理简洁流程", steps: ["识别管理要求", "评估重点事项", "制定保障措施", "落实跟踪管理", "复核并持续改进"] }
      : { enabled: false, title: "", steps: [] },
    managementTable: ["table", "both"].includes(mode)
      ? {
          enabled: true,
          title: "员工权益管理要点",
          headers: ["管理环节", "主要要求", "责任角色", "留存记录"],
          rows: [
            ["要求识别", "识别适用要求并更新管理依据", "归口管理部门", "要求清单"],
            ["措施落实", "将管理要求落实至相关业务环节", "业务责任部门", "执行记录"],
            ["监督改进", "检查执行情况并跟踪改进事项", "监督检查部门", "检查与改进记录"]
          ]
        }
      : { enabled: false, title: "", headers: [], rows: [] }
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const request = await readRequest(args.request);
  if (args.selfTest) {
    console.log(JSON.stringify({ status: "ok", request, endpoint: responsesEndpoint(), reasoningEffort: reasoningEffort() }, null, 2));
    return;
  }
  const apiKey = process.env.OPENAI_API_KEY || "";
  if (!args.mock && !apiKey) throw new Error("未设置 API Key，请先在桌面软件的API生成页安全保存。");
  const model = clean(args.model || (args.mock ? "local-structure-test" : ""));
  if (!model) throw new Error("缺少 Responses API 对话模型。");
  console.log(`正在用 ${model} 按第 ${request.pageIndex} 页披露项生成${request.mode === "table" ? "管理表" : request.mode === "both" ? "简洁流程图和管理表" : "简洁流程图"}……`);
  const generated = args.mock ? mockGenerated(request.mode) : await callApi(apiKey, model, request);
  validateGenerated(generated, request.mode);

  const operations = [];
  let flowManifest = null;
  if (generated.flowchart.enabled) {
    const flowRequest = {
      pageIndex: request.pageIndex,
      section: request.section,
      disclosureItem: request.disclosureItem,
      template: "API按披露项生成-简洁流程",
      visualStyle: request.visualStyle,
      colorTheme: request.colorTheme,
      title: generated.flowchart.title,
      steps: generated.flowchart.steps
    };
    await fs.writeFile(FLOW_REQUEST, `${JSON.stringify(flowRequest, null, 2)}\n`, "utf8");
    const result = await execFileAsync(process.execPath, [path.join(ROOT, "flowchart-generator.mjs"), FLOW_REQUEST], {
      cwd: ROOT,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024
    });
    process.stdout.write(result.stdout || "");
    flowManifest = JSON.parse(await fs.readFile(FLOW_MANIFEST, "utf8"));
    const flowPlan = JSON.parse(await fs.readFile(FLOW_PLAN, "utf8"));
    const operation = flowPlan.operations[0];
    operation.evidence = "所选披露项、填报指引与用户复核后的API简洁流程草案";
    operation.notes = "API仅生成4–6步单线流程；须核对公司制度与实际执行记录。";
    operations.push(operation);
  }
  if (generated.managementTable.enabled) {
    const stable = `${request.pageIndex}\u241f${request.disclosureItem}\u241f${generated.managementTable.title}`;
    operations.push({
      id: `api_table_${crypto.createHash("sha256").update(stable).digest("hex").slice(0, 16)}`,
      enabled: false,
      pageIndex: request.pageIndex,
      sectionContains: request.section.replace(/\s*[（(].*?[）)]\s*$/, ""),
      disclosureItemContains: request.disclosureItem,
      type: "management_table",
      title: generated.managementTable.title,
      headers: generated.managementTable.headers,
      rows: generated.managementTable.rows,
      reviewStatus: "待审核",
      evidence: "所选披露项、填报指引与用户逐格复核后的API管理表草案",
      notes: "表格为通用管理结构，不含未经核验的量化绩效；插入前须逐格复核。"
    });
  }
  const plan = {
    $schema: "./hiesg-plan.schema.json",
    version: 1,
    description: `由 Responses API（${model}）按用户选中的披露项生成；默认待审核、未启用。`,
    operations
  };
  const summary = cleanSummary(generated.summary);
  const result = {
    version: 1,
    generatedAt: new Date().toISOString(),
    model,
    request,
    summary,
    reviewChecklist: generated.reviewChecklist,
    flowchart: generated.flowchart,
    managementTable: generated.managementTable,
    flowManifest,
    planFile: PLAN_FILE
  };
  await fs.writeFile(PLAN_FILE, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  await fs.writeFile(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  const review = [
    "# API按选定披露项生成图表：复核单",
    "",
    `- 目标：第 ${request.pageIndex} 页｜${request.disclosureItem}`,
    `- 模型：${model}`,
    "- 状态：待审核、未写入网站。",
    "",
    "## 生成说明",
    "",
    summary,
    "",
    ...(generated.flowchart.enabled ? ["## 简洁流程图", "", `标题：${generated.flowchart.title}`, "", ...generated.flowchart.steps.map((item, index) => `${index + 1}. ${item}`), ""] : []),
    ...(generated.managementTable.enabled ? ["## 管理表", "", `表名：${generated.managementTable.title}`, "", `| ${generated.managementTable.headers.join(" | ")} |`, `| ${generated.managementTable.headers.map(() => "---").join(" | ")} |`, ...generated.managementTable.rows.map((row) => `| ${row.join(" | ")} |`), ""] : []),
    "## 写入前检查",
    "",
    ...generated.reviewChecklist.map((item) => `- [ ] ${item}`),
    "- [ ] 已核对公司现行制度、责任部门和实际执行记录。",
    "- [ ] 已确认不含未经核验的金额、比例、人数、认证、处罚或绩效结论。",
    ""
  ].join("\n");
  await fs.writeFile(REVIEW_FILE, review, "utf8");
  console.log(`API图表草案已生成：${operations.length} 项；全部待审核、未启用。`);
  console.log(`复核文件：${REVIEW_FILE}`);
  console.log(`执行计划：${PLAN_FILE}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
