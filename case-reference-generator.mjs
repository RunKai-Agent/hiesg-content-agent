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
const SOURCE = path.join(ROOT, "hiesg-case-reference.json");
const FLOW_REQUEST = path.join(ROOT, "flowchart-request.json");
const FLOW_MANIFEST = path.join(ROOT, "flowchart-manifest.json");
const FLOW_PLAN = path.join(ROOT, "hiesg-flowchart-plan.json");
const TARGET_PLAN = path.join(ROOT, "hiesg-case-artifact-plan.json");
const RESULT = path.join(ROOT, "hiesg-case-generated.json");
const REVIEW = path.join(ROOT, "案例参考生成复核.md");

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

function responseText(response) {
  if (typeof response.output_text === "string") return response.output_text;
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  throw new Error("API 响应中没有 output_text。");
}

const outputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["referenceAnalysis", "originalityNote", "reviewChecklist", "flowchart", "managementTable"],
  properties: {
    referenceAnalysis: { type: "string", minLength: 20, maxLength: 1200 },
    originalityNote: { type: "string", minLength: 20, maxLength: 600 },
    reviewChecklist: { type: "array", minItems: 3, maxItems: 10, items: { type: "string", minLength: 4, maxLength: 120 } },
    flowchart: {
      type: "object",
      additionalProperties: false,
      required: ["enabled", "title", "steps"],
      properties: {
        enabled: { type: "boolean" },
        title: { type: "string", maxLength: 120 },
        steps: { type: "array", maxItems: 12, items: { type: "string", minLength: 2, maxLength: 36 } }
      }
    },
    managementTable: {
      type: "object",
      additionalProperties: false,
      required: ["enabled", "title", "headers", "rows"],
      properties: {
        enabled: { type: "boolean" },
        title: { type: "string", maxLength: 120 },
        headers: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 40 } },
        rows: {
          type: "array",
          maxItems: 12,
          items: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 160 } }
        }
      }
    }
  }
};

async function imageContent(source) {
  const images = [];
  for (const item of source.cases || []) {
    for (const image of item.images || []) {
      if (images.length >= 6) return images;
      const buffer = await fs.readFile(image.file);
      if (buffer.length > 8 * 1024 * 1024) continue;
      const mimeType = image.mimeType || "image/png";
      images.push({
        caseName: item.name,
        content: { type: "input_image", image_url: `data:${mimeType};base64,${buffer.toString("base64")}`, detail: "high" }
      });
    }
  }
  return images;
}

async function callApi(apiKey, model, source, mode) {
  const referenceImages = await imageContent(source);
  if (!referenceImages.length) throw new Error("案例清单中没有可供视觉分析的图片。");
  const requested = mode === "flowchart" ? "只生成流程图" : mode === "table" ? "只生成管理表" : mode === "both" ? "同时生成流程图和管理表" : "根据披露项选择流程图、管理表或两者";
  const descriptions = (source.cases || []).flatMap((item) => (item.descriptions || []).map((text) => `${item.name}：${text}`));
  const instructions = [
    "你是企业ESG报告图表设计助手。参考图片来自用户已登录的HiESG优秀案例，只允许提取抽象结构：信息层级、流程节点数量、表格列型、视觉组织方式。",
    "严禁复制案例图片、标题、原句、企业名称、Logo、配色组合、数据、金额、比例、绩效、认证、事故、处罚或承诺。输出必须是面向目标披露项的原创草案。",
    "缺少企业事实时，不得编造。管理表仅使用通用管理维度与可由企业核验的流程性表述；不要生成任何具体数字或实际执行频次。",
    "流程图需要2–12个简短步骤。管理表最多8列12行，每行列数必须等于表头列数。",
    `生成偏好：${requested}。未生成的对象必须 enabled=false、title为空、数组为空。`,
    "所有输出都将保持待审核，不会直接上传。"
  ].join("\n");
  const prompt = {
    target: {
      pageIndex: source.pageIndex,
      section: source.section,
      disclosureItem: source.disclosureItem,
      guidance: source.guidance
    },
    caseTabs: (source.cases || []).map((item) => item.name),
    caseDescriptions: descriptions,
    requiredMode: mode
  };
  const content = [
    { type: "input_text", text: JSON.stringify(prompt) },
    ...referenceImages.flatMap((item) => [
      { type: "input_text", text: `以下图片仅作为“${item.caseName}”的结构参考，禁止复制内容：` },
      item.content
    ])
  ];
  const response = await fetchJson(apiKey, responsesEndpoint(), {
    method: "POST",
    body: JSON.stringify({
      model,
      reasoning: { effort: reasoningEffort() },
      instructions,
      input: [{ role: "user", content }],
      text: { format: { type: "json_schema", name: "hiesg_case_original_artifacts", strict: true, schema: outputSchema } },
      store: false
    })
  });
  return JSON.parse(responseText(response));
}

function validateGenerated(generated, mode) {
  const errors = [];
  const flow = generated.flowchart || {};
  const table = generated.managementTable || {};
  if (mode === "flowchart" && !flow.enabled) errors.push("要求生成流程图，但API未返回流程图。");
  if (mode === "table" && !table.enabled) errors.push("要求生成管理表，但API未返回管理表。");
  if (mode === "both" && (!flow.enabled || !table.enabled)) errors.push("要求图+表，但API未同时返回两类内容。");
  if (flow.enabled && (!flow.title || !Array.isArray(flow.steps) || flow.steps.length < 2 || flow.steps.length > 12)) errors.push("流程图标题或步骤数量无效。");
  if (table.enabled) {
    if (!table.title || !Array.isArray(table.headers) || !table.headers.length || !Array.isArray(table.rows) || !table.rows.length) errors.push("管理表标题、表头或数据行为空。");
    if ((table.rows || []).some((row) => row.length !== table.headers.length)) errors.push("管理表存在行列数不一致。");
  }
  if (!flow.enabled && !table.enabled) errors.push("API未生成任何图表。");
  if (errors.length) throw new Error(`案例生成结果无效：${errors.join("；")}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const source = JSON.parse((await fs.readFile(path.resolve(args.source || SOURCE), "utf8")).replace(/^\uFEFF/, ""));
  if (args.selfTest) {
    const images = (source.cases || []).flatMap((item) => item.images || []);
    console.log(JSON.stringify({ status: "ok", cases: source.cases?.length || 0, images: images.length, pageIndex: source.pageIndex, disclosureItem: source.disclosureItem, endpoint: responsesEndpoint(), reasoningEffort: reasoningEffort() }, null, 2));
    return;
  }
  const apiKey = process.env.OPENAI_API_KEY || "";
  if (!apiKey) throw new Error("未设置 OpenAI API Key。请在软件 API生成页签中填写或安全保存。");
  const model = args.model || "gpt-5.6-terra";
  const mode = ["auto", "flowchart", "table", "both"].includes(args.mode) ? args.mode : "auto";
  console.log(`正在用 ${model} 分析 ${source.cases?.length || 0} 个案例页签；模式：${mode}。`);
  console.log("只提取结构特征；禁止复制案例原图、原句、企业名称和案例数据。 ");
  const generated = await callApi(apiKey, model, source, mode);
  validateGenerated(generated, mode);

  const operations = [];
  let flowManifest = null;
  if (generated.flowchart.enabled) {
    const request = {
      pageIndex: source.pageIndex,
      section: source.section,
      disclosureItem: source.disclosureItem,
      template: "优秀案例结构参考-原创",
      title: generated.flowchart.title,
      steps: generated.flowchart.steps
    };
    await fs.writeFile(FLOW_REQUEST, `${JSON.stringify(request, null, 2)}\n`, "utf8");
    const result = await execFileAsync(process.execPath, [path.join(ROOT, "flowchart-generator.mjs"), FLOW_REQUEST], { cwd: ROOT, windowsHide: true, maxBuffer: 1024 * 1024 });
    process.stdout.write(result.stdout || "");
    flowManifest = JSON.parse(await fs.readFile(FLOW_MANIFEST, "utf8"));
    const flowPlan = JSON.parse(await fs.readFile(FLOW_PLAN, "utf8"));
    const operation = flowPlan.operations[0];
    operation.notes = "根据优秀案例的抽象结构生成的原创流程图；未复制案例图片、原句、企业名称或数据。须核对每个流程节点。";
    operation.evidence = "HiESG优秀案例结构参考 + 目标披露项填报指引；企业实际制度须由用户复核";
    operations.push(operation);
  }
  if (generated.managementTable.enabled) {
    const stable = `${source.pageIndex}\u241f${source.disclosureItem}\u241f${generated.managementTable.title}`;
    operations.push({
      id: `case_table_${crypto.createHash("sha256").update(stable).digest("hex").slice(0, 14)}`,
      enabled: false,
      pageIndex: Number(source.pageIndex),
      sectionContains: String(source.section || "").replace(/\s*[（(].*?[）)]\s*$/, ""),
      disclosureItemContains: source.disclosureItem,
      type: "management_table",
      title: generated.managementTable.title,
      headers: generated.managementTable.headers,
      rows: generated.managementTable.rows,
      reviewStatus: "待审核",
      evidence: "HiESG优秀案例结构参考 + 目标披露项填报指引；表格内容须由企业责任人逐格复核",
      notes: "只参考案例的列型与信息层级，未复制案例原句、企业名称或数据。"
    });
  }
  const plan = {
    $schema: "./hiesg-plan.schema.json",
    version: 1,
    description: `由 OpenAI Responses API（${model}）参考优秀案例抽象结构生成的原创图表草案；默认待审核且不启用。`,
    operations
  };
  const result = { version: 1, generatedAt: new Date().toISOString(), model, mode, source: { pageIndex: source.pageIndex, section: source.section, disclosureItem: source.disclosureItem }, ...generated, flowManifest, planFile: TARGET_PLAN };
  await fs.writeFile(TARGET_PLAN, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
  await fs.writeFile(RESULT, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  const review = [
    "# 优秀案例结构参考：原创图表复核",
    "",
    `- 目标：第 ${source.pageIndex} 页｜${source.disclosureItem}`,
    `- 模型：${model}`,
    "- 状态：所有操作均为 `enabled: false`、`reviewStatus: 待审核`。",
    "- 原则：只参考信息组织结构；没有复制案例图片、原句、企业名称或数据。",
    "",
    "## 结构分析",
    "",
    generated.referenceAnalysis,
    "",
    "## 原创性说明",
    "",
    generated.originalityNote,
    "",
    ...(generated.flowchart.enabled ? ["## 流程图草案", "", `标题：${generated.flowchart.title}`, "", ...generated.flowchart.steps.map((item, index) => `${index + 1}. ${item}`), ""] : []),
    ...(generated.managementTable.enabled ? ["## 管理表草案", "", `表名：${generated.managementTable.title}`, "", `| ${generated.managementTable.headers.join(" | ")} |`, `| ${generated.managementTable.headers.map(() => "---").join(" | ")} |`, ...generated.managementTable.rows.map((row) => `| ${row.join(" | ")} |`), ""] : []),
    "## 上传/插入前检查",
    "",
    ...generated.reviewChecklist.map((item) => `- [ ] ${item}`),
    "- [ ] 已逐项核对公司现行制度和实际执行记录。",
    "- [ ] 已确认不含案例企业名称、Logo、具体数据或未经证实的事实。",
    ""
  ].join("\n");
  await fs.writeFile(REVIEW, review, "utf8");
  console.log(`原创图表草案已生成：${operations.length} 项；当前全部待审核、未启用。`);
  console.log(`复核文件：${REVIEW}`);
  console.log(`执行计划：${TARGET_PLAN}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
