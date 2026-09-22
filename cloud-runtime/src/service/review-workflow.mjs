/**
 * Cycle 85.1 review workflow contract.
 *
 * This module is deliberately pure: it does not read or write a database,
 * use wall-clock time, promote reference material to company facts, or call
 * a route/provider. Callers supply the transition time and, when required,
 * an explicit reference time for future-date validation.
 */

export const REVIEW_WORKFLOW_SCHEMA_VERSION = "review-workflow-v1";

export const REVIEW_STATUSES = Object.freeze([
  "draft",
  "pending_review",
  "verified",
  "approved",
  "not_applicable",
]);

export const REVIEW_BLOCKER_CATEGORIES = Object.freeze([
  "regulatory",
  "data",
  "evidence",
  "quality",
]);

export const REVIEW_TRANSITIONS = Object.freeze({
  draft: Object.freeze(["pending_review", "not_applicable"]),
  pending_review: Object.freeze(["draft", "verified", "not_applicable"]),
  verified: Object.freeze(["pending_review", "approved", "not_applicable"]),
  approved: Object.freeze(["pending_review"]),
  // “不适用”是一次人工判断，不应成为无法纠正的终态。重新审批时先回到待审。
  not_applicable: Object.freeze(["pending_review"]),
});

const STATUS_SET = new Set(REVIEW_STATUSES);
const CATEGORY_SET = new Set(REVIEW_BLOCKER_CATEGORIES);
const CATEGORY_ORDER = new Map(REVIEW_BLOCKER_CATEGORIES.map((category, index) => [category, index]));
const PENDING_SIGNAL = /pending|unreview|missing|unknown|未|待|缺|不完整|不适用待确认/iu;
const FAILED_SIGNAL = /failed|blocked|rejected|error|失败|阻断|拒绝|错误/iu;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u;

const isObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const hasOwn = (value, key) => isObject(value) && Object.prototype.hasOwnProperty.call(value, key);
const asArray = value => Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
const text = (value, max = 2000) => String(value ?? "").trim().slice(0, max);
const first = (value, keys) => {
  for (const key of keys) if (isObject(value) && value[key] !== undefined && value[key] !== null) return value[key];
  return undefined;
};
const hasAny = (value, keys) => keys.some(key => hasOwn(value, key));
const boolTrue = value => value === true || value === 1 || String(value).trim().toLowerCase() === "true";
const numberOf = value => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export class ReviewWorkflowError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ReviewWorkflowError";
    this.code = code;
    this.details = details;
  }
}

function requireStatus(value, field = "status") {
  const status = text(value, 80);
  if (!STATUS_SET.has(status)) {
    throw new ReviewWorkflowError("INVALID_STATUS", `${field} 必须是 ${REVIEW_STATUSES.join("、")} 之一。`, { field, value });
  }
  return status;
}

function parseTimestamp(value, field, referenceTime = null) {
  if (typeof value !== "string" || !ISO_DATE_TIME.test(value)) {
    throw new ReviewWorkflowError("INVALID_TIMESTAMP", `${field} 必须是带时区的 ISO 8601 日期时间。`, { field, value });
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) {
    throw new ReviewWorkflowError("INVALID_TIMESTAMP", `${field} 不是有效的日期时间。`, { field, value });
  }
  const normalized = new Date(milliseconds).toISOString();
  if (referenceTime !== null && milliseconds > referenceTime) {
    throw new ReviewWorkflowError("FUTURE_TIMESTAMP", `${field} 不能晚于参考时间。`, { field, value, reference_time: new Date(referenceTime).toISOString() });
  }
  return { milliseconds, normalized };
}

function parseReferenceTime(referenceTime) {
  if (referenceTime === null || referenceTime === undefined) return null;
  return parseTimestamp(referenceTime, "referenceTime").milliseconds;
}

function auditText(value, field, max) {
  const normalized = text(value, max);
  if (!normalized) {
    const code = field === "operator" ? "INVALID_OPERATOR" : "INVALID_REASON";
    throw new ReviewWorkflowError(code, `${field === "operator" ? "operator" : "reason"} 不能为空。`, { field });
  }
  if (String(value).trim().length > max) {
    const code = field === "operator" ? "INVALID_OPERATOR" : "INVALID_REASON";
    throw new ReviewWorkflowError(code, `${field} 超过 ${max} 个字符。`, { field, max });
  }
  return normalized;
}

function normalizeAuditRecord(record, previousMilliseconds = null) {
  if (!isObject(record)) throw new ReviewWorkflowError("INVALID_HISTORY", "history 必须由审核审计对象组成。", { record });
  const fromStatus = requireStatus(record.from_status, "history.from_status");
  const toStatus = requireStatus(record.to_status, "history.to_status");
  if (!REVIEW_TRANSITIONS[fromStatus].includes(toStatus)) {
    throw new ReviewWorkflowError("INVALID_HISTORY", "history 包含非法状态跳转。", { from_status: fromStatus, to_status: toStatus });
  }
  const operator = auditText(record.operator, "operator", 120);
  const reason = auditText(record.reason, "reason", 2000);
  const timestamp = parseTimestamp(record.changed_at, "history.changed_at");
  if (previousMilliseconds !== null && timestamp.milliseconds < previousMilliseconds) {
    throw new ReviewWorkflowError("NON_MONOTONIC_TIMESTAMP", "审核审计时间必须按非递减顺序记录。", { previous: new Date(previousMilliseconds).toISOString(), current: timestamp.normalized });
  }
  return {
    record: { from_status: fromStatus, to_status: toStatus, operator, reason, changed_at: timestamp.normalized },
    milliseconds: timestamp.milliseconds,
  };
}

/** Create a new immutable-by-convention review state without side effects. */
export function createReviewState({ itemId = "", status = "draft", history = [] } = {}) {
  const normalizedStatus = requireStatus(status);
  if (!Array.isArray(history)) throw new ReviewWorkflowError("INVALID_HISTORY", "history 必须是数组。", { history });
  const normalizedHistory = [];
  let previousMilliseconds = null;
  for (const entry of history) {
    const normalized = normalizeAuditRecord(entry, previousMilliseconds);
    normalizedHistory.push(normalized.record);
    previousMilliseconds = normalized.milliseconds;
  }
  if (normalizedHistory.length && normalizedHistory.at(-1).to_status !== normalizedStatus) {
    throw new ReviewWorkflowError("INVALID_HISTORY", "state.status 必须与最后一条审核记录的 to_status 一致。", { status: normalizedStatus, last_status: normalizedHistory.at(-1).to_status });
  }
  return {
    schema_version: REVIEW_WORKFLOW_SCHEMA_VERSION,
    item_id: text(itemId, 120),
    status: normalizedStatus,
    updated_at: normalizedHistory.at(-1)?.changed_at || null,
    updated_by: normalizedHistory.at(-1)?.operator || null,
    change_reason: normalizedHistory.at(-1)?.reason || "",
    history: normalizedHistory,
  };
}

/**
 * Apply one explicitly authorised status transition. `referenceTime` is an
 * input rather than Date.now(), so the result remains deterministic in tests
 * and in replay/audit jobs.
 */
export function transitionReviewState(currentState, command, { referenceTime = null } = {}) {
  if (!isObject(currentState)) throw new ReviewWorkflowError("INVALID_STATE", "currentState 必须是对象。", { currentState });
  const fromStatus = requireStatus(currentState.status, "currentState.status");
  const toStatus = requireStatus(command?.to, "command.to");
  if (fromStatus === toStatus || !REVIEW_TRANSITIONS[fromStatus].includes(toStatus)) {
    throw new ReviewWorkflowError("ILLEGAL_TRANSITION", `不允许从 ${fromStatus} 跳转到 ${toStatus}。`, { from_status: fromStatus, to_status: toStatus, allowed: REVIEW_TRANSITIONS[fromStatus] });
  }
  const operator = auditText(command?.operator, "operator", 120);
  const reason = auditText(command?.reason, "reason", 2000);
  const referenceMilliseconds = parseReferenceTime(referenceTime);
  const changedAt = parseTimestamp(command?.changedAt, "changedAt", referenceMilliseconds);
  const previousUpdatedAt = currentState.updated_at;
  if (previousUpdatedAt !== null && previousUpdatedAt !== undefined && previousUpdatedAt !== "") {
    const previous = parseTimestamp(previousUpdatedAt, "currentState.updated_at");
    if (changedAt.milliseconds < previous.milliseconds) {
      throw new ReviewWorkflowError("NON_MONOTONIC_TIMESTAMP", "changedAt 不能早于当前状态的 updated_at。", { previous: previous.normalized, current: changedAt.normalized });
    }
  }
  const history = Array.isArray(currentState.history) ? currentState.history.map(entry => ({ ...entry })) : [];
  const audit = { from_status: fromStatus, to_status: toStatus, operator, reason, changed_at: changedAt.normalized };
  return {
    schema_version: REVIEW_WORKFLOW_SCHEMA_VERSION,
    item_id: text(currentState.item_id ?? currentState.itemId, 120),
    status: toStatus,
    updated_at: changedAt.normalized,
    updated_by: operator,
    change_reason: reason,
    history: [...history, audit],
  };
}

function itemStatus(item) {
  const raw = first(item, ["review_status", "reviewStatus", "status"]);
  if (raw === undefined || raw === null || text(raw, 80) === "") return { status: "draft", valid: true };
  const status = text(raw, 80);
  return { status, valid: STATUS_SET.has(status) };
}

function categoryFrom(value) {
  const category = text(value, 40).toLowerCase();
  return CATEGORY_SET.has(category) ? category : null;
}

function collectValues(item, nested, keys) {
  const direct = first(item, keys);
  const nestedValue = first(nested, keys);
  return { present: direct !== undefined || nestedValue !== undefined, value: direct !== undefined ? direct : nestedValue };
}

function addBlocker(blockers, category, code, label, source, severity = "blocking") {
  if (!CATEGORY_SET.has(category)) return;
  const key = `${category}:${code}`;
  if (blockers.some(blocker => `${blocker.category}:${blocker.code}` === key)) return;
  blockers.push({ category, code, label, severity, source });
}

function addExplicitBlockers(item, blockers) {
  for (const raw of asArray(item.blockers)) {
    if (isObject(raw)) {
      const category = categoryFrom(raw.category);
      if (category) addBlocker(blockers, category, text(raw.code, 100) || `${category}_explicit`, text(raw.label, 240) || "存在待处理审核阻断项", text(raw.source, 160) || "blockers");
    }
  }
  for (const raw of asArray(item.blocker_categories ?? item.blockerCategories)) {
    const category = categoryFrom(raw);
    if (category) addBlocker(blockers, category, `${category}_explicit`, `已标记${category}类审核阻断`, "blocker_categories", "warning");
  }
}

function classifyRegulatory(item, coverage, blockers) {
  if (boolTrue(first(item, ["regulatory_blocked", "regulatoryBlocked", "regulatory_gap", "regulatoryGap", "standard_gap", "standardGap"])) || boolTrue(first(coverage, ["regulatory_blocked", "regulatory_gap"]))) {
    addBlocker(blockers, "regulatory", "regulatory_gap", "存在监管或适用条款缺口", "regulatory_gap");
  }
  const standards = collectValues(item, coverage, ["standards", "standard_ids", "standardIds"]);
  if (standards.present && asArray(standards.value).length === 0) {
    addBlocker(blockers, "regulatory", "missing_standard_mapping", "未建立逐项标准映射", "standards");
  }
  for (const standard of asArray(standards.value)) {
    if (!isObject(standard)) continue;
    const status = text(first(standard, ["status", "review_status", "reviewStatus", "applicability_status", "applicabilityStatus", "mapping_status"]), 120);
    if (PENDING_SIGNAL.test(status) || text(standard.priority, 60).toLowerCase() === "unknown") {
      addBlocker(blockers, "regulatory", "pending_standard_mapping", "标准条款或适用性仍待复核", "standards.status");
      break;
    }
  }
  const coverageScore = numberOf(first(item, ["standard_coverage", "standardCoverage", "standard_coverage_score"]));
  if (coverageScore !== null && coverageScore < 80) addBlocker(blockers, "regulatory", "incomplete_standard_coverage", "标准覆盖度低于 80 分", "standard_coverage");
  const coverageStatus = text(first(coverage, ["standard_status", "standardStatus", "mapping_status"]), 120);
  if (PENDING_SIGNAL.test(coverageStatus)) addBlocker(blockers, "regulatory", "pending_standard_mapping", "标准映射状态待复核", "coverage.standard_status");
}

function classifyData(item, coverage, blockers) {
  if (boolTrue(first(item, ["data_blocked", "dataBlocked", "data_gap", "dataGap", "data_missing", "dataMissing"]))) {
    addBlocker(blockers, "data", "data_gap", "存在企业数据缺口", "data_gap");
  }
  const factStatus = text(first(item, ["fact_status", "factStatus", "data_status", "dataStatus"]), 120);
  if (/missing|pending|unverified|unknown|待|缺|未核实/iu.test(factStatus)) {
    addBlocker(blockers, "data", factStatus.toLowerCase().includes("missing") || /缺|missing/iu.test(factStatus) ? "missing_fact" : "pending_fact_review", factStatus.toLowerCase().includes("missing") || /缺|missing/iu.test(factStatus) ? "缺少企业事实" : "企业事实待复核", "fact_status");
  }
  if (hasOwn(item, "fact_count") && numberOf(item.fact_count) === 0) addBlocker(blockers, "data", "missing_fact", "缺少企业事实", "fact_count");
  const metrics = first(item, ["metrics", "metric_dictionary", "metricDictionary"]);
  for (const metric of asArray(metrics)) {
    const status = text(first(metric, ["review_status", "reviewStatus", "status"]), 120);
    if (PENDING_SIGNAL.test(status)) {
      addBlocker(blockers, "data", "pending_metric_review", "指标口径或数据状态待企业确认", "metrics.review_status");
      break;
    }
  }
  const missingFields = first(item, ["missing_fields", "missingFields"]);
  if (asArray(missingFields).length) addBlocker(blockers, "data", "missing_required_fields", "存在未补齐的数据字段", "missing_fields");
  const completeness = first(item, ["completeness", "data_completeness", "dataCompleteness"]);
  if (completeness === false || (isObject(completeness) && (completeness.data === false || completeness.score !== undefined && numberOf(completeness.score) < 80))) {
    addBlocker(blockers, "data", "incomplete_data", "数据完整性未达到审核要求", "completeness");
  }
  const dataRisk = numberOf(first(item, ["data_risk", "dataRisk", "data_risk_score", "dataRiskScore"]));
  if (dataRisk !== null && dataRisk >= 80) addBlocker(blockers, "data", "high_data_risk", "数据风险达到高风险阈值", "data_risk", "warning");
  const coverageFacts = first(coverage, ["facts", "company_facts"]);
  if (hasOwn(coverage, "facts") && asArray(coverageFacts).length === 0) addBlocker(blockers, "data", "missing_fact", "覆盖矩阵未关联企业事实", "coverage.facts");
}

function classifyEvidence(item, coverage, blockers) {
  if (boolTrue(first(item, ["evidence_blocked", "evidenceBlocked", "evidence_gap", "evidenceGap"]))) addBlocker(blockers, "evidence", "evidence_gap", "存在证据链缺口", "evidence_gap");
  const status = text(first(item, ["evidence_status", "evidenceStatus"]), 120);
  if (/missing|unlinked|pending|unverified|待|缺|未关联/iu.test(status)) addBlocker(blockers, "evidence", /missing|缺/iu.test(status) ? "missing_evidence" : "unlinked_evidence", /missing|缺/iu.test(status) ? "缺少披露项证据" : "证据尚未完成回链", "evidence_status");
  if (hasOwn(item, "evidence_count") && numberOf(item.evidence_count) === 0) addBlocker(blockers, "evidence", "missing_evidence", "缺少披露项证据", "evidence_count");
  const citation = first(item, ["citation_bundle", "citationBundle"]);
  if (isObject(citation) && hasAny(citation, ["evidence_links", "evidenceLinks", "evidence_ids", "evidenceIds"]) && asArray(first(citation, ["evidence_links", "evidenceLinks", "evidence_ids", "evidenceIds"])).length === 0) {
    addBlocker(blockers, "evidence", "missing_evidence", "引用包未关联证据", "citation_bundle");
  }
  if (hasOwn(coverage, "evidence") && asArray(coverage.evidence).length === 0) addBlocker(blockers, "evidence", "missing_evidence", "覆盖矩阵未关联证据", "coverage.evidence");
}

function classifyQuality(item, blockers) {
  const quality = first(item, ["quality", "deep_quality", "deepQuality"]);
  if (isObject(quality)) {
    if (boolTrue(quality.critical_blocked) || boolTrue(quality.criticalBlocked)) addBlocker(blockers, "quality", "critical_quality_error", "存在关键质量错误，禁止放行", "quality.critical_blocked");
    const status = text(first(quality, ["status", "validation_status", "validationStatus"]), 120);
    if (FAILED_SIGNAL.test(status)) addBlocker(blockers, "quality", "quality_validation_failed", "质量校验未通过", "quality.status");
    const meetsThreshold = first(quality, ["meets_threshold", "meetsThreshold", "passed_80", "passed80"]);
    if (meetsThreshold === false) addBlocker(blockers, "quality", "below_quality_threshold", "综合质量分低于 80 分", "quality.meets_threshold");
    const score = numberOf(first(quality, ["total_score", "totalScore", "score"]));
    const threshold = numberOf(first(quality, ["threshold"]));
    if (score !== null && threshold !== null && score < threshold) addBlocker(blockers, "quality", "below_quality_threshold", `综合质量分 ${score} 低于阈值 ${threshold}`, "quality.total_score");
    if (asArray(first(quality, ["key_errors", "keyErrors"])).length) addBlocker(blockers, "quality", "quality_errors", "存在待处理质量错误", "quality.key_errors");
  }
  const validationStatus = text(first(item, ["validation_status", "validationStatus", "semantic_quality_status"]), 120);
  if (FAILED_SIGNAL.test(validationStatus)) addBlocker(blockers, "quality", "quality_validation_failed", "语义或结构化校验未通过", "validation_status");
}

function sortBlockers(blockers) {
  return blockers.sort((left, right) => CATEGORY_ORDER.get(left.category) - CATEGORY_ORDER.get(right.category) || (left.severity === "blocking" ? -1 : 1) - (right.severity === "blocking" ? -1 : 1) || left.code.localeCompare(right.code));
}

/** Return blocker metadata only; no input field is mutated or promoted. */
export function getReviewBlockers(item = {}) {
  if (!isObject(item)) return [{ category: "quality", code: "invalid_review_item", label: "审核项数据结构无效", severity: "blocking", source: "item" }];
  const statusInfo = itemStatus(item);
  if (statusInfo.status === "not_applicable") return [];
  const blockers = [];
  addExplicitBlockers(item, blockers);
  if (!statusInfo.valid) addBlocker(blockers, "quality", "invalid_review_status", "审核状态不在统一状态机内", "review_status");
  const coverage = isObject(item.coverage) ? item.coverage : {};
  classifyRegulatory(item, coverage, blockers);
  classifyData(item, coverage, blockers);
  classifyEvidence(item, coverage, blockers);
  classifyQuality(item, blockers);
  return sortBlockers(blockers);
}

function normalizeFilterList(value, normalizer, field) {
  if (value === undefined || value === null || value === "") return [];
  const values = asArray(value).map(normalizer);
  if (values.some(value => !value)) throw new ReviewWorkflowError("INVALID_FILTER", `${field} 包含非法值。`, { field });
  return [...new Set(values)];
}

function decorateItem(item) {
  const statusInfo = itemStatus(item);
  const blockers = getReviewBlockers(item);
  return {
    ...item,
    review_status: statusInfo.status,
    blocker_categories: [...new Set(blockers.map(blocker => blocker.category))],
    blockers,
  };
}

/** Filter a batch for the review workbench; matching is OR within each filter. */
export function filterReviewItems(items = [], { statuses = [], blockerCategories = [], includeNoBlockers = true } = {}) {
  const statusFilter = normalizeFilterList(statuses, value => {
    const status = text(value, 80);
    return STATUS_SET.has(status) ? status : null;
  }, "statuses");
  const categoryFilter = normalizeFilterList(blockerCategories, categoryFrom, "blockerCategories");
  return asArray(items)
    .filter(isObject)
    .map(decorateItem)
    .filter(item => (!statusFilter.length || statusFilter.includes(item.review_status))
      && (!categoryFilter.length || categoryFilter.some(category => item.blocker_categories.includes(category)))
      && (includeNoBlockers || item.blockers.length > 0));
}

/** Produce deterministic counts for a batch without persistence. */
export function summarizeReviewQueue(items = []) {
  const decorated = filterReviewItems(items);
  const byStatus = Object.fromEntries(REVIEW_STATUSES.map(status => [status, 0]));
  const byCategory = Object.fromEntries(REVIEW_BLOCKER_CATEGORIES.map(category => [category, 0]));
  let invalidStatusCount = 0;
  for (const item of decorated) {
    if (Object.hasOwn(byStatus, item.review_status)) byStatus[item.review_status] += 1;
    else invalidStatusCount += 1;
    for (const category of item.blocker_categories) byCategory[category] += 1;
  }
  return {
    schema_version: REVIEW_WORKFLOW_SCHEMA_VERSION,
    total: decorated.length,
    by_status: byStatus,
    invalid_status_count: invalidStatusCount,
    by_blocker_category: byCategory,
    blocked_count: decorated.filter(item => item.blockers.length > 0).length,
    clear_count: decorated.filter(item => item.blockers.length === 0).length,
  };
}
