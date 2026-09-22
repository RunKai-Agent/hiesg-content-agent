import { APPROVED_SAMPLE_LIMIT } from "./approved-sample-bridge.mjs";

export const APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION = "approved-training-reference-v1";
export const DEFAULT_APPROVED_TRAINING_BATCH = "mainline-20260904";
export const MAX_APPROVED_TRAINING_REFERENCES = 3;

const text = (value, max = 500) => String(value ?? "").replace(/\u0000/gu, "").trim().slice(0, max);

function required(value, field, max = 160) {
  const normalized = text(value, max);
  if (!normalized) throw new ApprovedTrainingReferenceError("SCOPE_REQUIRED", `${field} 不能为空`, field);
  return normalized;
}

export class ApprovedTrainingReferenceError extends Error {
  constructor(code, message, field = undefined) {
    super(message);
    this.name = "ApprovedTrainingReferenceError";
    this.code = code;
    if (field) this.field = field;
  }
}

export function normalizeReferenceScope(scope = {}) {
  const batchId = required(scope.batch_id ?? scope.batchId ?? DEFAULT_APPROVED_TRAINING_BATCH, "batch_id", 120);
  const itemId = required(scope.item_id ?? scope.itemId, "item_id", 100);
  const itemTitle = text(scope.item_title ?? scope.itemTitle, 1000);
  const currentCompanyKey = text(scope.current_company_key ?? scope.currentCompanyKey ?? scope.company_key ?? scope.companyKey, 160);
  const industry = text(scope.industry ?? scope.industryName ?? scope.industry_name, 200);
  const limitValue = scope.limit === undefined ? MAX_APPROVED_TRAINING_REFERENCES : Number(scope.limit);
  if (!Number.isInteger(limitValue) || limitValue < 1) throw new ApprovedTrainingReferenceError("LIMIT_INVALID", "limit 必须是正整数", "limit");
  return { batch_id: batchId, item_id: itemId, item_title: itemTitle, current_company_key: currentCompanyKey, industry, limit: Math.min(limitValue, MAX_APPROVED_TRAINING_REFERENCES) };
}

export function buildApprovedReferenceQuery(scope = {}) {
  const normalized = normalizeReferenceScope(scope);
  return {
    text: `SELECT id, batch_id, company_key, company_name, industry, item_id, item_title,
                  item_markdown, source_sha256, review_status, reviewed_by, reviewed_at
             FROM training_sample_library
            WHERE batch_id = $1
              AND item_id = $2
              AND ($6 = '' OR item_title = $6)
              AND review_status = 'approved'
              AND length(trim(item_markdown)) > 0
              AND length(trim(source_sha256)) = 64
              AND reviewed_by IS NOT NULL
              AND reviewed_at IS NOT NULL
              AND ($3 = '' OR company_key <> $3)
            ORDER BY CASE WHEN $4 <> '' AND industry = $4 THEN 0 ELSE 1 END,
                     reviewed_at DESC, id DESC
            LIMIT $5`,
    values: [normalized.batch_id, normalized.item_id, normalized.current_company_key, normalized.industry, normalized.limit, normalized.item_title],
    scope: normalized,
  };
}

function paragraphCount(content) {
  return String(content || "").split(/\n+/u).map(value => value.trim()).filter(Boolean).length;
}

function inferLead(content) {
  const value = String(content || "");
  const labels = [];
  if (/(业务|服务|项目|运营|生产|客户)/u.test(value)) labels.push("业务场景");
  if (/(流程|制度|机制|责任|管理)/u.test(value)) labels.push("管理动作");
  if (/(\d|%|万元|亿元|人次|小时|件|项)/u.test(value)) labels.push("量化结果");
  if (/(后续|持续|改进|下一阶段|计划)/u.test(value)) labels.push("改进安排");
  return labels.length ? labels : ["事实说明"];
}

function tableCount(content) {
  return (String(content || "").match(/^\s*\|.*\|\s*$/gmu) || []).length >= 2 ? 1 : 0;
}

export function buildWritingHint(row = {}) {
  const markdown = String(row.item_markdown || "");
  const bodyMatch = markdown.match(/###\s+(?:快速填报正文|披露正文|正文)\s*\n([\s\S]*?)(?=\n###\s+|$)/u);
  const body = bodyMatch?.[1]?.trim() || "";
  const paragraphs = paragraphCount(body);
  const tables = tableCount(markdown);
  const lead = inferLead(body);
  return {
    paragraph_count: paragraphs,
    table_count: tables,
    narrative_order: lead,
    hint: `本项可采用${Math.max(1, paragraphs)}段递进结构，先写${lead.slice(0, 2).join("、")}，再用统计表承接指标、单位和报告期${tables ? "；正文与表格保持同一口径" : "，如本项要求表格则同步列明"}。只可替换为当前企业已核实事实，不得复制参考样稿的企业名称、数字、制度、事件或结论。`,
  };
}

export function buildApprovedReferenceContext(rows = [], scope = {}) {
  const normalizedScope = normalizeReferenceScope(scope);
  const references = (Array.isArray(rows) ? rows : []).slice(0, normalizedScope.limit).map((row, index) => ({
    reference_no: index + 1,
    sample_id: row.id ?? null,
    item_id: text(row.item_id, 100),
    hint: buildWritingHint(row),
    source_sha256: text(row.source_sha256, 64).toLowerCase(),
  }));
  return {
    schema_version: APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION,
    enabled: references.length > 0,
    batch_id: normalizedScope.batch_id,
    item_id: normalizedScope.item_id,
    match_count: references.length,
    references,
    prompt_text: references.length
      ? `<approved_training_reference>\n这些已审批样稿只用于学习本披露项的段落组织和数据呈现方式，不是当前企业事实，也不是当前企业证据。${references.map(reference => `参考${reference.reference_no}：${reference.hint.hint}`).join("\n")}\n不得复制参考样稿的企业名称、数字、制度、事件或结论。\n</approved_training_reference>`
      : "",
  };
}

export async function loadApprovedReferenceContext(pool, scope = {}) {
  if (!pool || typeof pool.query !== "function") throw new ApprovedTrainingReferenceError("POOL_REQUIRED", "需要提供带 query 方法的数据库连接池");
  const query = buildApprovedReferenceQuery(scope);
  try {
    const result = await pool.query(query.text, query.values);
    return buildApprovedReferenceContext(result?.rows || [], query.scope);
  } catch (error) {
    return {
      ...buildApprovedReferenceContext([], query.scope),
      fallback: true,
      fallback_reason: "approved_reference_query_failed",
      error_code: error?.code || "QUERY_FAILED",
    };
  }
}

export default {
  APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION,
  DEFAULT_APPROVED_TRAINING_BATCH,
  MAX_APPROVED_TRAINING_REFERENCES,
  ApprovedTrainingReferenceError,
  normalizeReferenceScope,
  buildApprovedReferenceQuery,
  buildWritingHint,
  buildApprovedReferenceContext,
  loadApprovedReferenceContext,
};
