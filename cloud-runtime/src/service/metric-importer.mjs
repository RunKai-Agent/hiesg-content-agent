const MAX_IMPORT_ROWS = 500;
const FACT_EVIDENCE_STATUSES = new Set(["provided", "not_applicable", "not_available", "to_be_collected", "conflicting"]);

const text = value => String(value ?? "").trim();
const first = (row, keys) => keys.map(key => row?.[key]).find(value => value !== undefined && value !== null);

function parseDelimitedRecords(value, delimiter) {
  const source = String(value ?? "").replace(/^\uFEFF/u, "");
  const records = [];
  let record = [];
  let cell = "";
  let quoted = false;
  const pushCell = () => { record.push(cell); cell = ""; };
  const pushRecord = () => {
    pushCell();
    if (record.some(value => text(value))) records.push(record);
    record = [];
  };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { cell += '"'; index += 1; continue; }
      quoted = !quoted;
    } else if (!quoted && char === delimiter) pushCell();
    else if (!quoted && char === "\n") pushRecord();
    else if (char !== "\r") cell += char;
  }
  if (quoted) throw new Error("CSV 存在未闭合的引号字段。");
  if (cell || record.length) pushRecord();
  return records;
}

/**
 * Parse the narrow, documented batch-import CSV contract. The parser accepts
 * comma- or tab-delimited files and preserves every cell as supplied; all
 * semantic checks remain in validateMetricImportRows.
 */
export function parseMetricCsv(value, { maxRows = MAX_IMPORT_ROWS } = {}) {
  const source = String(value ?? "").replace(/^\uFEFF/u, "");
  const firstLine = source.split(/\r?\n/u, 1)[0] || "";
  const delimiter = firstLine.split("\t").length > firstLine.split(",").length ? "\t" : ",";
  const records = parseDelimitedRecords(source, delimiter);
  if (!records.length) throw new Error("CSV 没有表头和数据行。");
  const headers = records[0].map((header, index) => text(header) || `column_${index + 1}`);
  const normalizedHeaders = headers.map(header => header.toLowerCase());
  const duplicateHeaders = normalizedHeaders.filter((header, index) => normalizedHeaders.indexOf(header) !== index);
  if (duplicateHeaders.length) throw new Error(`CSV 存在重复列名：${[...new Set(duplicateHeaders)].join("、")}`);
  if (records.length - 1 > maxRows) throw new Error(`单次最多导入 ${maxRows} 行。`);
  const rows = records.slice(1).map((cells, index) => {
    const row = Object.fromEntries(headers.map((header, column) => [header, cells[column] ?? ""]));
    row.source_row_number = index + 2;
    return row;
  });
  return { delimiter, headers, rows };
}

function dateValue(value) {
  const candidate = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;
  const date = new Date(`${candidate}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== candidate ? null : candidate;
}

function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const candidate = text(value).replace(/,/g, "");
  if (!candidate || !/^-?(?:\d+\.?\d*|\.\d+)$/.test(candidate)) return null;
  const parsed = Number(candidate);
  return Number.isFinite(parsed) ? parsed : null;
}

function evidenceIds(value) {
  const values = Array.isArray(value) ? value : text(value).split(/[\s,，、]+/u).filter(Boolean);
  return values.map(item => Number(item)).filter(item => Number.isInteger(item) && item > 0);
}

function unitMatches(unit, preferredUnits) {
  const normalized = text(unit).replace(/\s+/g, "");
  return (Array.isArray(preferredUnits) ? preferredUnits : []).some(value => text(value).replace(/\s+/g, "") === normalized);
}

function issue(rowNumber, code, message, field = null) {
  return { row_number: rowNumber, code, message, field };
}

/**
 * Validate rows before they are written to company_facts. This function is
 * deliberately database-free so the UI and CSV/XLSX parser can share
 * exactly the same rules. Validation never converts units or invents dates,
 * boundaries, evidence IDs, or zero-value confirmation.
 */
export function validateMetricImportRows(rows, dictionary, { maxRows = MAX_IMPORT_ROWS } = {}) {
  const errors = [];
  const warnings = [];
  const normalized = [];
  const metrics = Array.isArray(dictionary?.metrics) ? dictionary.metrics : [];
  const metricByCode = new Map(metrics.map(metric => [text(metric.code), metric]));
  const input = Array.isArray(rows) ? rows : [];
  if (!Array.isArray(rows)) errors.push(issue(0, "rows_required", "rows 必须是数组。", "rows"));
  if (input.length > maxRows) errors.push(issue(0, "row_limit_exceeded", `单次最多导入 ${maxRows} 行。`, "rows"));
  const seen = new Set();

  input.slice(0, maxRows).forEach((row, index) => {
    const rowNumber = index + 1;
    const rowErrors = [];
    const rowWarnings = [];
    const metricCode = text(first(row, ["metric_code", "metricCode", "指标编码", "编码"]));
    const itemId = text(first(row, ["item_id", "itemId", "披露项编号", "披露项"]));
    const metric = metricByCode.get(metricCode);
    const rawValue = first(row, ["value_numeric", "value", "数值", "数值或文本"]);
    const rawText = first(row, ["value_text", "文本值", "说明"]);
    const hasValue = rawValue !== undefined && rawValue !== null && text(rawValue) !== ""
      || rawText !== undefined && rawText !== null && text(rawText) !== "";
    const parsedNumeric = numericValue(rawValue);
    const valueText = parsedNumeric === null && hasValue ? text(rawText ?? rawValue) : null;
    const unit = text(first(row, ["unit", "单位"]));
    const periodStart = dateValue(first(row, ["period_start", "periodStart", "期间开始"]));
    const periodEnd = dateValue(first(row, ["period_end", "periodEnd", "期间结束"]));
    const boundary = text(first(row, ["boundary", "组织边界", "边界"]));
    const importedEvidenceIds = evidenceIds(first(row, ["evidence_ids", "evidenceIds", "证据ID"]));
    const rawEvidence = first(row, ["evidence_ids", "evidenceIds", "证据ID"]);
    const evidenceStatus = text(first(row, ["evidence_status", "evidenceStatus", "证据状态"])) || (importedEvidenceIds.length ? "provided" : hasValue ? "to_be_collected" : "not_available");
    const rawConfidence = first(row, ["confidence", "置信度"]);
    const confidence = rawConfidence === undefined || rawConfidence === null || text(rawConfidence) === "" ? null : numericValue(rawConfidence);
    const rawZeroConfirmed = first(row, ["zero_confirmed", "zeroConfirmed", "0值已核实"]);
    const zeroConfirmed = rawZeroConfirmed === true || ["true", "yes", "y", "是", "已核实"].includes(text(rawZeroConfirmed).toLowerCase());
    const key = `${itemId}|${metricCode}|${periodStart || ""}|${periodEnd || ""}|${unit}`;

    if (!metricCode) rowErrors.push(issue(rowNumber, "metric_code_required", "缺少指标编码。", "metric_code"));
    else if (!metric) rowErrors.push(issue(rowNumber, "metric_code_unknown", `指标编码 ${metricCode} 不在当前版本指标字典中。`, "metric_code"));
    if (!itemId) rowErrors.push(issue(rowNumber, "item_id_required", "缺少披露项编号，系统不自动猜测指标归属。", "item_id"));
    else if (metric && !metric.item_ids.some(id => String(id) === itemId)) rowErrors.push(issue(rowNumber, "item_metric_mismatch", `指标 ${metricCode} 未登记到披露项 ${itemId}。`, "item_id"));
    if (metric && !unit) rowErrors.push(issue(rowNumber, "unit_required", `${metric.name} 有数值时必须填写单位。`, "unit"));
    if (metric && unit && !unitMatches(unit, metric.preferred_units)) rowErrors.push(issue(rowNumber, "unit_not_allowed", `单位 ${unit} 不在指标 ${metricCode} 的首选单位范围内，不自动换算。`, "unit"));
    if (hasValue && parsedNumeric === null && !valueText) rowErrors.push(issue(rowNumber, "value_invalid", "数值为空且没有可保留的文本值。", "value"));
    if (hasValue && metric && parsedNumeric !== null && metric.value_type === "integer" && !Number.isInteger(parsedNumeric)) rowErrors.push(issue(rowNumber, "integer_required", `${metric.name} 必须为整数。`, "value"));
    if (hasValue && metric && parsedNumeric !== null && metric.value_type === "percentage" && (parsedNumeric < 0 || parsedNumeric > 100)) rowErrors.push(issue(rowNumber, "percentage_out_of_range", `${metric.name} 必须在 0% 至 100% 之间。`, "value"));
    if (hasValue && metric && parsedNumeric !== null && parsedNumeric < 0) rowErrors.push(issue(rowNumber, "negative_value", `${metric.name} 不接受负数。`, "value"));
    if (hasValue && (!periodStart || !periodEnd)) rowErrors.push(issue(rowNumber, "period_required", "已有数值的指标必须填写 YYYY-MM-DD 形式的期间开始和结束日期。", "period_start/period_end"));
    if (periodStart && periodEnd && periodStart > periodEnd) rowErrors.push(issue(rowNumber, "period_order_invalid", "期间开始日期不能晚于结束日期。", "period_start/period_end"));
    if (hasValue && !boundary) rowErrors.push(issue(rowNumber, "boundary_required", "已有数值的指标必须填写组织边界。", "boundary"));
    if (!FACT_EVIDENCE_STATUSES.has(evidenceStatus)) rowErrors.push(issue(rowNumber, "evidence_status_invalid", `证据状态 ${evidenceStatus} 不受支持。`, "evidence_status"));
    if (rawConfidence !== undefined && rawConfidence !== null && text(rawConfidence) && (confidence === null || confidence < 0 || confidence > 1)) rowErrors.push(issue(rowNumber, "confidence_invalid", "置信度必须是 0 至 1 之间的数字。", "confidence"));
    if (evidenceStatus === "provided" && !importedEvidenceIds.length) rowErrors.push(issue(rowNumber, "evidence_required", "证据状态为 provided 时必须填写 evidence_ids。", "evidence_ids"));
    if (rawEvidence !== undefined && rawEvidence !== null && text(rawEvidence) && importedEvidenceIds.length !== (Array.isArray(rawEvidence) ? rawEvidence.length : text(rawEvidence).split(/[\s,，、]+/u).filter(Boolean).length)) rowErrors.push(issue(rowNumber, "evidence_id_invalid", "证据 ID 必须是正整数数组或以逗号分隔的正整数。", "evidence_ids"));
    if (parsedNumeric === 0 && !importedEvidenceIds.length && !zeroConfirmed) rowErrors.push(issue(rowNumber, "zero_requires_confirmation", "0 值必须带证据 ID 或明确的责任部门核实确认。", "zero_confirmed/evidence_ids"));
    if (hasValue && parsedNumeric !== null && !importedEvidenceIds.length && rowErrors.length === 0) rowWarnings.push(issue(rowNumber, "evidence_pending", "数值暂未回链证据片段，将保持待核实且不能通过正式披露导出。", "evidence_ids"));
    if (text(first(row, ["approval_status", "approvalStatus", "审批状态"])).toLowerCase() === "approved") rowErrors.push(issue(rowNumber, "approval_not_allowed", "批量导入不得直接标记 approved，必须经过企业审核。", "approval_status"));
    if (seen.has(key) && metricCode && itemId) rowErrors.push(issue(rowNumber, "duplicate_in_import", "当前批次存在相同披露项、指标、期间和单位的重复行。", "metric_code"));
    if (metricCode && itemId) seen.add(key);

    errors.push(...rowErrors);
    warnings.push(...rowWarnings);
    if (!rowErrors.length) normalized.push({
      item_id: itemId,
      metric_code: metricCode,
      metric_name: metric?.name || text(first(row, ["metric_name", "metricName", "指标名称"])),
      value_numeric: parsedNumeric,
      value_text: valueText,
      unit,
      boundary,
      period_start: periodStart,
      period_end: periodEnd,
      evidence_status: importedEvidenceIds.length ? "provided" : evidenceStatus,
      evidence_ids: importedEvidenceIds,
      confidence,
      source_row_number: Number(first(row, ["source_row_number", "row_number", "行号"])) || null,
      source_sheet: text(first(row, ["source_sheet", "sheet", "工作表"])),
    });
  });

  const pendingEvidenceRows = normalized.filter(row => (row.value_numeric !== null || row.value_text) && !row.evidence_ids.length).length;
  return {
    rows: normalized,
    errors,
    warnings,
    summary: {
      input_rows: input.length,
      valid_rows: normalized.length,
      error_count: errors.length,
      warning_count: warnings.length,
      numeric_rows: normalized.filter(row => row.value_numeric !== null).length,
      pending_evidence_rows: pendingEvidenceRows,
      ready_for_generation: errors.length === 0 && pendingEvidenceRows === 0,
    },
  };
}

export const metricImportLimits = Object.freeze({ maxRows: MAX_IMPORT_ROWS });
