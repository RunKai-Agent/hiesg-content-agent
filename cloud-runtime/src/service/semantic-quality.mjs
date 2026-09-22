/**
 * ESG 结构化披露的语义质量校验。
 *
 * 这是一个无副作用纯函数模块：不读取数据库、不调用模型，也不修改输入。
 * 调用方可以把检索到的企业事实和证据片段作为 context 传入 /generate。
 *
 * 结果状态约定：
 * - passed：口径、期间、边界、数值和证据均可继续流转；
 * - pending：只能标记为待核实，publishable/trainable 均为 false；
 * - failed：存在确定性错误，必须阻断发布和训练。
 */

const PENDING_MARKERS = new Set([
  "",
  "-",
  "—",
  "–",
  "待补充",
  "待核实",
  "待确认",
  "暂无",
  "未提供",
  "未披露",
  "n/a",
  "na",
  "null",
  "undefined",
]);

const UNIT_ALIASES = new Map([
  ["吨", "t"],
  ["t", "t"],
  ["公吨", "t"],
  ["千克", "kg"],
  ["公斤", "kg"],
  ["kg", "kg"],
  ["克", "g"],
  ["g", "g"],
  ["吨co2e", "tco2e"],
  ["吨二氧化碳当量", "tco2e"],
  ["tco2e", "tco2e"],
  ["tco2e", "tco2e"],
  ["co2e", "co2e"],
  ["千瓦时", "kwh"],
  ["kwh", "kwh"],
  ["兆瓦时", "mwh"],
  ["mwh", "mwh"],
  ["吉瓦时", "gwh"],
  ["gwh", "gwh"],
  ["立方米", "m3"],
  ["m3", "m3"],
  ["平方米", "m2"],
  ["m2", "m2"],
  ["平方公里", "km2"],
  ["km2", "km2"],
  ["万元", "cny10k"],
  ["人民币万元", "cny10k"],
  ["亿元", "cny100m"],
  ["人民币亿元", "cny100m"],
  ["元", "cny"],
  ["人民币元", "cny"],
  ["%", "percent"],
  ["％", "percent"],
  ["百分比", "percent"],
  ["人", "person"],
  ["人次", "person_times"],
  ["户", "household"],
  ["项", "item"],
  ["件", "item"],
  ["小时", "hour"],
  ["天", "day"],
  ["日", "day"],
]);

const UNIT_CATEGORIES = new Map([
  ["t", "mass"],
  ["kg", "mass"],
  ["g", "mass"],
  ["tco2e", "emissions"],
  ["co2e", "emissions"],
  ["kwh", "energy"],
  ["mwh", "energy"],
  ["gwh", "energy"],
  ["m3", "volume"],
  ["m2", "area"],
  ["km2", "area"],
  ["cny", "currency"],
  ["cny10k", "currency"],
  ["cny100m", "currency"],
  ["percent", "ratio"],
  ["person", "people"],
  ["person_times", "people_times"],
  ["household", "count"],
  ["item", "count"],
  ["hour", "time"],
  ["day", "time"],
]);

const NON_NEGATIVE_CODE = /(?:^|[_:-])(?:scope[123]|ghg|emission|carbon|energy|electric|power|water|waste|employee|headcount|training|incident|injur|fatal|fine|penalt|事故|排放|能源|电力|用水|废弃物|员工|培训|伤亡|罚款)/iu;

const asText = value => String(value ?? "").trim();

function normalizedText(value) {
  return asText(value)
    .normalize("NFKC")
    .replace(/[₂]/gu, "2")
    .replace(/[₃]/gu, "3")
    .replace(/[₁]/gu, "1")
    .toLowerCase()
    .replace(/[\s\u00a0]/gu, "")
    .trim();
}

export function normalizeUnit(value) {
  const normalized = normalizedText(value);
  return UNIT_ALIASES.get(normalized) || normalized;
}

export function unitCategory(value) {
  return UNIT_CATEGORIES.get(normalizeUnit(value)) || "unknown";
}

export function unitsCompatible(actual, expected) {
  const a = normalizeUnit(actual);
  const e = normalizeUnit(expected);
  return Boolean(a && e && (a === e || (unitCategory(a) !== "unknown" && unitCategory(a) === unitCategory(e) && a === e)));
}

export function isPendingValue(value) {
  const normalized = normalizedText(value);
  return PENDING_MARKERS.has(normalized);
}

function parseDateParts(value) {
  const year = Number(value?.year);
  const month = value?.month == null ? null : Number(value.month);
  const day = value?.day == null ? null : Number(value.day);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  if (month != null && (!Number.isInteger(month) || month < 1 || month > 12)) return null;
  if (day != null && (!Number.isInteger(day) || day < 1 || day > new Date(Date.UTC(year, month || 1, 0)).getUTCDate())) return null;
  return { year, month, day };
}

function dateFromParts(parts, endOfMonth = false) {
  if (!parts) return null;
  const month = parts.month || (endOfMonth ? 12 : 1);
  const day = parts.day || (endOfMonth ? new Date(Date.UTC(parts.year, month, 0)).getUTCDate() : 1);
  return `${String(parts.year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function periodRange(parts, granularity) {
  if (!parts) return null;
  if (granularity === "year") return { start: `${parts.year}-01-01`, end: `${parts.year}-12-31`, granularity };
  if (granularity === "quarter") {
    const month = parts.month;
    const startMonth = (month - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    return {
      start: `${parts.year}-${String(startMonth).padStart(2, "0")}-01`,
      end: `${parts.year}-${String(endMonth).padStart(2, "0")}-${new Date(Date.UTC(parts.year, endMonth, 0)).getUTCDate()}`,
      granularity,
    };
  }
  if (granularity === "month") {
    return {
      start: `${parts.year}-${String(parts.month).padStart(2, "0")}-01`,
      end: `${parts.year}-${String(parts.month).padStart(2, "0")}-${new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate()}`,
      granularity,
    };
  }
  const date = dateFromParts(parts);
  return date ? { start: date, end: date, granularity: "day" } : null;
}

function stripPeriodPrefix(value) {
  return asText(value)
    .replace(/^(?:报告期|统计期间|期间|数据期间|披露期间)\s*[:：]?\s*/u, "")
    .replace(/[（(]\s*(?:报告期|统计期间)\s*[)）]/gu, "")
    .trim();
}

export function parsePeriod(value) {
  if (value && typeof value === "object") {
    if (!value.start || !value.end) return null;
    return { start: asText(value.start), end: asText(value.end), granularity: value.granularity || "range" };
  }
  const raw = stripPeriodPrefix(value);
  if (!raw || isPendingValue(raw)) return null;
  const rangeMatch = raw.match(/^(.+?)\s*(?:至|到|~|～|—|–)\s*(.+)$/u)
    || raw.match(/^(\d{4}[/.年]\d{1,2}[/.月]\d{1,2}日?)\s*-\s*(\d{4}[/.年]\d{1,2}[/.月]\d{1,2}日?)$/u)
    || raw.match(/^(\d{4}-\d{2}-\d{2})\s*-\s*(\d{4}-\d{2}-\d{2})$/u);
  if (rangeMatch) {
    const start = parsePeriod(rangeMatch[1]);
    const end = parsePeriod(rangeMatch[2]);
    if (!start || !end || start.start > end.end) return null;
    return { start: start.start, end: end.end, granularity: "range" };
  }
  let match = raw.match(/^(\d{4})\s*(?:年|年度)?$/u);
  if (match) return periodRange(parseDateParts({ year: match[1] }), "year");
  match = raw.match(/^(\d{4})\s*(?:年)?\s*(?:Q|q|季度)\s*([1-4])$/u) || raw.match(/^(\d{4})\s*年\s*第?([1-4])季度$/u);
  if (match) return periodRange(parseDateParts({ year: match[1], month: (Number(match[2]) - 1) * 3 + 1 }), "quarter");
  match = raw.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*(?:月)?$/u);
  if (match) return periodRange(parseDateParts({ year: match[1], month: match[2] }), "month");
  match = raw.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*(?:日)?$/u);
  if (match) return periodRange(parseDateParts({ year: match[1], month: match[2], day: match[3] }), "day");
  const iso = raw.match(/^(\d{4}-\d{2}-\d{2})$/u);
  if (iso) return { start: iso[1], end: iso[1], granularity: "day" };
  return null;
}

export function normalizeBoundary(value) {
  const normalized = normalizedText(value)
    .replace(/[，,。；;:：/\\|]/gu, "")
    .replace(/集团合并范围|集团合并口径|公司合并范围/gu, "合并口径");
  const aliases = new Map([
    ["合并口径", "consolidated"],
    ["合并范围", "consolidated"],
    ["consolidated", "consolidated"],
    ["公司本部", "parent_only"],
    ["母公司", "parent_only"],
    ["parentonly", "parent_only"],
    ["运营控制法", "operational_control"],
    ["operationalcontrol", "operational_control"],
    ["股权比例法", "equity_share"],
    ["equityshare", "equity_share"],
  ]);
  return aliases.get(normalized) || normalized;
}

export function parseNumericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? { state: "valid", value } : { state: "invalid", reason: "not_finite" };
  const raw = asText(value);
  if (isPendingValue(raw)) return { state: "pending", value: null };
  const withoutPercent = raw.replace(/[％%]$/u, "").trim();
  const signed = withoutPercent.replace(/^[+\-]/u, "");
  if (/[,，]/u.test(signed) && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(signed.replace(/，/gu, ","))) {
    return { state: "invalid", reason: "bad_grouping" };
  }
  const canonical = withoutPercent.replace(/[，,]/gu, "");
  if (!/^[+\-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+\-]?\d+)?$/iu.test(canonical)) return { state: "invalid", reason: "not_numeric" };
  const parsed = Number(canonical);
  return Number.isFinite(parsed) ? { state: "valid", value: parsed } : { state: "invalid", reason: "not_finite" };
}

function valueFromFact(fact) {
  if (!fact) return null;
  if (fact.value_numeric != null && asText(fact.value_numeric) !== "") return fact.value_numeric;
  if (fact.value_text != null && asText(fact.value_text) !== "") return fact.value_text;
  if (fact.value != null && asText(fact.value) !== "") return fact.value;
  return null;
}

function metricCodeOf(metric) {
  return asText(metric?.metric_code || metric?.metricCode || metric?.code || metric?.metric);
}

function findContextValue(context, names) {
  for (const name of names) if (context?.[name] != null && asText(context[name])) return context[name];
  return null;
}

function targetValues(context, names, nestedNames = []) {
  const values = new Set();
  for (const name of names) {
    const value = context?.[name];
    if (value != null && asText(value)) values.add(asText(value));
  }
  for (const parent of nestedNames) {
    for (const name of names) {
      const value = context?.[parent]?.[name];
      if (value != null && asText(value)) values.add(asText(value));
    }
  }
  return values;
}

function rowCompanyId(row) {
  return asText(row?.company_id || row?.companyId || row?.entity_id || row?.entityId);
}

function rowCompanyName(row) {
  return asText(row?.company_name || row?.companyName || row?.entity_name || row?.entityName);
}

function rowReportId(row) {
  return asText(row?.report_id || row?.reportId);
}

function rowMetricCode(row) {
  return asText(row?.metric_code || row?.metricCode || row?.code || row?.metric);
}

function rowPeriod(row) {
  if (row?.period_start || row?.period_end) return parsePeriod({ start: row.period_start, end: row.period_end, granularity: "range" });
  return parsePeriod(row?.period || row?.report_period || row?.reportPeriod);
}

function periodsEqual(left, right) {
  return Boolean(left && right && left.start === right.start && left.end === right.end);
}

function addResult(results, checkCode, passed, message, fieldPath = null, severity = passed ? "info" : "error", evidenceIds = [], state = passed ? "passed" : severity === "warning" ? "pending" : "failed") {
  results.push({ checkCode, severity, passed, fieldPath, message, evidenceIds, state });
}

function textFields(output) {
  const fields = [];
  for (const [index, paragraph] of (Array.isArray(output?.paragraphs) ? output.paragraphs : []).entries()) fields.push({ text: asText(paragraph?.text), path: `paragraphs[${index}].text` });
  for (const [index, metric] of (Array.isArray(output?.metrics) ? output.metrics : []).entries()) fields.push({ text: asText(metric?.text || metric?.note || metric?.company_name), path: `metrics[${index}]` });
  return fields;
}

function evidenceIdList(value) {
  return Array.isArray(value) ? value.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0) : [];
}

export function validateSemanticQuality(output, context = {}) {
  const results = [];
  const metrics = Array.isArray(output?.metrics) ? output.metrics : [];
  const facts = Array.isArray(context.facts) ? context.facts : [];
  const evidence = Array.isArray(context.evidence) ? context.evidence : [];
  const evidenceById = new Map(evidence.map(row => [Number(row?.id), row]).filter(([id]) => Number.isInteger(id) && id > 0));
  const targetCompanyIds = targetValues(context, ["companyId", "company_id", "entityId", "entity_id"], ["company", "report"]);
  const targetCompanyNames = targetValues(context, ["companyName", "company_name", "entityName", "entity_name"], ["company", "report"]);
  const targetReportIds = targetValues(context, ["reportId", "report_id"], ["report"]);
  const targetUserIds = targetValues(context, ["userId", "user_id"]);
  const foreignCompanyNames = new Set([
    ...(Array.isArray(context.foreignCompanyNames) ? context.foreignCompanyNames : []),
    ...(Array.isArray(context.otherCompanyNames) ? context.otherCompanyNames : []),
  ].map(asText).filter(Boolean));
  for (const row of [...facts, ...evidence]) {
    const companyName = rowCompanyName(row);
    if (companyName && targetCompanyNames.size && !targetCompanyNames.has(companyName)) foreignCompanyNames.add(companyName);
  }

  if (!output || typeof output !== "object" || Array.isArray(output)) {
    addResult(results, "semantic_output_object", false, "结构化输出必须是 JSON 对象", null, "error", [], "failed");
    return { status: "failed", publishable: false, trainable: false, pending: false, results };
  }

  const expectedPeriod = parsePeriod(findContextValue(context, ["reportPeriod", "report_period", "period"]));
  const expectedByMetric = context.expectedMetrics && typeof context.expectedMetrics === "object" ? context.expectedMetrics : {};

  for (const [index, metric] of metrics.entries()) {
    const fieldPath = `metrics[${index}]`;
    const code = metricCodeOf(metric);
    const value = metric?.value;
    const valueState = parseNumericValue(value);
    const hasValue = valueState.state !== "pending";
    const codeFactRows = code ? facts.filter(row => rowMetricCode(row) === code) : [];
    const fact = codeFactRows.find(row => {
      const reportMatches = !targetReportIds.size || !rowReportId(row) || targetReportIds.has(rowReportId(row));
      const companyMatches = !targetCompanyIds.size || !rowCompanyId(row) || targetCompanyIds.has(rowCompanyId(row));
      return reportMatches && companyMatches;
    }) || codeFactRows[0];
    const expected = expectedByMetric[code] && typeof expectedByMetric[code] === "object" ? expectedByMetric[code] : {};
    const expectedUnit = asText(metric?.expected_unit || expected.unit || fact?.unit);
    const expectedBoundary = asText(metric?.expected_boundary || expected.boundary || fact?.boundary);
    const expectedMetricPeriod = parsePeriod(metric?.expected_period || expected.period) || rowPeriod(fact) || expectedPeriod;
    const evidenceIds = evidenceIdList(metric?.evidence_ids);

    if (valueState.state === "pending") {
      addResult(results, "metric_value_pending", false, "指标数值缺失或仍是待补充标记，只能标记待核实", `${fieldPath}.value`, "warning", evidenceIds, "pending");
    } else if (valueState.state === "invalid") {
      addResult(results, "metric_numeric_valid", false, "指标数值不是可解析的有限数字，阻断发布和训练", `${fieldPath}.value`, "error", evidenceIds, "failed");
    } else {
      addResult(results, "metric_numeric_valid", true, "指标数值是有限数字", `${fieldPath}.value`, "info", evidenceIds);
      const allowNegative = metric?.allow_negative === true || fact?.allow_negative === true || expected.allow_negative === true;
      const nonNegative = metric?.non_negative === true || fact?.non_negative === true || expected.non_negative === true || NON_NEGATIVE_CODE.test(`${code} ${metric?.metric_name || metric?.metricName || ""}`);
      if (nonNegative && !allowNegative && valueState.value < 0) addResult(results, "metric_numeric_non_negative", false, "该指标按 ESG 口径不应为负数，阻断发布和训练", `${fieldPath}.value`, "error", evidenceIds, "failed");
      else addResult(results, "metric_numeric_non_negative", true, "指标数值未违反非负约束", `${fieldPath}.value`, "info", evidenceIds);
      if (normalizeUnit(metric?.unit) === "percent" && (valueState.value < 0 || valueState.value > 100)) addResult(results, "metric_numeric_range", false, "百分比指标必须处于 0 至 100 范围", `${fieldPath}.value`, "error", evidenceIds, "failed");
      else addResult(results, "metric_numeric_range", true, "指标数值范围符合单位约束", `${fieldPath}.value`, "info", evidenceIds);
    }

    if (!asText(metric?.unit) && hasValue) addResult(results, "metric_unit_present", false, "已有数值的指标缺少单位，只能标记待核实", `${fieldPath}.unit`, "warning", evidenceIds, "pending");
    else if (hasValue) addResult(results, "metric_unit_present", true, "已有数值的指标包含单位", `${fieldPath}.unit`, "info", evidenceIds);
    if (hasValue && expectedUnit && !unitsCompatible(metric?.unit, expectedUnit)) addResult(results, "metric_unit_consistency", false, `指标单位 ${asText(metric?.unit) || "（空）"} 与事实口径 ${expectedUnit} 不一致`, `${fieldPath}.unit`, "error", evidenceIds, "failed");
    else if (hasValue && expectedUnit) addResult(results, "metric_unit_consistency", true, "指标单位与事实口径一致", `${fieldPath}.unit`, "info", evidenceIds);

    const period = parsePeriod(metric?.period);
    if (hasValue && !asText(metric?.period)) addResult(results, "metric_period_present", false, "已有数值的指标缺少统计期间，只能标记待核实", `${fieldPath}.period`, "warning", evidenceIds, "pending");
    else if (hasValue && !period) addResult(results, "metric_period_valid", false, "统计期间无法解析，阻断发布和训练", `${fieldPath}.period`, "error", evidenceIds, "failed");
    else if (hasValue) addResult(results, "metric_period_valid", true, "统计期间格式有效", `${fieldPath}.period`, "info", evidenceIds);
    if (hasValue && period && expectedMetricPeriod && !periodsEqual(period, expectedMetricPeriod)) addResult(results, "metric_period_consistency", false, `统计期间 ${asText(metric?.period)} 与当前报告/事实期间不一致`, `${fieldPath}.period`, "error", evidenceIds, "failed");
    else if (hasValue && period && expectedMetricPeriod) addResult(results, "metric_period_consistency", true, "统计期间与当前报告/事实期间一致", `${fieldPath}.period`, "info", evidenceIds);

    if (!asText(metric?.boundary) && hasValue) addResult(results, "metric_boundary_present", false, "已有数值的指标缺少组织边界，只能标记待核实", `${fieldPath}.boundary`, "warning", evidenceIds, "pending");
    else if (hasValue) addResult(results, "metric_boundary_present", true, "已有数值的指标包含组织边界", `${fieldPath}.boundary`, "info", evidenceIds);
    if (hasValue && expectedBoundary && normalizeBoundary(metric?.boundary) !== normalizeBoundary(expectedBoundary)) addResult(results, "metric_boundary_consistency", false, `组织边界 ${asText(metric?.boundary) || "（空）"} 与事实口径 ${expectedBoundary} 不一致`, `${fieldPath}.boundary`, "error", evidenceIds, "failed");
    else if (hasValue && expectedBoundary) addResult(results, "metric_boundary_consistency", true, "组织边界与事实口径一致", `${fieldPath}.boundary`, "info", evidenceIds);

    if (fact) {
      const factReportId = rowReportId(fact);
      const factCompanyId = rowCompanyId(fact);
      const factCompanyName = rowCompanyName(fact);
      if ((targetReportIds.size && factReportId && !targetReportIds.has(factReportId))
        || (targetCompanyIds.size && factCompanyId && !targetCompanyIds.has(factCompanyId))
        || (targetCompanyNames.size && factCompanyName && !targetCompanyNames.has(factCompanyName))) {
        addResult(results, "cross_company_fact", false, "匹配到的企业事实不属于当前报告或当前企业，阻断发布和训练", `${fieldPath}.metric_code`, "error", evidenceIds, "failed");
      }
      const approval = asText(fact.approval_status || fact.approvalStatus).toLowerCase();
      const evidenceStatus = asText(fact.evidence_status || fact.evidenceStatus).toLowerCase();
      if (approval === "pending" || evidenceStatus === "to_be_collected" || evidenceStatus === "not_available") addResult(results, "metric_fact_pending", false, "企业事实尚未完成审批或证据收集，只能标记待核实", `${fieldPath}.metric_code`, "warning", evidenceIds, "pending");
      else if (approval === "rejected" || evidenceStatus === "conflicting") addResult(results, "metric_fact_conflict", false, "企业事实被拒绝或存在冲突，阻断发布和训练", `${fieldPath}.metric_code`, "error", evidenceIds, "failed");
      else if (approval || evidenceStatus) addResult(results, "metric_fact_status", true, "企业事实状态可用于当前校验", `${fieldPath}.metric_code`, "info", evidenceIds);
      const factValue = parseNumericValue(valueFromFact(fact));
      if (hasValue && factValue.state === "valid" && valueState.state === "valid" && factValue.value !== valueState.value) addResult(results, "metric_numeric_consistency", false, `生成数值 ${valueState.value} 与企业事实 ${factValue.value} 不一致`, `${fieldPath}.value`, "error", evidenceIds, "failed");
      else if (hasValue && factValue.state === "valid") addResult(results, "metric_numeric_consistency", true, "生成数值与企业事实一致", `${fieldPath}.value`, "info", evidenceIds);
    }

    const declaredCompanyId = asText(metric?.company_id || metric?.companyId || metric?.entity_id || metric?.entityId);
    const declaredCompanyName = asText(metric?.company_name || metric?.companyName || metric?.entity_name || metric?.entityName);
    if ((targetCompanyIds.size && declaredCompanyId && !targetCompanyIds.has(declaredCompanyId))
      || (targetCompanyNames.size && declaredCompanyName && !targetCompanyNames.has(declaredCompanyName))) {
      addResult(results, "cross_company_output", false, "指标显式声明的企业不属于当前企业，阻断发布和训练", fieldPath, "error", evidenceIds, "failed");
    }

    if (hasValue && !evidenceIds.length) addResult(results, "metric_evidence_pending", false, "定量指标没有 evidence_ids，只能标记待核实", `${fieldPath}.evidence_ids`, "warning", evidenceIds, "pending");
    for (const evidenceId of evidenceIds) {
      const row = evidenceById.get(evidenceId);
      if (!row) {
        addResult(results, "evidence_reference_pending", false, `证据 ID ${evidenceId} 不在当前检索上下文中，只能标记待核实`, `${fieldPath}.evidence_ids`, "warning", [evidenceId], "pending");
        continue;
      }
      const foreignReport = targetReportIds.size && rowReportId(row) && !targetReportIds.has(rowReportId(row));
      const foreignCompany = targetCompanyIds.size && rowCompanyId(row) && !targetCompanyIds.has(rowCompanyId(row));
      const foreignUser = targetUserIds.size && asText(row?.user_id || row?.userId) && !targetUserIds.has(asText(row?.user_id || row?.userId));
      if (foreignReport || foreignCompany || foreignUser) addResult(results, "cross_company_evidence", false, `证据 ID ${evidenceId} 不属于当前企业/报告，阻断发布和训练`, `${fieldPath}.evidence_ids`, "error", [evidenceId], "failed");
      else addResult(results, "evidence_scope_consistency", true, `证据 ID ${evidenceId} 已回链当前企业/报告`, `${fieldPath}.evidence_ids`, "info", [evidenceId]);
    }
  }

  for (const field of textFields(output)) {
    for (const foreignName of foreignCompanyNames) {
      if (foreignName && field.text.includes(foreignName)) addResult(results, "cross_company_text", false, `正文包含其他企业名称“${foreignName}”，阻断发布和训练`, field.path, "error", [], "failed");
    }
  }

  if (asText(output.status).toLowerCase() === "needs_review") addResult(results, "output_needs_review", false, "模型已标记 needs_review，只能进入待核实队列", "status", "warning", [], "pending");
  const errors = results.filter(result => result.state === "failed");
  const pending = results.filter(result => result.state === "pending");
  const status = errors.length ? "failed" : pending.length ? "pending" : "passed";
  const publishable = status === "passed" && ["ready", "not_applicable"].includes(asText(output.status));
  const trainable = publishable && asText(output.status) === "ready";
  return { status, publishable, trainable, pending: status === "pending", results, errors: errors.length, pendingCount: pending.length };
}
