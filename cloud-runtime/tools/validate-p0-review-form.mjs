#!/usr/bin/env node

// Read-only import gate for the P0 human-review form. It validates the
// CSV/JSON/Markdown shape and human-entry fields; it never approves rights,
// canonical records, evidence, or training use.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const P0_REVIEW_SCHEMA_VERSION = "training-data-p0-review-form-v1";
export const P0_REVIEW_HEADERS = [
  "work_item_id",
  "sequence",
  "priority",
  "queue_id",
  "review_role",
  "record_id",
  "risk_id",
  "report_key",
  "filename",
  "risk_code",
  "duplicate_group",
  "current_status",
  "current_fact",
  "required_fields",
  "evidence_types",
  "conclusion",
  "conclusion_code",
  "evidence_link_or_path",
  "evidence_page_or_locator",
  "reviewer",
  "reviewed_at",
  "completion_criteria",
  "stop_conditions",
];

const HUMAN_ENTRY_FIELDS = [
  "conclusion",
  "conclusion_code",
  "evidence_link_or_path",
  "evidence_page_or_locator",
  "reviewer",
  "reviewed_at",
];
const JSON_COMPARE_FIELDS = [
  "record_id",
  "risk_id",
  "report_key",
  "current_status",
  "conclusion",
  "conclusion_code",
  "evidence_link_or_path",
  "evidence_page_or_locator",
  "reviewer",
  "reviewed_at",
];
const CONCLUSION_CODES = new Set([
  "approved",
  "blocked",
  "hold",
  "needs_follow_up",
  "not_approved",
  "pending_manual_review",
  "release",
  "not_release",
  "deferred",
]);
const PLACEHOLDER_RE = /^(?:tbd|todo|待填|待补|未知|unknown|n\/a|na|null|none|未填写)$/iu;
const URL_RE = /^https?:\/\/\S+$/iu;
const WINDOWS_PATH_RE = /^[a-z]:[\\/][^\u0000-\u001f]+$/iu;
const POSIX_PATH_RE = /^\/[^\u0000-\u001f]+$/u;
const RELATIVE_PATH_RE = /^(?:\.{0,2}[\\/])?[^\\/:*?"<>|]+(?:[\\/][^\\/:*?"<>|]+)+$/u;
const PAGE_RE = /^(?:\d+|p(?:age)?\.?\s*\d+(?:\s*[-–]\s*\d+)?|第\s*\d+(?:\s*[-–]\s*\d+)?\s*页|第\s*\d+(?:\s*[-–]\s*\d+)?\s*条款|(?:section|anchor|table|bbox|block|line|object)[\s:#.\w/-]+)$/iu;

const text = value => value === null || value === undefined ? "" : String(value).trim();
const normalized = value => text(value).replace(/^\uFEFF/u, "");
const sameValue = (left, right) => text(left) === text(right);

function issue(code, message, details = {}) {
  return { code, message, ...details };
}

function parseCsv(csvText) {
  const rows = [];
  let fields = [];
  let field = "";
  let quoted = false;
  const source = String(csvText ?? "");
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === "\"" && source[index + 1] === "\"") {
        field += "\"";
        index += 1;
      } else if (character === "\"") {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }
    if (character === "\"" && field.length === 0) {
      quoted = true;
    } else if (character === ",") {
      fields.push(field);
      field = "";
    } else if (character === "\n") {
      fields.push(field.replace(/\r$/u, ""));
      rows.push(fields);
      fields = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  if (field.length || fields.length) {
    fields.push(field.replace(/\r$/u, ""));
    rows.push(fields);
  }
  return rows.filter(row => row.some(value => text(value)));
}

function csvRecords(csvText) {
  const matrix = parseCsv(csvText);
  if (!matrix.length) return { headers: [], rows: [] };
  const headers = matrix[0].map((value, index) => index === 0 ? normalized(value) : text(value));
  const rows = matrix.slice(1).map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
  return { headers, rows };
}

async function readText(file, errors, code) {
  if (!file) {
    errors.push(issue(code, "缺少输入文件路径"));
    return "";
  }
  try {
    return await fs.readFile(path.resolve(file), "utf8");
  } catch (error) {
    errors.push(issue(code, "无法读取输入文件：" + error.message, { file: path.resolve(file) }));
    return "";
  }
}

function validateCsv(csvText, errors) {
  let parsed;
  try {
    parsed = csvRecords(csvText);
  } catch (error) {
    errors.push(issue("csv_parse_error", error.message));
    return { headers: [], rows: [] };
  }
  const missing = P0_REVIEW_HEADERS.filter(header => !parsed.headers.includes(header));
  const extra = parsed.headers.filter(header => !P0_REVIEW_HEADERS.includes(header));
  if (missing.length || extra.length || parsed.headers.length !== P0_REVIEW_HEADERS.length) {
    errors.push(issue("csv_columns_mismatch", "CSV 列结构与 P0 复核表契约不一致", { missing, extra, observed_count: parsed.headers.length, expected_count: P0_REVIEW_HEADERS.length }));
  }
  if (!parsed.rows.length) errors.push(issue("csv_empty", "CSV 没有可校验的数据行"));
  const duplicateHeaders = parsed.headers.filter((header, index) => parsed.headers.indexOf(header) !== index);
  if (duplicateHeaders.length) errors.push(issue("csv_duplicate_headers", "CSV 存在重复列名", { duplicate_headers: [...new Set(duplicateHeaders)] }));
  return parsed;
}

function validateJson(jsonText, csvRows, expectedCount, errors) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    errors.push(issue("json_parse_error", "JSON 无法解析：" + error.message));
    return { items: [] };
  }
  if (parsed?.schema_version !== P0_REVIEW_SCHEMA_VERSION) errors.push(issue("json_schema_invalid", "JSON schema_version 不符合 P0 复核表契约"));
  if (parsed?.read_only !== true) errors.push(issue("json_read_only_invalid", "JSON 必须声明 read_only=true"));
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  if (!Array.isArray(parsed?.items)) errors.push(issue("json_items_missing", "JSON 缺少 items 数组"));
  if (Number(parsed?.unit_count) !== items.length) errors.push(issue("json_unit_count_mismatch", "JSON unit_count 与 items 数量不一致", { unit_count: parsed?.unit_count ?? null, observed_count: items.length }));
  if (items.length !== expectedCount) errors.push(issue("json_expected_count_mismatch", "JSON 工作项数量与预期不一致", { expected_count: expectedCount, observed_count: items.length }));
  const itemMap = new Map();
  for (const item of items) {
    const id = text(item?.work_item_id);
    if (!id) errors.push(issue("json_work_item_id_missing", "JSON 存在缺少 work_item_id 的项目"));
    else if (itemMap.has(id)) errors.push(issue("json_duplicate_work_item_id", "JSON 存在重复 work_item_id", { work_item_id: id }));
    else itemMap.set(id, item);
  }
  for (const row of csvRows) {
    const id = text(row.work_item_id);
    const item = itemMap.get(id);
    if (!item) {
      errors.push(issue("json_item_missing", "CSV 工作项未在 JSON 中找到", { work_item_id: id || null }));
      continue;
    }
    for (const field of JSON_COMPARE_FIELDS) {
      if (!sameValue(row[field], item[field])) errors.push(issue("json_csv_mismatch", "JSON 与 CSV 的 " + field + " 不一致", { work_item_id: id, field }));
    }
  }
  return { parsed, items, itemMap };
}

function validateMarkdown(markdownText, csvRows, expectedCount, errors) {
  const source = String(markdownText ?? "");
  const requiredHeadings = ["## 填写规则", "## 复核表", "## 完成判定", "## 交付后动作"];
  const missingHeadings = requiredHeadings.filter(heading => !source.includes(heading));
  if (missingHeadings.length) errors.push(issue("markdown_headings_missing", "Markdown 缺少必需章节", { missing_headings: missingHeadings }));
  const requiredColumns = ["结论", "证据链接/路径", "证据页码/定位", "复核人", "复核时间", "停止条件"];
  const missingColumns = requiredColumns.filter(column => !source.includes(column));
  if (missingColumns.length) errors.push(issue("markdown_columns_missing", "Markdown 复核表缺少必需列", { missing_columns: missingColumns }));
  // The form contract is shared by P0 and P1 manual review packages. Keep
  // the identifier shape strict while allowing both priority prefixes.
  const ids = [...source.matchAll(/^\|\s*(P(?:0|1)-[^|]+?)\s*\|/gmu)].map(match => match[1].trim());
  if (ids.length !== expectedCount) errors.push(issue("markdown_row_count_mismatch", "Markdown 工作项行数与预期不一致", { expected_count: expectedCount, observed_count: ids.length }));
  const expectedIds = csvRows.map(row => text(row.work_item_id)).filter(Boolean);
  if (ids.join("|") !== expectedIds.join("|")) errors.push(issue("markdown_ids_mismatch", "Markdown 工作项顺序或 ID 与 CSV 不一致", { expected_ids: expectedIds, observed_ids: ids }));
  return { ids };
}

function validEvidenceLink(value) {
  const candidate = text(value);
  if (!candidate || candidate.length > 2048 || /[\u0000-\u001f]/u.test(candidate)) return false;
  return URL_RE.test(candidate) || WINDOWS_PATH_RE.test(candidate) || POSIX_PATH_RE.test(candidate) || RELATIVE_PATH_RE.test(candidate);
}

function validEvidenceLocator(value) {
  const candidate = text(value);
  if (!candidate || candidate.length > 512 || /[\u0000-\u001f]/u.test(candidate)) return false;
  if (/^(?:0|p(?:age)?\.?\s*0|第\s*0\s*(?:页|条款))$/iu.test(candidate)) return false;
  return PAGE_RE.test(candidate) || /\d/u.test(candidate) || /(?:section|anchor|table|bbox|block|line|object|章节|条款|页)/iu.test(candidate);
}

function validReviewer(value) {
  const candidate = text(value);
  return Boolean(candidate) && candidate.length >= 2 && candidate.length <= 100 && !PLACEHOLDER_RE.test(candidate) && !/^\d+$/u.test(candidate) && !/[\u0000-\u001f]/u.test(candidate);
}

function validReviewedAt(value) {
  const candidate = text(value);
  return /^(?:\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?|\d{4}\/\d{2}\/\d{2})$/u.test(candidate);
}

function validateHumanFields(rows, errors) {
  const rowResults = [];
  for (const row of rows) {
    const workItemId = text(row.work_item_id) || null;
    const rowErrors = [];
    if (!text(row.conclusion)) rowErrors.push(issue("conclusion_missing", "结论为空，不能导入"));
    if (!text(row.conclusion_code)) rowErrors.push(issue("conclusion_code_missing", "结论代码为空，不能导入"));
    else if (!CONCLUSION_CODES.has(text(row.conclusion_code).toLowerCase())) rowErrors.push(issue("conclusion_code_invalid", "结论代码不在允许集合中"));
    if (!text(row.evidence_link_or_path)) rowErrors.push(issue("evidence_link_missing", "证据链接/路径为空"));
    else if (!validEvidenceLink(row.evidence_link_or_path)) rowErrors.push(issue("evidence_link_invalid", "证据链接/路径格式无效"));
    if (!text(row.evidence_page_or_locator)) rowErrors.push(issue("evidence_locator_missing", "证据页码/定位为空"));
    else if (!validEvidenceLocator(row.evidence_page_or_locator)) rowErrors.push(issue("evidence_locator_invalid", "证据页码/定位格式无效或不是可信定位"));
    if (!text(row.reviewer)) rowErrors.push(issue("reviewer_missing", "复核人为空"));
    else if (!validReviewer(row.reviewer)) rowErrors.push(issue("reviewer_invalid", "复核人格式无效或仍为占位符"));
    if (!text(row.reviewed_at)) rowErrors.push(issue("reviewed_at_missing", "复核时间为空"));
    else if (!validReviewedAt(row.reviewed_at)) rowErrors.push(issue("reviewed_at_invalid", "复核时间必须是 YYYY-MM-DD、YYYY/MM/DD 或 ISO 时间"));
    for (const rowError of rowErrors) errors.push({ ...rowError, work_item_id: workItemId });
    rowResults.push({ work_item_id: workItemId, status: rowErrors.length ? "blocked" : "ready", error_codes: rowErrors.map(item => item.code) });
  }
  return rowResults;
}

export async function validateP0ReviewPackage(inputPaths, options = {}) {
  const expectedCount = Number.isInteger(options.expectedUnitCount) ? options.expectedUnitCount : 16;
  const errors = [];
  const csvText = await readText(inputPaths?.csvPath, errors, "csv_input_missing");
  const jsonText = await readText(inputPaths?.jsonPath, errors, "json_input_missing");
  const markdownText = await readText(inputPaths?.markdownPath, errors, "markdown_input_missing");
  const csv = validateCsv(csvText, errors);
  const json = validateJson(jsonText, csv.rows, expectedCount, errors);
  const markdown = validateMarkdown(markdownText, csv.rows, expectedCount, errors);
  if (csv.rows.length !== expectedCount) errors.push(issue("csv_expected_count_mismatch", "CSV 工作项数量与预期不一致", { expected_count: expectedCount, observed_count: csv.rows.length }));
  const rowResults = validateHumanFields(csv.rows, errors);
  return {
    schema_version: "p0-review-import-validation-v1",
    generated_at: new Date().toISOString(),
    read_only: true,
    valid: errors.length === 0,
    status: errors.length === 0 ? "ready_for_manual_import" : "blocked",
    error_count: errors.length,
    input_contract: {
      expected_csv_columns: P0_REVIEW_HEADERS,
      expected_unit_count: expectedCount,
      required_human_fields: HUMAN_ENTRY_FIELDS,
      allowed_conclusion_codes: [...CONCLUSION_CODES],
      evidence_link_formats: ["https URL", "Windows absolute path", "POSIX absolute path", "relative path"],
      evidence_locator_formats: ["positive page number", "第 N 页/条款", "HTML section/anchor", "JSON/table/bbox/block/line locator"],
      reviewer_format: "真实姓名或可追溯岗位名称，不能是 TBD/待填/纯数字",
      reviewed_at_format: "YYYY-MM-DD、YYYY/MM/DD 或 ISO 时间",
    },
    counts: {
      csv_rows: csv.rows.length,
      json_items: json.items.length,
      markdown_rows: markdown.ids.length,
      ready_rows: rowResults.filter(row => row.status === "ready").length,
      blocked_rows: rowResults.filter(row => row.status === "blocked").length,
      error_count: errors.length,
    },
    errors,
    row_results: rowResults,
    safety_notes: [
      "校验通过只表示结构和人工填写字段满足导入前格式，不代表许可证批准、canonical 确认、证据真实性或训练放行。",
      "空结论、空证据、空定位、空复核人或空时间一律阻断。",
      "本工具不连接数据库、不调用 API、不上传或修改原始资料。",
    ],
  };
}

function validationMarkdown(result, inputPaths) {
  const errorRows = result.errors.map(error => "| " + (error.work_item_id || "-") + " | " + error.code + " | " + error.message + " |").join("\n") || "| - | - | - |";
  const fields = result.input_contract.required_human_fields.map(field => "- " + field).join("\n");
  return [
    "# P0 复核表导入前质量校验",
    "",
    "- 生成时间：" + result.generated_at,
    "- 只读：" + (result.read_only ? "是" : "否"),
    "- 状态：" + result.status,
    "- 本校验不确认许可证、canonical、证据真实性或训练放行。",
    "",
    "## 数量",
    "",
    "| 项目 | 数量 |",
    "|---|---:|",
    "| CSV 行 | " + result.counts.csv_rows + " |",
    "| JSON 项 | " + result.counts.json_items + " |",
    "| Markdown 行 | " + result.counts.markdown_rows + " |",
    "| 可进入人工导入 | " + result.counts.ready_rows + " |",
    "| 被阻断行 | " + result.counts.blocked_rows + " |",
    "| 错误数 | " + result.counts.error_count + " |",
    "",
    "## 错误",
    "",
    "| 工作项 | 错误代码 | 说明 |",
    "|---|---|---|",
    errorRows,
    "",
    "## 必填人工字段",
    "",
    fields,
    "",
    "## 证据与复核格式",
    "",
    "- 证据链接/路径：URL 或受控绝对/相对路径；",
    "- 证据页码/定位：可信正整数页码、HTML 章节/锚点或 JSON/table/bbox 等定位；",
    "- 复核人：真实姓名或可追溯岗位名称，不能使用占位符；",
    "- 复核时间：YYYY-MM-DD、YYYY/MM/DD 或 ISO 时间；",
    "- 结论和结论代码必须由人工根据证据填写，空值一律阻断。",
    "",
    "## 输入文件",
    "",
    "- " + (inputPaths?.csvPath || "(missing)"),
    "- " + (inputPaths?.jsonPath || "(missing)"),
    "- " + (inputPaths?.markdownPath || "(missing)"),
    "",
  ].join("\n");
}

export async function writeP0ReviewValidation(inputPaths, outputDir, options = {}) {
  const result = await validateP0ReviewPackage(inputPaths, options);
  const output = path.resolve(outputDir);
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, "p0-review-validation.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  await fs.writeFile(path.join(output, "p0-review-validation.jsonl"), result.row_results.length ? result.row_results.map(row => JSON.stringify(row)).join("\n") + "\n" : "", "utf8");
  await fs.writeFile(path.join(output, "p0-review-validation.md"), validationMarkdown(result, inputPaths), "utf8");
  return result;
}

function parseArgs(argv) {
  const paths = {};
  let outputDir = null;
  let expectedUnitCount = 16;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--csv") paths.csvPath = argv[++index];
    else if (argv[index] === "--json") paths.jsonPath = argv[++index];
    else if (argv[index] === "--markdown") paths.markdownPath = argv[++index];
    else if (argv[index] === "--out-dir") outputDir = argv[++index];
    else if (argv[index] === "--expected-count") expectedUnitCount = Number(argv[++index]);
  }
  return { paths, outputDir, expectedUnitCount };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.paths.csvPath || !parsed.paths.jsonPath || !parsed.paths.markdownPath || !parsed.outputDir) {
    console.error("Usage: node validate-p0-review-form.mjs --csv <csv> --json <json> --markdown <md> --out-dir <dir> [--expected-count <n>]");
    process.exitCode = 2;
  } else {
    writeP0ReviewValidation(parsed.paths, parsed.outputDir, { expectedUnitCount: parsed.expectedUnitCount }).then(result => {
      console.log(JSON.stringify({ read_only: result.read_only, valid: result.valid, status: result.status, counts: result.counts }, null, 2));
      if (!result.valid) process.exitCode = 1;
    }).catch(error => {
      console.error("[FAIL] P0 review validation: " + error.message);
      process.exitCode = 2;
    });
  }
}
