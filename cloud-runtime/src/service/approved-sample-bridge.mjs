/**
 * 将 training_sample_library 中已经完成人工审批的样稿，桥接为正式
 * 快速填报可消费的披露项结构。
 *
 * 这个模块刻意不依赖路由、页面或部署脚本：数据库读取和 Markdown 解析
 * 都在这里形成稳定边界，后续正式填报入口只消费 content/table_data，
 * provenance 仅供审计追溯，绝不混入正文。
 */

export const APPROVED_SAMPLE_BRIDGE_SCHEMA_VERSION = "approved-sample-bridge-v1";
export const APPROVED_SAMPLE_LIMIT = 600;

const APPROVED_STATUS = "approved";
const SECTION_KEYS = Object.freeze({
  target: "目标披露项",
  body: "快速填报正文",
  tables: "必要统计表",
  basis: "简短依据/页码",
  audit: "核查备注",
});

const CANONICAL_COLUMN_KEYS = Object.freeze([
  ["metric", /指标|披露项|事项|项目|管理环节|利益相关方|监督事项|主题|对象/u],
  ["value", /数值|数值或描述|结果|数量|金额|投入|比例|占比|值/u],
  ["unit", /单位|计量单位/u],
  ["series", /期间|年度|系列|类别/u],
  ["note", /备注|说明|口径|目标信息|责任角色|留存记录/u],
]);

const text = (value, max = 20000) => String(value ?? "")
  .replace(/\u0000/gu, "")
  .slice(0, max);

const compact = (value, max = 500) => text(value, max).replace(/\s+/gu, " ").trim();

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(code, message, field = undefined) {
  throw new ApprovedSampleBridgeError(code, message, field);
}

function requiredText(value, field, max = 500) {
  const normalized = compact(value, max);
  if (!normalized) fail(`${String(field).toUpperCase()}_REQUIRED`, `${field} 不能为空`, field);
  return normalized;
}

function scopeValue(input, keys) {
  for (const key of keys) {
    if (input && input[key] !== undefined && input[key] !== null) return input[key];
  }
  return "";
}

function normalizeScope(input = {}, { requireBatch = false, requireCompany = false } = {}) {
  if (!isRecord(input)) fail("INVALID_SCOPE", "桥接范围必须是对象");
  const batchId = compact(scopeValue(input, ["batch_id", "batchId"]), 120);
  const companyKey = compact(scopeValue(input, ["company_key", "companyKey"]), 160);
  const itemId = compact(scopeValue(input, ["item_id", "itemId"]), 100);
  if (requireBatch && !batchId) fail("BATCH_ID_REQUIRED", "读取已审批样稿必须指定 batch_id", "batch_id");
  if (requireCompany && !companyKey) fail("COMPANY_KEY_REQUIRED", "读取已审批样稿必须指定 company_key", "company_key");
  return { batch_id: batchId, company_key: companyKey, item_id: itemId };
}

function assertScope(rowScope, expectedScope) {
  if (expectedScope.batch_id && rowScope.batch_id !== expectedScope.batch_id) {
    fail("BATCH_SCOPE_MISMATCH", "样稿不属于请求的批次范围", "batch_id");
  }
  if (expectedScope.company_key && rowScope.company_key !== expectedScope.company_key) {
    fail("COMPANY_SCOPE_MISMATCH", "样稿不属于请求的企业范围", "company_key");
  }
  if (expectedScope.item_id && rowScope.item_id !== expectedScope.item_id) {
    fail("ITEM_SCOPE_MISMATCH", "样稿不属于请求的披露项范围", "item_id");
  }
}

function normalizeSectionTitle(value) {
  return compact(value, 100).replace(/[\s　]/gu, "");
}

function sectionKey(title) {
  const normalized = normalizeSectionTitle(title);
  return Object.entries(SECTION_KEYS).find(([, label]) => normalizeSectionTitle(label) === normalized)?.[0] || null;
}

function extractSections(markdown) {
  const sections = { target: [], body: [], tables: [], basis: [], audit: [] };
  let current = null;
  for (const rawLine of String(markdown).replace(/\r/gu, "").split("\n")) {
    const heading = rawLine.match(/^###\s+(.+?)\s*$/u);
    if (heading) {
      current = sectionKey(heading[1]);
      continue;
    }
    if (/^##\s+/u.test(rawLine)) {
      current = null;
      continue;
    }
    if (current) sections[current].push(rawLine);
  }
  return sections;
}

function trimBoundaryLines(lines) {
  const result = Array.isArray(lines) ? [...lines] : [];
  while (result.length && !String(result[0]).trim()) result.shift();
  while (result.length && !String(result.at(-1)).trim()) result.pop();
  return result;
}

function bodyFromSections(lines) {
  return trimBoundaryLines(lines)
    .map(line => String(line).replace(/\t/gu, "  ").replace(/\s+$/u, ""))
    .join("\n");
}

function splitMarkdownRow(line) {
  let source = String(line).trim();
  if (source.startsWith("|")) source = source.slice(1);
  if (source.endsWith("|")) source = source.slice(0, -1);
  const cells = [];
  let cell = "";
  let escaped = false;
  for (const char of source) {
    if (char === "|" && !escaped) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    if (char === "\\" && !escaped) {
      escaped = true;
      cell += char;
      continue;
    }
    escaped = false;
    cell += char;
  }
  cells.push(cell.trim());
  return cells.map(cellValue => cellValue.replace(/\\\|/gu, "|"));
}

function isMarkdownRow(line) {
  const source = String(line).trim();
  return source.includes("|") && !source.startsWith("###");
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/u.test(String(cell).replace(/\s/gu, "")));
}

function columnKey(label, index, used) {
  const normalized = compact(label, 120);
  const canonical = CANONICAL_COLUMN_KEYS.find(([, pattern]) => pattern.test(normalized))?.[0];
  const ascii = normalized.toLowerCase().replace(/[^a-z0-9]+/gu, "_").replace(/^_+|_+$/gu, "");
  const base = canonical || ascii || `column_${index + 1}`;
  const key = used.has(base) ? `${base}_${index + 1}` : base;
  used.add(key);
  return key;
}

function tableId(itemId, index) {
  const safeItemId = String(itemId).replace(/[^a-zA-Z0-9_.-]/gu, "_");
  return `${safeItemId || "item"}-table-${index + 1}`;
}

function parseTableGroup(group, itemId, index) {
  if (group.length < 2) return null;
  const header = splitMarkdownRow(group[0]);
  const separator = splitMarkdownRow(group[1]);
  if (!header.length || !isSeparatorRow(separator)) return null;
  const usedKeys = new Set();
  const columns = header.map((label, columnIndex) => ({
    key: columnKey(label, columnIndex, usedKeys),
    label: compact(label, 160) || `字段 ${columnIndex + 1}`,
  }));
  const rows = group.slice(2).map(line => {
    const cells = splitMarkdownRow(line);
    return Object.fromEntries(columns.map((column, columnIndex) => [column.key, text(cells[columnIndex] || "", 1000).trim()]));
  });
  return {
    id: tableId(itemId, index),
    name: "必要统计表",
    columns,
    rows,
  };
}

function tablesFromSections(lines, itemId) {
  const tables = [];
  let group = [];
  const flush = () => {
    if (group.length) {
      const parsed = parseTableGroup(group, itemId, tables.length);
      if (parsed) tables.push(parsed);
    }
    group = [];
  };
  for (const line of Array.isArray(lines) ? lines : []) {
    if (isMarkdownRow(line)) group.push(line);
    else flush();
  }
  flush();
  return tables;
}

function tableDataFromSections(lines, itemId) {
  const tables = tablesFromSections(lines, itemId);
  if (!tables.length) return null;
  return { tables, columns: tables[0].columns, rows: tables[0].rows };
}

function normalizedReviewStatus(row) {
  return compact(row.review_status ?? row.reviewStatus, 40).toLowerCase();
}

export class ApprovedSampleBridgeError extends Error {
  constructor(code, message, field = undefined) {
    super(message);
    this.name = "ApprovedSampleBridgeError";
    this.code = code;
    if (field !== undefined) this.field = field;
  }
}

/**
 * Parse one library row. Any row that is not an approved, non-empty sample is
 * rejected instead of being silently downgraded to a draft.
 */
export function normalizeApprovedSampleRow(row, scope = {}) {
  if (!isRecord(row)) fail("ROW_REQUIRED", "训练样稿必须是对象");
  const rowScope = {
    batch_id: requiredText(row.batch_id ?? row.batchId, "batch_id", 120),
    company_key: requiredText(row.company_key ?? row.companyKey, "company_key", 160),
    item_id: requiredText(row.item_id ?? row.itemId, "item_id", 100),
  };
  const expectedScope = normalizeScope(scope);
  assertScope(rowScope, expectedScope);
  if (normalizedReviewStatus(row) !== APPROVED_STATUS) {
    fail("SAMPLE_NOT_APPROVED", "只有 review_status=approved 的样稿可以桥接到正式快速填报", "review_status");
  }

  const markdown = text(row.item_markdown ?? row.itemMarkdown, 100000);
  if (!markdown.trim()) fail("EMPTY_MARKDOWN", "训练样稿 Markdown 为空，不能桥接", "item_markdown");
  const sections = extractSections(markdown);
  const guidance = bodyFromSections(sections.target);
  const content = bodyFromSections(sections.body);
  if (!content.trim()) fail("EMPTY_BODY", "训练样稿的快速填报正文为空，不能桥接", "content");
  const tableData = tableDataFromSections(sections.tables, rowScope.item_id);

  const itemTitle = requiredText(row.item_title ?? row.itemTitle, "item_title", 500);
  const sourcePath = requiredText(row.source_path ?? row.sourcePath, "source_path", 2000);
  const sourceSha256 = compact(row.source_sha256 ?? row.sourceSha256, 80).toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(sourceSha256)) fail("SOURCE_HASH_REQUIRED", "正式链路消费的样稿必须带有效 source_sha256", "source_sha256");
  const reviewedBy = Number(row.reviewed_by ?? row.reviewedBy);
  if (!Number.isInteger(reviewedBy) || reviewedBy < 1) fail("REVIEWER_REQUIRED", "正式链路消费的样稿必须带审批人", "reviewed_by");
  const reviewedAtValue = row.reviewed_at ?? row.reviewedAt;
  if (!reviewedAtValue || Number.isNaN(new Date(reviewedAtValue).getTime())) fail("REVIEW_TIME_REQUIRED", "正式链路消费的样稿必须带有效审批时间", "reviewed_at");
  const provenance = {
    source: "training_sample_library",
    source_path: sourcePath,
    source_sha256: sourceSha256,
    review_status: APPROVED_STATUS,
    reviewed_by: reviewedBy,
    reviewed_at: new Date(reviewedAtValue).toISOString(),
    basis_markdown: bodyFromSections(sections.basis),
    audit_markdown: bodyFromSections(sections.audit),
  };

  return {
    schema_version: APPROVED_SAMPLE_BRIDGE_SCHEMA_VERSION,
    scope: { ...rowScope },
    batch_id: rowScope.batch_id,
    company_key: rowScope.company_key,
    company_name: compact(row.company_name ?? row.companyName, 500),
    industry: compact(row.industry, 300),
    case_name: compact(row.case_name ?? row.caseName, 500),
    item_id: rowScope.item_id,
    item_title: itemTitle,
    guidance,
    content,
    table_data: tableData,
    statistical_table: tableData,
    provenance,
    // The formal consumer can pass this object directly to the filing layer;
    // all source/reference details remain outside content and table_data.
    item: {
      item_id: rowScope.item_id,
      item_title: itemTitle,
      guidance,
      content,
      table_data: tableData,
    },
  };
}

/**
 * Convert a preloaded collection while preserving one explicit batch/company
 * boundary. Duplicate item IDs are rejected to avoid nondeterministic writes.
 */
export function bridgeApprovedSamples(rows, scope = {}) {
  if (!Array.isArray(rows)) fail("ROWS_REQUIRED", "训练样稿集合必须是数组");
  const expectedScope = normalizeScope(scope, { requireBatch: true, requireCompany: true });
  const samples = rows.map(rowValue => normalizeApprovedSampleRow(rowValue, expectedScope));
  const seenItems = new Set();
  for (const sample of samples) {
    if (seenItems.has(sample.item_id)) fail("DUPLICATE_ITEM", `同一批次和企业中重复出现披露项 ${sample.item_id}`, "item_id");
    seenItems.add(sample.item_id);
  }
  return {
    schema_version: APPROVED_SAMPLE_BRIDGE_SCHEMA_VERSION,
    scope: {
      batch_id: expectedScope.batch_id,
      company_key: expectedScope.company_key,
      item_id: expectedScope.item_id || null,
    },
    count: samples.length,
    samples,
  };
}

function normalizeLimit(value) {
  if (value === undefined || value === null || String(value).trim() === "") return APPROVED_SAMPLE_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) fail("INVALID_LIMIT", "limit 必须是正整数", "limit");
  return Math.min(parsed, APPROVED_SAMPLE_LIMIT);
}

export const APPROVED_SAMPLE_QUERY = `
  SELECT id, batch_id, company_key, company_name, industry, case_name, item_id, item_title,
         item_markdown, source_path, source_sha256, review_status, reviewed_by, reviewed_at
    FROM training_sample_library
   WHERE batch_id = $1
     AND company_key = $2
     AND ($3 = '' OR item_id = $3)
     AND review_status = 'approved'
   ORDER BY item_id
   LIMIT $4
`.trim();

/**
 * Read only the explicitly scoped approved rows. The pool is injected so the
 * service remains unit-testable and does not own process-wide DB state.
 */
export async function loadApprovedSamples(pool, scope = {}) {
  if (!pool || typeof pool.query !== "function") fail("POOL_REQUIRED", "需要提供带 query 方法的数据库连接池");
  const readScope = normalizeScope(scope, { requireBatch: true, requireCompany: true });
  const limit = normalizeLimit(scope.limit);
  const result = await pool.query(APPROVED_SAMPLE_QUERY, [
    readScope.batch_id,
    readScope.company_key,
    readScope.item_id,
    limit,
  ]);
  if (!result || !Array.isArray(result.rows)) fail("INVALID_QUERY_RESULT", "训练样稿查询结果缺少 rows 数组");
  return bridgeApprovedSamples(result.rows, readScope);
}

export default {
  APPROVED_SAMPLE_BRIDGE_SCHEMA_VERSION,
  APPROVED_SAMPLE_LIMIT,
  APPROVED_SAMPLE_QUERY,
  ApprovedSampleBridgeError,
  normalizeApprovedSampleRow,
  bridgeApprovedSamples,
  loadApprovedSamples,
};
