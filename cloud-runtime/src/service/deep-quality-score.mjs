const DIMENSION_DEFINITIONS = [
  { key: "standard_coverage", label: "标准覆盖", maxScore: 20 },
  { key: "factual_accuracy", label: "事实准确", maxScore: 20 },
  { key: "data_completeness", label: "数据完整", maxScore: 20 },
  { key: "evidence_traceability", label: "证据可追溯", maxScore: 20 },
  { key: "language_professionalism", label: "语言专业", maxScore: 20 },
];

export const QUALITY_DIMENSIONS = Object.freeze(DIMENSION_DEFINITIONS.map(dimension => Object.freeze({
  key: dimension.key,
  label: dimension.label,
  max_score: dimension.maxScore,
})));

const DIMENSION_ORDER = new Map(DIMENSION_DEFINITIONS.map((dimension, index) => [dimension.key, index]));
const SCORE_THRESHOLD = 80;
const MAX_DIMENSION_SCORE = 20;
const PENDING_MARKERS = new Set([
  "",
  "-",
  "—",
  "n/a",
  "na",
  "待补充",
  "待确认",
  "待核实",
  "待核验",
  "未提供",
  "无法获取",
  "不适用待确认",
]);

const CRITICAL_CODES = new Set([
  "cross_company_fact",
  "cross_company_evidence",
  "cross_company_output",
  "cross_company_text",
  "cross_company_value",
  "metric_fact_conflict",
  "metric_numeric_consistency",
  "metric_numeric_valid",
  "metric_numeric_range",
  "metric_numeric_non_negative",
  "fabricated_value",
  "fabricated_numeric",
  "invented_value",
  "synthetic_numeric",
  "value_not_in_evidence",
  "year_mismatch",
]);

const FACTUAL_CODES = new Set([
  "metric_numeric_valid",
  "metric_numeric_range",
  "metric_numeric_non_negative",
  "metric_numeric_consistency",
  "metric_unit_consistency",
  "metric_period_valid",
  "metric_period_consistency",
  "metric_boundary_consistency",
  "metric_fact_conflict",
  "cross_company_fact",
  "cross_company_output",
  "cross_company_text",
  "fabricated_value",
  "fabricated_numeric",
  "invented_value",
  "synthetic_numeric",
  "value_not_in_evidence",
]);

const COMPLETENESS_CODES = new Set([
  "metric_value_pending",
  "metric_unit_present",
  "metric_period_present",
  "metric_boundary_present",
  "metric_fact_pending",
  "output_needs_review",
  "structured_json",
  "paragraphs_nonempty",
  "missing_field",
  "missing_metric",
  "conflict",
]);

const EVIDENCE_CODES = new Set([
  "metric_evidence_pending",
  "evidence_reference_pending",
  "cross_company_evidence",
  "evidence_scope_consistency",
  "citation_unresolved",
  "missing_enterprise_evidence",
  "evidence_locator_missing",
  "sources",
  "coverage_evidence",
]);

const PRIORITY_RANK = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3 });

const isRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const asText = value => String(value ?? "").trim();
const lower = value => asText(value).toLowerCase();

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.items)) return value.items;
  return value === undefined || value === null || value === "" ? [] : [value];
}

function firstValue(...values) {
  return values.find(value => value !== undefined && value !== null && value !== "");
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function stableTextCompare(left, right) {
  const a = asText(left);
  const b = asText(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function field(row, ...names) {
  if (!isRecord(row)) return undefined;
  return firstValue(...names.map(name => row[name]));
}

function normalizeId(value) {
  const text = asText(value);
  if (!text) return null;
  const numeric = Number(text);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : text;
}

function idKey(value) {
  const normalized = normalizeId(value);
  return normalized === null ? "" : String(normalized);
}

function evidenceIds(value) {
  return [...new Set(asArray(value).map(normalizeId).filter(value => value !== null))];
}

function nodeEvidenceIds(node, linkByPath) {
  const ownIds = evidenceIds(field(node, "evidence_ids", "evidenceIds"));
  const path = field(node, "__path");
  const linked = linkByPath.get(asText(path));
  return [...new Set([...ownIds, ...evidenceIds(linked?.evidence_ids), ...evidenceIds(linked?.resolved_evidence_ids)])];
}

function outputOf(input) {
  if (!isRecord(input)) return {};
  const nested = firstValue(input.output, input.parsed, input.parsed_output, input.output_json);
  if (typeof nested === "string") {
    try {
      const parsed = JSON.parse(nested);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  if (isRecord(nested)) return nested;
  return input;
}

function contextOf(input, context) {
  const embedded = isRecord(input?.context) ? input.context : {};
  return { ...embedded, ...(isRecord(context) ? context : {}) };
}

function sourceOf(input, output, context, names) {
  for (const source of [input, output, context]) {
    for (const name of names) {
      if (source && source[name] !== undefined && source[name] !== null) return source[name];
    }
  }
  return undefined;
}

function reportIdOf(row) {
  return asText(field(row, "report_id", "reportId"));
}

function companyIdOf(row) {
  return asText(field(row, "company_id", "companyId", "entity_id", "entityId"));
}

function companyNameOf(row) {
  return asText(field(row, "company_name", "companyName", "entity_name", "entityName"));
}

function userIdOf(row) {
  return asText(field(row, "user_id", "userId"));
}

function metricCodeOf(metric) {
  return asText(field(metric, "metric_code", "metricCode", "code"));
}

function valueOf(metric) {
  return field(metric, "value", "value_numeric", "valueNumeric", "numeric_value", "numericValue");
}

function parseNumeric(value) {
  const raw = asText(value).replaceAll(",", "");
  if (!raw || PENDING_MARKERS.has(raw.toLowerCase())) return { state: "pending", value: null };
  if (!/^[+\-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+\-]?\d+)?$/iu.test(raw)) return { state: "invalid", value: null };
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? { state: "valid", value: numeric } : { state: "invalid", value: null };
}

function normalizedStatus(value) {
  const status = lower(value);
  if (["failed", "fail", "blocked", "error"].includes(status)) return "failed";
  if (["pending", "needs_review", "pending_review", "review"].includes(status)) return "pending";
  return status === "passed" || status === "ready" || status === "confirmed" || status === "approved"
    ? "passed"
    : "unknown";
}

function semanticResults(semantic) {
  if (!isRecord(semantic)) return [];
  return asArray(firstValue(semantic.results, semantic.checks, semantic.issues))
    .filter(isRecord)
    .map((result, index) => ({
      ...result,
      __index: index,
      code: asText(field(result, "checkCode", "check_code", "code", "rule")) || `semantic_check_${index + 1}`,
      path: asText(field(result, "fieldPath", "field_path", "path")) || null,
      reason: asText(field(result, "message", "reason", "label")) || "语义质量检查未通过",
      state: lower(field(result, "state")) || (result.passed === false && lower(result.severity) === "warning" ? "pending" : result.passed === false ? "failed" : "passed"),
    }));
}

function sourceEvidenceRows(input, output, context, coverage, citationBundle) {
  const rows = [
    ...asArray(context.evidence),
    ...asArray(sourceOf(input, output, context, ["evidence", "evidence_spans", "evidenceSpans"])),
    ...asArray(coverage?.evidence),
    ...asArray(citationBundle?.citations),
  ];
  const byId = new Map();
  for (const row of rows) {
    const id = normalizeId(field(row, "id", "evidence_id", "evidenceId"));
    if (id !== null && !byId.has(idKey(id))) byId.set(idKey(id), row);
  }
  return byId;
}

function isEnterpriseEvidence(row) {
  if (!isRecord(row)) return false;
  if (row.enterprise === true || row.is_enterprise_evidence === true || row.isEnterpriseEvidence === true) return true;
  return Boolean(reportIdOf(row) || companyIdOf(row) || companyNameOf(row));
}

function evidenceMatchesContext(row, context) {
  if (!isRecord(row)) return false;
  const targetReportId = asText(firstValue(context.reportId, context.report_id));
  const targetCompanyId = asText(firstValue(context.companyId, context.company_id, context.entityId, context.entity_id));
  const targetCompanyName = asText(firstValue(context.companyName, context.company_name, context.entityName, context.entity_name));
  const targetUserId = asText(firstValue(context.userId, context.user_id));
  if (targetReportId && reportIdOf(row) && reportIdOf(row) !== targetReportId) return false;
  if (targetCompanyId && companyIdOf(row) && companyIdOf(row) !== targetCompanyId) return false;
  if (targetCompanyName && companyNameOf(row) && companyNameOf(row) !== targetCompanyName) return false;
  if (targetUserId && userIdOf(row) && userIdOf(row) !== targetUserId) return false;
  return true;
}

function isForeignRow(row, context) {
  return isEnterpriseEvidence(row) && !evidenceMatchesContext(row, context);
}

function standardKey(value) {
  if (!isRecord(value)) return asText(value);
  return asText(firstValue(value.id, value.standard_id, value.standardId, value.clause_id, value.clauseId, value.code, value.name, value.title));
}

function metricKey(value) {
  if (!isRecord(value)) return asText(value);
  return asText(firstValue(value.code, value.metric_code, value.metricCode, value.name, value.metric_name, value.metricName));
}

function coverageOf(input, output, context) {
  const coverage = sourceOf(input, output, context, ["coverage", "coverage_matrix", "coverageMatrix"]);
  if (Array.isArray(coverage)) return coverage[0] || {};
  return isRecord(coverage) ? coverage : {};
}

function requiredStandardsOf(input, output, context, coverage) {
  return asArray(firstValue(
    coverage.required_standards,
    coverage.requiredStandards,
    input.required_standards,
    input.requiredStandards,
    output.required_standards,
    output.requiredStandards,
    context.required_standards,
    context.requiredStandards,
  )).map(standardKey).filter(Boolean);
}

function coveredStandardsOf(input, output, context, coverage) {
  return asArray(firstValue(
    coverage.standards,
    coverage.standard_mappings,
    coverage.standardMappings,
    input.standards,
    output.standards,
    context.standards,
  )).map(standardKey).filter(Boolean);
}

function requiredMetricsOf(input, output, context, coverage) {
  return asArray(firstValue(
    coverage.required_metrics,
    coverage.requiredMetrics,
    input.required_metrics,
    input.requiredMetrics,
    output.required_metrics,
    output.requiredMetrics,
    context.required_metrics,
    context.requiredMetrics,
  )).map(metricKey).filter(Boolean);
}

function explicitCoverageCounts(coverage) {
  const nested = firstValue(coverage.standard_coverage, coverage.standardCoverage, coverage.standard_coverage_summary);
  if (!isRecord(nested)) return null;
  const required = Number(firstValue(nested.required_count, nested.requiredCount, nested.total, nested.required));
  const covered = Number(firstValue(nested.covered_count, nested.coveredCount, nested.covered));
  return Number.isFinite(required) && Number.isFinite(covered) ? { required, covered } : null;
}

function foreignCompanyNamesOf(input, output, context) {
  return new Set([
    ...asArray(context.foreignCompanyNames),
    ...asArray(context.foreign_company_names),
    ...asArray(context.otherCompanyNames),
    ...asArray(context.other_company_names),
    ...asArray(input.foreignCompanyNames),
    ...asArray(input.otherCompanyNames),
  ].map(asText).filter(Boolean));
}

function textClaims(output) {
  const claims = [];
  asArray(output.paragraphs).forEach((paragraph, index) => {
    if (!isRecord(paragraph)) return;
    claims.push({ ...paragraph, __path: `paragraphs[${index}]`, __type: "paragraph", text: asText(paragraph.text) });
  });
  asArray(output.metrics).forEach((metric, index) => {
    if (!isRecord(metric)) return;
    const text = asText(firstValue(metric.text, metric.note, metric.metric_name, metric.metricName, metric.metric_code, metric.metricCode));
    claims.push({ ...metric, __path: `metrics[${index}]`, __type: "metric", text });
  });
  return claims;
}

function citationLinksOf(citationBundle) {
  const links = asArray(citationBundle?.evidence_links ?? citationBundle?.evidenceLinks);
  return links.filter(isRecord).map((link, index) => ({
    ...link,
    path: asText(link.path) || null,
    __index: index,
  }));
}

function evidenceAssessment(claims, citationBundle, evidenceById, context) {
  const links = citationLinksOf(citationBundle);
  const linkByPath = new Map(links.filter(link => link.path).map(link => [link.path, link]));
  const referencedIds = new Set();
  const confirmedFacts = [];
  const pendingFacts = [];
  const foreignEvidenceIds = new Set();

  for (const claim of claims) {
    const ids = nodeEvidenceIds(claim, linkByPath);
    ids.forEach(id => referencedIds.add(idKey(id)));
    const rows = ids.map(id => evidenceById.get(idKey(id))).filter(Boolean);
    const foreign = rows.filter(row => isForeignRow(row, context));
    foreign.forEach(row => foreignEvidenceIds.add(idKey(field(row, "id", "evidence_id", "evidenceId"))));
    const complete = Boolean(ids.length)
      && ids.every(id => {
        const row = evidenceById.get(idKey(id));
        return row && isEnterpriseEvidence(row) && evidenceMatchesContext(row, context);
      });
    if (complete) {
      confirmedFacts.push({ path: claim.__path, type: claim.__type, evidence_ids: ids });
    } else {
      pendingFacts.push({
        path: claim.__path,
        type: claim.__type,
        evidence_ids: ids,
        reason: foreign.length ? "证据属于其他企业或报告，不能确认当前企业事实" : "缺少当前企业可回链证据，只能标记pending/建议",
      });
    }
  }

  const bundleUnresolved = evidenceIds(firstValue(citationBundle?.unresolved_evidence_ids, citationBundle?.unresolvedEvidenceIds));
  bundleUnresolved.forEach(id => referencedIds.add(idKey(id)));
  const unresolvedIds = [...referencedIds].filter(id => !evidenceById.has(id));
  const validEnterpriseIds = [...referencedIds].filter(id => {
    const row = evidenceById.get(id);
    return row && isEnterpriseEvidence(row) && evidenceMatchesContext(row, context);
  });
  const hasEnterpriseEvidence = validEnterpriseIds.length > 0;
  const hasClaims = claims.length > 0;
  const status = foreignEvidenceIds.size ? "failed" : hasClaims && confirmedFacts.length === claims.length ? "confirmed" : "pending";
  return {
    claims,
    linkByPath,
    referencedIds: [...referencedIds],
    unresolvedIds,
    validEnterpriseIds,
    foreignEvidenceIds: [...foreignEvidenceIds],
    confirmedFacts,
    pendingFacts,
    hasEnterpriseEvidence,
    hasClaims,
    status,
  };
}

function addDeduction(list, seen, dimension, issue) {
  const code = asText(issue.code) || "quality_issue";
  const path = asText(issue.path) || null;
  const key = `${dimension}:${code}:${path || ""}`;
  if (seen.has(key)) return;
  seen.add(key);
  const points = clamp(Math.ceil(Number(issue.points) || 0), 0, MAX_DIMENSION_SCORE);
  if (!points) return;
  list.push({
    code,
    points,
    deduction: -points,
    reason: asText(issue.reason) || "该质量项需要复核",
    path,
    state: asText(issue.state) || "failed",
    priority: asText(issue.priority) || "medium",
    dimension,
  });
}

function actionFor(code, dimension) {
  const actions = {
    missing_enterprise_evidence: "补充当前企业/报告的可定位证据；在复核前将事实标记为pending/建议。",
    cross_company_text: "移除跨企业表述，并用当前企业证据重写正文。",
    cross_company_evidence: "移除跨企业证据回链，替换为当前企业/报告的证据片段。",
    cross_company_fact: "删除跨企业事实，改用当前企业已核准事实。",
    cross_company_output: "删除正文或指标中的跨企业声明。",
    metric_numeric_consistency: "以当前企业已核准事实重核数值、单位、期间和组织边界。",
    metric_fact_conflict: "解决企业事实冲突并完成复核后再确认数值。",
    metric_numeric_valid: "将数值改为可解析的有限数字，并回链企业证据。",
    year_mismatch: "统一报告年度与正文、表格及证据中的年度口径。",
    standard_missing: "补齐本重点项适用的标准条款映射。",
    missing_standard: "补齐本重点项适用的标准条款映射。",
    coverage_matrix: "补充本重点项的标准覆盖矩阵。",
    missing_metric: "补齐适用指标及其口径。",
    missing_field: "补齐缺失字段，并说明无法取得时的pending原因。",
    metric_value_pending: "补充指标数值或明确标记为pending/建议，不得当作已确认事实。",
    metric_unit_present: "补齐指标单位。",
    metric_period_present: "补齐统计期间。",
    metric_boundary_present: "补齐组织边界。",
    metric_evidence_pending: "为定量指标补充当前企业的evidence_ids。",
    evidence_reference_pending: "将evidence_ids回链到当前报告中的证据片段。",
    citation_unresolved: "修复未解析的引用并保留可定位的来源信息。",
    evidence_locator_missing: "补充来源文档、页码、章节或表格定位信息。",
    placeholders: "清理正式披露正文中的占位符。",
    pending_review: "完成人工复核后再进入正式导出。",
    sources: "登记并回链来源文档。",
    compilation: "补充编制依据和适用口径。",
    language_issue: "按专业、客观、可核验的披露语言重写。",
    empty_report: "补充可审核的正文或结构化指标。",
  };
  return actions[code] || (dimension === "language_professionalism" ? "按专业、客观、可核验的披露语言修改。" : "补齐该质量项并完成复核。");
}

function issuePriority(code, state = "failed", critical = false) {
  if (critical || CRITICAL_CODES.has(code)) return "critical";
  if (["pending", "warning"].includes(lower(state))) return "high";
  if (["language_issue", "placeholders"].includes(code)) return "medium";
  return "high";
}

function keyErrorFrom(code, reason, path, source = "quality", severity) {
  const critical = severity === "critical" || CRITICAL_CODES.has(code);
  return {
    code,
    severity: critical ? "critical" : "high",
    reason: asText(reason) || "质量检查未通过",
    path: asText(path) || null,
    source,
  };
}

function dedupeKeyErrors(errors) {
  const seen = new Set();
  return errors.filter(error => {
    const key = `${error.code}:${error.path || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sortDeductions(left, right) {
  return (DIMENSION_ORDER.get(left.dimension) - DIMENSION_ORDER.get(right.dimension))
    || (PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority])
    || (right.points - left.points)
    || stableTextCompare(left.path, right.path)
    || stableTextCompare(left.code, right.code);
}

function sortRevisions(left, right) {
  return (PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority])
    || (right.points - left.points)
    || stableTextCompare(left.item_id, right.item_id)
    || stableTextCompare(left.path, right.path)
    || stableTextCompare(left.code, right.code)
    || ((left.__index ?? 0) - (right.__index ?? 0));
}

function buildDimension(dimension, deductions) {
  const totalDeduction = deductions.reduce((total, deduction) => total + deduction.points, 0);
  const score = clamp(MAX_DIMENSION_SCORE - totalDeduction, 0, MAX_DIMENSION_SCORE);
  const hasFailed = deductions.some(deduction => deduction.state === "failed" || deduction.priority === "critical");
  const hasPending = deductions.some(deduction => deduction.state === "pending" || deduction.state === "warning");
  const status = hasFailed ? "failed" : hasPending ? "pending" : "passed";
  return {
    key: dimension.key,
    label: dimension.label,
    score,
    max_score: dimension.maxScore,
    deductions: deductions.map(deduction => ({ ...deduction })),
    deduction_reasons: deductions.map(deduction => ({ ...deduction })),
    status,
  };
}

function addSemanticDeductions({ results, deductions, seen, keyErrors }) {
  for (const result of results) {
    const code = result.code;
    const state = result.state === "failed" || result.state === "pending" || result.state === "warning" ? result.state : "passed";
    if (state === "passed") continue;
    const critical = state === "failed" && CRITICAL_CODES.has(code);
    if (state === "failed") {
      const error = keyErrorFrom(code, result.reason, result.path, "semantic_quality", critical ? "critical" : "high");
      keyErrors.push(error);
    }
    let dimension = "data_completeness";
    let points = state === "pending" ? 3 : 5;
    if (EVIDENCE_CODES.has(code) || code.startsWith("evidence_")) {
      dimension = "evidence_traceability";
      points = state === "pending" ? 4 : 8;
    } else if (FACTUAL_CODES.has(code) || code.startsWith("cross_company") || code.includes("numeric_consistency")) {
      dimension = "factual_accuracy";
      points = critical ? MAX_DIMENSION_SCORE : state === "pending" ? 4 : 6;
    } else if (code === "metric_unit_present" || code === "metric_period_present" || code === "metric_boundary_present" || COMPLETENESS_CODES.has(code)) {
      dimension = "data_completeness";
      points = state === "pending" ? 3 : 4;
    }
    addDeduction(deductions[dimension], seen, dimension, {
      code,
      points,
      reason: result.reason,
      path: result.path,
      state,
      priority: issuePriority(code, state, critical),
    });
  }
}

function scoreStandardCoverage(input, output, context, coverage, gate, deductions, seen, keyErrors) {
  const required = [...new Set(requiredStandardsOf(input, output, context, coverage))];
  const covered = [...new Set(coveredStandardsOf(input, output, context, coverage))];
  const counts = explicitCoverageCounts(coverage);
  let missing = [];
  if (counts) {
    missing = Array.from({ length: Math.max(0, counts.required - counts.covered) }, (_, index) => `standard-${index + 1}`);
  } else {
    missing = required.filter(standard => !covered.some(candidate => candidate === standard || candidate.includes(standard) || standard.includes(candidate)));
  }
  if (missing.length) {
    const points = Math.min(MAX_DIMENSION_SCORE, Math.max(4, missing.length * 5));
    addDeduction(deductions.standard_coverage, seen, "standard_coverage", {
      code: "missing_standard",
      points,
      reason: `适用标准条款未完整覆盖：${missing.join("、")}`,
      path: "coverage.standards",
      state: "pending",
      priority: "high",
    });
  } else if (!covered.length && !counts && lower(output.status) !== "not_applicable") {
    addDeduction(deductions.standard_coverage, seen, "standard_coverage", {
      code: "standard_missing",
      points: 10,
      reason: "当前重点项没有可核验的适用标准条款映射，只能标记建议",
      path: "coverage.standards",
      state: "pending",
      priority: "high",
    });
  }
  const blockers = asArray(gate?.blockers).filter(isRecord);
  for (const blocker of blockers) {
    const code = lower(field(blocker, "code", "blocker_code"));
    if (["coverage_matrix", "standard_coverage", "standard_missing"].includes(code)) {
      addDeduction(deductions.standard_coverage, seen, "standard_coverage", {
        code,
        points: 8,
        reason: asText(field(blocker, "label", "message")) || "标准覆盖矩阵缺失",
        path: "export_quality_gate.blockers",
        state: "pending",
        priority: "high",
      });
    }
    if (code === "year_mismatch") keyErrors.push(keyErrorFrom(code, field(blocker, "label", "message"), "export_quality_gate.blockers", "export_quality_gate", "critical"));
  }
  return { required_count: counts?.required ?? required.length, covered_count: counts?.covered ?? covered.length, missing };
}

function scoreFactualAccuracy(input, output, context, facts, evidence, semantic, deductions, seen, keyErrors) {
  const metrics = asArray(output.metrics).filter(isRecord);
  const factByCode = new Map();
  for (const fact of facts) {
    const code = metricCodeOf(fact);
    if (code && !factByCode.has(code)) factByCode.set(code, fact);
  }
  for (const metric of metrics) {
    const code = metricCodeOf(metric);
    const fact = factByCode.get(code);
    if (!fact) continue;
    if (isForeignRow(fact, context)) {
      const error = keyErrorFrom("cross_company_fact", "匹配到的企业事实不属于当前报告或当前企业", `metrics[${metrics.indexOf(metric)}]`, "facts", "critical");
      keyErrors.push(error);
      addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", { ...error, points: MAX_DIMENSION_SCORE, state: "failed", priority: "critical" });
      continue;
    }
    const approval = lower(field(fact, "approval_status", "approvalStatus"));
    const evidenceStatus = lower(field(fact, "evidence_status", "evidenceStatus"));
    if (["rejected", "conflicting"].includes(approval) || evidenceStatus === "conflicting") {
      const reason = "企业事实被拒绝或存在冲突，不能确认生成内容";
      keyErrors.push(keyErrorFrom("metric_fact_conflict", reason, `metrics[${metrics.indexOf(metric)}]`, "facts", "critical"));
      addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", { code: "metric_fact_conflict", points: 18, reason, path: `metrics[${metrics.indexOf(metric)}]`, state: "failed", priority: "critical" });
    }
    const factValue = parseNumeric(valueOf(fact));
    const metricValue = parseNumeric(valueOf(metric));
    if (factValue.state === "valid" && metricValue.state === "valid" && factValue.value !== metricValue.value) {
      const reason = `生成数值${metricValue.value}与企业事实${factValue.value}不一致，疑似虚构或错配数值`;
      keyErrors.push(keyErrorFrom("metric_numeric_consistency", reason, `metrics[${metrics.indexOf(metric)}].value`, "facts", "critical"));
      addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", { code: "metric_numeric_consistency", points: MAX_DIMENSION_SCORE, reason, path: `metrics[${metrics.indexOf(metric)}].value`, state: "failed", priority: "critical" });
    }
  }

  if (!evidence.hasEnterpriseEvidence && evidence.hasClaims) {
    addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", {
      code: "missing_enterprise_evidence",
      points: 6,
      reason: "内容没有当前企业可回链证据，只能标记pending/建议，不得算已确认事实",
      path: "evidence_ids",
      state: "pending",
      priority: "high",
    });
  }
  if (semantic.status === "failed" && !semantic.results.length) {
    addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", {
      code: "semantic_quality_failed",
      points: 8,
      reason: "语义质量状态为failed但没有可定位的检查结果",
      path: "semantic_quality.status",
      state: "failed",
      priority: "high",
    });
  }
}

function scoreDataCompleteness(input, output, context, coverage, gate, semanticResultsList, deductions, seen, keyErrors) {
  const missingFields = asArray(firstValue(output.missing_fields, output.missingFields, input.missing_fields, input.missingFields));
  missingFields.forEach((value, index) => addDeduction(deductions.data_completeness, seen, "data_completeness", {
    code: "missing_field",
    points: 4,
    reason: `缺少字段：${asText(value) || `第${index + 1}项`}`,
    path: "missing_fields",
    state: "pending",
    priority: "high",
  }));
  const conflicts = asArray(firstValue(output.conflicts, input.conflicts));
  conflicts.forEach((value, index) => {
    const reason = `存在待解决的数据冲突：${asText(value) || `第${index + 1}项`}`;
    keyErrors.push(keyErrorFrom("conflict", reason, "conflicts", "output", "high"));
    addDeduction(deductions.data_completeness, seen, "data_completeness", { code: "conflict", points: 6, reason, path: "conflicts", state: "failed", priority: "high" });
  });
  const metrics = asArray(output.metrics).filter(isRecord);
  const requiredMetrics = [...new Set(requiredMetricsOf(input, output, context, coverage))];
  const presentMetrics = new Set(metrics.map(metricKey).filter(Boolean));
  requiredMetrics.filter(code => !presentMetrics.has(code)).forEach(code => addDeduction(deductions.data_completeness, seen, "data_completeness", {
    code: "missing_metric",
    points: 5,
    reason: `适用指标未提供：${code}`,
    path: "metrics",
    state: "pending",
    priority: "high",
  }));
  metrics.forEach((metric, index) => {
    const numeric = parseNumeric(valueOf(metric));
    if (numeric.state !== "pending") {
      for (const [name, code] of [["unit", "metric_unit_present"], ["period", "metric_period_present"], ["boundary", "metric_boundary_present"]]) {
        if (!asText(metric[name])) addDeduction(deductions.data_completeness, seen, "data_completeness", {
          code,
          points: 3,
          reason: `已有数值的指标缺少${name === "unit" ? "单位" : name === "period" ? "统计期间" : "组织边界"}`,
          path: `metrics[${index}].${name}`,
          state: "pending",
          priority: "high",
        });
      }
    }
  });
  const status = lower(output.status);
  if (status === "needs_review" || status === "pending_review") addDeduction(deductions.data_completeness, seen, "data_completeness", {
    code: "pending_review",
    points: 3,
    reason: "重点项仍处于待复核状态",
    path: "status",
    state: "pending",
    priority: "high",
  });
  const blockers = asArray(gate?.blockers).filter(isRecord);
  for (const blocker of blockers) {
    const code = lower(field(blocker, "code", "blocker_code"));
    const mapping = {
      empty_report: [10, "failed"],
      placeholders: [5, "failed"],
      pending_review: [4, "pending"],
      compilation: [4, "pending"],
      sources: [3, "pending"],
    };
    if (!mapping[code]) continue;
    const [points, state] = mapping[code];
    addDeduction(deductions.data_completeness, seen, "data_completeness", {
      code,
      points,
      reason: asText(field(blocker, "label", "message")) || `导出门禁存在${code}阻断项`,
      path: "export_quality_gate.blockers",
      state,
      priority: issuePriority(code, state),
    });
    if (code === "placeholders") keyErrors.push(keyErrorFrom(code, field(blocker, "label", "message"), "export_quality_gate.blockers", "export_quality_gate", "high"));
    if (code === "empty_report") keyErrors.push(keyErrorFrom(code, field(blocker, "label", "message"), "export_quality_gate.blockers", "export_quality_gate", "high"));
  }
  const pendingCount = Number(firstValue(gate?.pendingCount, gate?.pending_count));
  if (Number.isFinite(pendingCount) && pendingCount > 0 && !blockers.some(blocker => lower(field(blocker, "code", "blocker_code")) === "pending_review")) {
    addDeduction(deductions.data_completeness, seen, "data_completeness", {
      code: "pending_review",
      points: Math.min(8, Math.max(3, pendingCount)),
      reason: `导出门禁仍有${pendingCount}项未完成复核`,
      path: "export_quality_gate.pendingCount",
      state: "pending",
      priority: "high",
    });
  }
  return { missing_fields: missingFields.map(asText).filter(Boolean), conflicts: conflicts.map(asText).filter(Boolean), required_metrics: requiredMetrics };
}

function scoreEvidenceTraceability(input, output, context, evidenceAssessmentResult, evidenceById, citationBundle, gate, deductions, seen, keyErrors) {
  const {
    claims,
    referencedIds,
    unresolvedIds,
    validEnterpriseIds,
    foreignEvidenceIds,
    hasEnterpriseEvidence,
  } = evidenceAssessmentResult;
  if (claims.length && !hasEnterpriseEvidence) {
    addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
      code: "missing_enterprise_evidence",
      points: 8,
      reason: "正文或指标没有当前企业可回链证据，只能标记pending/建议",
      path: "evidence_ids",
      state: "pending",
      priority: "high",
    });
  }
  if (unresolvedIds.length) {
    addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
      code: "citation_unresolved",
      points: Math.min(12, unresolvedIds.length * 4),
      reason: `存在未解析的证据 ID：${unresolvedIds.join("、")}`,
      path: "citation_bundle.unresolved_evidence_ids",
      state: "pending",
      priority: "high",
    });
  }
  if (foreignEvidenceIds.length) {
    const reason = `证据 ID ${foreignEvidenceIds.join("、")} 不属于当前企业/报告，阻断确认`;
    keyErrors.push(keyErrorFrom("cross_company_evidence", reason, "evidence_ids", "evidence", "critical"));
    addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
      code: "cross_company_evidence",
      points: MAX_DIMENSION_SCORE,
      reason,
      path: "evidence_ids",
      state: "failed",
      priority: "critical",
    });
  }
  for (const id of validEnterpriseIds) {
    const row = evidenceById.get(idKey(id));
    const hasSource = Boolean(field(row, "report_source_id", "reportSourceId", "source_id", "sourceId", "record_id", "recordId"));
    const hasLocator = Boolean(field(row, "page_number", "pageNumber", "page_no", "pageNo", "section_heading", "sectionHeading", "table_reference", "tableReference", "locator", "excerpt"));
    if (!hasSource || !hasLocator) addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
      code: "evidence_locator_missing",
      points: 2,
      reason: `证据 ID ${id} 缺少完整来源或定位信息`,
      path: "evidence_ids",
      state: "pending",
      priority: "high",
    });
  }
  const blockers = asArray(gate?.blockers).filter(isRecord);
  for (const blocker of blockers) {
    const code = lower(field(blocker, "code", "blocker_code"));
    if (["sources", "coverage_evidence"].includes(code)) addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
      code,
      points: code === "sources" ? 8 : 5,
      reason: asText(field(blocker, "label", "message")) || "导出门禁要求补充证据来源",
      path: "export_quality_gate.blockers",
      state: "pending",
      priority: "high",
    });
  }
  if (!claims.length && !referencedIds.length && lower(output.status) !== "not_applicable") addDeduction(deductions.evidence_traceability, seen, "evidence_traceability", {
    code: "missing_enterprise_evidence",
    points: 8,
    reason: "没有可审计的正文或证据链",
    path: "evidence_ids",
    state: "pending",
    priority: "high",
  });
}

function languageIssuesOf(input, output, languageQuality) {
  const explicit = firstValue(
    languageQuality?.issues,
    languageQuality?.warnings,
    input.language_issues,
    input.languageIssues,
    output.language_issues,
    output.languageIssues,
  );
  return asArray(explicit).map(asText).filter(Boolean);
}

function scoreLanguageProfessionalism(input, output, languageQuality, gate, deductions, seen, keyErrors) {
  const issues = languageIssuesOf(input, output, languageQuality);
  const status = normalizedStatus(languageQuality?.status);
  const claims = textClaims(output);
  const hasText = claims.some(claim => claim.text);
  if (status === "failed" || issues.length) {
    for (const issue of issues.length ? issues : ["语言质量检查未通过"]) addDeduction(deductions.language_professionalism, seen, "language_professionalism", {
      code: "language_issue",
      points: 4,
      reason: issue,
      path: "language_quality.issues",
      state: "failed",
      priority: "medium",
    });
  } else if (status === "pending") {
    addDeduction(deductions.language_professionalism, seen, "language_professionalism", {
      code: "language_issue",
      points: 3,
      reason: "语言专业性尚未完成复核，只能作为建议",
      path: "language_quality.status",
      state: "pending",
      priority: "medium",
    });
  }
  const placeholderCount = Number(firstValue(gate?.placeholderCount, gate?.placeholder_count));
  if (Number.isFinite(placeholderCount) && placeholderCount > 0) addDeduction(deductions.language_professionalism, seen, "language_professionalism", {
    code: "placeholders",
    points: Math.min(8, Math.max(3, placeholderCount)),
    reason: `正文包含${placeholderCount}处占位表达`,
    path: "export_quality_gate.placeholderCount",
    state: "failed",
    priority: "medium",
  });
  if (!hasText && lower(output.status) !== "not_applicable") addDeduction(deductions.language_professionalism, seen, "language_professionalism", {
    code: "empty_report",
    points: 10,
    reason: "没有可供审核的专业正文或指标表达",
    path: "paragraphs",
    state: "failed",
    priority: "high",
  });
  if (languageQuality?.professional === false || languageQuality?.is_professional === false) addDeduction(deductions.language_professionalism, seen, "language_professionalism", {
    code: "language_issue",
    points: 5,
    reason: "语言质量数据明确标记为不专业",
    path: "language_quality.professional",
    state: "failed",
    priority: "medium",
  });
  return { issue_count: issues.length, issues };
}

function explicitErrors(input, output, semanticResultsList, gate, keyErrors) {
  const explicit = [
    ...asArray(input.key_errors),
    ...asArray(input.keyErrors),
    ...asArray(output.key_errors),
    ...asArray(output.keyErrors),
    ...asArray(input.critical_errors),
    ...asArray(input.criticalErrors),
    ...asArray(output.critical_errors),
    ...asArray(output.criticalErrors),
  ];
  for (const error of explicit) {
    if (isRecord(error)) {
      const code = asText(field(error, "code", "checkCode", "check_code")) || "explicit_key_error";
      const reason = asText(field(error, "reason", "message", "label"));
      const severity = lower(field(error, "severity"));
      keyErrors.push(keyErrorFrom(code, reason, field(error, "path", "fieldPath", "field_path"), "input", severity === "critical" ? "critical" : undefined));
    } else if (asText(error)) keyErrors.push(keyErrorFrom(asText(error), asText(error), null, "input"));
  }
  const blockers = asArray(gate?.blockers).filter(isRecord);
  for (const blocker of blockers) {
    const code = lower(field(blocker, "code", "blocker_code"));
    if (CRITICAL_CODES.has(code)) keyErrors.push(keyErrorFrom(code, field(blocker, "label", "message"), "export_quality_gate.blockers", "export_quality_gate", "critical"));
  }
  for (const result of semanticResultsList) {
    const code = result.code.toLowerCase();
    if (code.includes("fabricat") || code.includes("invent") || code.includes("synthetic") || code.includes("cross_company")) keyErrors.push(keyErrorFrom(result.code, result.reason, result.path, "semantic_quality", "critical"));
  }
}

function scoreInput(input, context) {
  const item = isRecord(input) ? input : {};
  const output = outputOf(item);
  const actualContext = contextOf(item, context);
  const coverage = coverageOf(item, output, actualContext);
  const semantic = sourceOf(item, output, actualContext, ["semantic_quality", "semanticQuality", "semantic"]) || {};
  const citationBundle = sourceOf(item, output, actualContext, ["citation_bundle", "citationBundle", "citations"]) || {};
  const gate = sourceOf(item, output, actualContext, ["export_quality_gate", "exportQualityGate", "quality_gate", "qualityGate"]) || {};
  const languageQuality = sourceOf(item, output, actualContext, ["language_quality", "languageQuality", "language"]) || {};
  const semanticResultList = semanticResults(semantic);
  const claims = textClaims(output);
  const evidenceById = sourceEvidenceRows(item, output, actualContext, coverage, citationBundle);
  const evidence = evidenceAssessment(claims, citationBundle, evidenceById, actualContext);
  const facts = asArray(firstValue(actualContext.facts, item.facts, output.facts));
  const deductions = Object.fromEntries(DIMENSION_DEFINITIONS.map(dimension => [dimension.key, []]));
  const seen = new Set();
  const keyErrors = [];

  addSemanticDeductions({ results: semanticResultList, deductions, seen, keyErrors });
  const coverageStats = scoreStandardCoverage(item, output, actualContext, coverage, gate, deductions, seen, keyErrors);
  scoreFactualAccuracy(item, output, actualContext, facts, evidence, { ...semantic, status: normalizedStatus(semantic.status), results: semanticResultList }, deductions, seen, keyErrors);
  const completenessStats = scoreDataCompleteness(item, output, actualContext, coverage, gate, semanticResultList, deductions, seen, keyErrors);
  scoreEvidenceTraceability(item, output, actualContext, evidence, evidenceById, citationBundle, gate, deductions, seen, keyErrors);
  const languageStats = scoreLanguageProfessionalism(item, output, languageQuality, gate, deductions, seen, keyErrors);

  const foreignNames = foreignCompanyNamesOf(item, output, actualContext);
  for (const claim of claims) {
    for (const foreignName of foreignNames) {
      if (foreignName && claim.text.includes(foreignName)) {
        const reason = `正文包含其他企业名称“${foreignName}”，阻断发布和确认`;
        keyErrors.push(keyErrorFrom("cross_company_text", reason, `${claim.__path}.text`, "content", "critical"));
        addDeduction(deductions.factual_accuracy, seen, "factual_accuracy", { code: "cross_company_text", points: MAX_DIMENSION_SCORE, reason, path: `${claim.__path}.text`, state: "failed", priority: "critical" });
      }
    }
  }
  explicitErrors(item, output, semanticResultList, gate, keyErrors);

  const dimensions = Object.fromEntries(DIMENSION_DEFINITIONS.map(dimension => [
    dimension.key,
    buildDimension(dimension, deductions[dimension.key].sort(sortDeductions)),
  ]));
  const dimensionScores = Object.fromEntries(DIMENSION_DEFINITIONS.map(dimension => [dimension.key, dimensions[dimension.key].score]));
  const deductionReasons = DIMENSION_DEFINITIONS.flatMap(dimension => dimensions[dimension.key].deductions.map(deduction => ({
    ...deduction,
    dimension: dimension.key,
    dimension_label: dimension.label,
  }))).sort(sortDeductions);
  const uniqueKeyErrors = dedupeKeyErrors(keyErrors);
  const criticalBlocked = uniqueKeyErrors.some(error => error.severity === "critical");
  const totalScore = clamp(Object.values(dimensionScores).reduce((total, score) => total + score, 0), 0, 100);
  const lowScoreRevisions = deductionReasons.map((deduction, index) => ({
    code: deduction.code,
    priority: deduction.priority,
    points: deduction.points,
    dimension: deduction.dimension,
    dimension_label: deduction.dimension_label,
    path: deduction.path,
    reason: deduction.reason,
    action: actionFor(deduction.code, deduction.dimension),
    state: deduction.state,
    __index: index,
  })).sort(sortRevisions).map(({ __index, ...revision }) => revision);
  const meetsThreshold = totalScore >= SCORE_THRESHOLD && !criticalBlocked;
  const factAssessment = {
    status: evidence.status,
    confirmed_count: evidence.confirmedFacts.length,
    pending_count: evidence.pendingFacts.length,
    has_enterprise_evidence: evidence.hasEnterpriseEvidence,
  };
  const itemId = asText(firstValue(item.item_id, item.itemId, output.item_id, output.itemId, item.id)) || null;
  return {
    schema_version: "deep-quality-score-v1",
    item_id: itemId,
    max_score: 100,
    total_score: totalScore,
    score: totalScore,
    threshold: SCORE_THRESHOLD,
    meets_threshold: meetsThreshold,
    passed_80: meetsThreshold,
    critical_blocked: criticalBlocked,
    status: criticalBlocked ? "blocked" : meetsThreshold ? "passed" : evidence.status === "pending" ? "pending" : "needs_revision",
    dimensions,
    dimension_scores: dimensionScores,
    deduction_reasons: deductionReasons,
    deductions: deductionReasons,
    key_errors: uniqueKeyErrors,
    low_score_revisions: lowScoreRevisions,
    fact_assessment: factAssessment,
    confirmed_facts: evidence.confirmedFacts,
    pending_facts: evidence.pendingFacts,
    coverage: coverageStats,
    completeness: completenessStats,
    language: languageStats,
  };
}

export function scoreDeepQuality(input = {}, context = {}) {
  return scoreInput(input, context);
}

export const scoreDeepQualityItem = scoreDeepQuality;

function itemSort(left, right) {
  return (left.total_score - right.total_score)
    || stableTextCompare(left.item_id, right.item_id)
    || ((left.__index ?? 0) - (right.__index ?? 0));
}

export function scoreDeepQualityBatch(itemsOrOptions = [], context = {}) {
  const options = isRecord(itemsOrOptions) && !Array.isArray(itemsOrOptions) ? itemsOrOptions : {};
  const rawItems = Array.isArray(itemsOrOptions) ? itemsOrOptions : asArray(firstValue(options.items, options.rows, options.outputs));
  const batchContext = isRecord(options.context) ? options.context : context;
  const scored = rawItems.map((item, index) => ({ ...scoreDeepQuality(item, batchContext), __index: index }));
  const sortedItems = [...scored].sort(itemSort).map(({ __index, ...item }) => item);
  const dimensionAverages = Object.fromEntries(DIMENSION_DEFINITIONS.map(dimension => [
    dimension.key,
    round(sortedItems.length ? sortedItems.reduce((total, item) => total + item.dimension_scores[dimension.key], 0) / sortedItems.length : 0),
  ]));
  const revisions = sortedItems
    .filter(item => !item.meets_threshold || item.low_score_revisions.length)
    .flatMap(item => item.low_score_revisions.map((revision, index) => ({ ...revision, item_id: item.item_id, __index: index })))
    .sort(sortRevisions)
    .map(({ __index, ...revision }) => revision);
  const totalScore = sortedItems.reduce((total, item) => total + item.total_score, 0);
  const passedCount = sortedItems.filter(item => item.meets_threshold).length;
  return {
    schema_version: "deep-quality-score-summary-v1",
    item_count: sortedItems.length,
    max_score: sortedItems.length * 100,
    total_score: totalScore,
    average_score: round(sortedItems.length ? totalScore / sortedItems.length : 0),
    average_total_score: round(sortedItems.length ? totalScore / sortedItems.length : 0),
    threshold: SCORE_THRESHOLD,
    passed_count: passedCount,
    failed_count: sortedItems.length - passedCount,
    below_threshold_count: sortedItems.length - passedCount,
    pass_rate: round(sortedItems.length ? passedCount / sortedItems.length : 0),
    critical_blocked_count: sortedItems.filter(item => item.critical_blocked).length,
    key_error_count: sortedItems.reduce((total, item) => total + item.key_errors.length, 0),
    dimension_averages: dimensionAverages,
    dimensions: dimensionAverages,
    low_score_revisions: revisions,
    items: sortedItems,
  };
}

export const summarizeDeepQuality = scoreDeepQualityBatch;
export const aggregateDeepQuality = scoreDeepQualityBatch;

export default {
  QUALITY_DIMENSIONS,
  scoreDeepQuality,
  scoreDeepQualityItem,
  scoreDeepQualityBatch,
  summarizeDeepQuality,
  aggregateDeepQuality,
};
