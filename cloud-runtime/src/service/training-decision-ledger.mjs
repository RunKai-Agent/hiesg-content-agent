/**
 * 人工审批结果到训练候选台账的纯函数转换。
 *
 * 本模块只负责校验、隔离和分类，不读写数据库、不生成时间、不修改事实文本。
 */

export const TRAINING_DECISION_LEDGER_VERSION = "1.0.0";

export const TRAINING_DECISIONS = Object.freeze([
  "approved",
  "rejected",
  "not_applicable",
]);

export const TRAINING_CANDIDATE_TYPES = Object.freeze({
  approved_unchanged: "accepted_sample",
  approved_edited: "preference_positive",
  rejected: "preference_negative",
  not_applicable: "applicability_negative",
});

const LEDGER_FIELDS = Object.freeze([
  "report_id",
  "report_family_id",
  "company_key",
  "style_code",
  "item_id",
  "item_title",
  "draft_text",
  "accepted_text",
  "decision",
  "reason",
  "operator",
  "decided_at",
  "source_notes",
]);

const DECISION_COUNTS = Object.freeze({
  approved: 0,
  rejected: 0,
  not_applicable: 0,
});

const CANDIDATE_COUNTS = Object.freeze({
  accepted_sample: 0,
  preference_positive: 0,
  preference_negative: 0,
  applicability_negative: 0,
});

export class TrainingDecisionLedgerError extends Error {
  constructor(code, message, field = undefined) {
    super(message);
    this.name = "TrainingDecisionLedgerError";
    this.code = code;
    if (field !== undefined) this.field = field;
  }
}

function fail(code, message, field) {
  throw new TrainingDecisionLedgerError(code, message, field);
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function requireNonBlankString(input, field, code = `${field.toUpperCase()}_REQUIRED`) {
  if (typeof input !== "string" || input.trim() === "") {
    fail(code, `${field} must be a non-empty string`, field);
  }
  return input;
}

function requireString(input, field, code = `${field.toUpperCase()}_REQUIRED`) {
  if (typeof input !== "string") {
    fail(code, `${field} must be a string`, field);
  }
  return input;
}

function cloneJsonValue(value, field) {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => cloneJsonValue(entry, field));
  }
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cloneJsonValue(entry, field)]));
  }
  fail("INVALID_SOURCE_NOTES", `${field} must contain JSON-compatible values`, field);
}

function validateSourceNotes(input) {
  if (!hasOwn(input, "source_notes") || input.source_notes === undefined || input.source_notes === null) {
    fail("SOURCE_NOTES_REQUIRED", "source_notes is required", "source_notes");
  }
  return cloneJsonValue(input.source_notes, "source_notes");
}

function validateDecision(input) {
  const decision = requireNonBlankString(input.decision, "decision", "DECISION_REQUIRED");
  if (!TRAINING_DECISIONS.includes(decision)) {
    fail("INVALID_DECISION", `decision must be one of: ${TRAINING_DECISIONS.join(", ")}`, "decision");
  }
  return decision;
}

function validateAcceptedText(input, decision) {
  if (!hasOwn(input, "accepted_text") || input.accepted_text === null || input.accepted_text === undefined) {
    if (decision === "approved") {
      fail("ACCEPTED_TEXT_REQUIRED", "accepted_text is required for approved decisions", "accepted_text");
    }
    return "";
  }
  return requireString(input.accepted_text, "accepted_text", "INVALID_ACCEPTED_TEXT");
}

function validateReason(input, decision) {
  const reason = input.reason === undefined || input.reason === null
    ? ""
    : requireString(input.reason, "reason", "INVALID_REASON");
  if ((decision === "rejected" || decision === "not_applicable") && reason.trim() === "") {
    fail("REASON_REQUIRED", `${decision} decisions require reason`, "reason");
  }
  return reason;
}

function validateDecidedAt(input) {
  const decidedAt = requireNonBlankString(input.decided_at, "decided_at", "DECIDED_AT_REQUIRED");
  if (Number.isNaN(Date.parse(decidedAt))) {
    fail("INVALID_DECIDED_AT", "decided_at must be a valid date string", "decided_at");
  }
  return decidedAt;
}

function validateScopeValue(value, field) {
  return requireNonBlankString(value, field, "INVALID_SCOPE");
}

function assertScope(record, scope = {}) {
  if (!isObject(scope)) {
    fail("INVALID_SCOPE", "scope must be an object");
  }
  if (scope.company_key !== undefined) {
    const companyKey = validateScopeValue(scope.company_key, "company_key");
    if (record.company_key !== companyKey) {
      fail("COMPANY_SCOPE_MISMATCH", "training record belongs to a different company", "company_key");
    }
  }
  if (scope.report_family_id !== undefined) {
    const reportFamilyId = validateScopeValue(scope.report_family_id, "report_family_id");
    if (record.report_family_id !== reportFamilyId) {
      fail("REPORT_FAMILY_SCOPE_MISMATCH", "training record belongs to a different report family", "report_family_id");
    }
  }
}

function resolveLedgerScope(records, scope) {
  if (!isObject(scope)) {
    fail("INVALID_SCOPE", "scope must be an object");
  }
  if (records.length === 0) {
    const companyKey = scope.company_key === undefined ? null : validateScopeValue(scope.company_key, "company_key");
    const reportFamilyId = scope.report_family_id === undefined
      ? null
      : validateScopeValue(scope.report_family_id, "report_family_id");
    return { company_key: companyKey, report_family_id: reportFamilyId };
  }
  const first = records[0];
  const resolved = {
    company_key: scope.company_key === undefined ? first.company_key : validateScopeValue(scope.company_key, "company_key"),
    report_family_id: scope.report_family_id === undefined
      ? first.report_family_id
      : validateScopeValue(scope.report_family_id, "report_family_id"),
  };
  assertScope(first, resolved);
  return resolved;
}

/**
 * 校验并复制一条人工审批结果。
 * 第二个参数可提供 company_key/report_family_id，作为显式隔离边界。
 */
export function normalizeTrainingDecision(input, scope = {}) {
  if (!isObject(input)) {
    fail("INPUT_REQUIRED", "training decision must be an object");
  }

  const decision = validateDecision(input);
  const record = {
    report_id: requireNonBlankString(input.report_id, "report_id"),
    report_family_id: requireNonBlankString(input.report_family_id, "report_family_id"),
    company_key: requireNonBlankString(input.company_key, "company_key"),
    style_code: requireNonBlankString(input.style_code, "style_code"),
    item_id: requireNonBlankString(input.item_id, "item_id"),
    item_title: requireNonBlankString(input.item_title, "item_title"),
    draft_text: requireString(input.draft_text, "draft_text", "DRAFT_TEXT_REQUIRED"),
    accepted_text: validateAcceptedText(input, decision),
    decision,
    reason: validateReason(input, decision),
    operator: requireNonBlankString(input.operator, "operator"),
    decided_at: validateDecidedAt(input),
    source_notes: validateSourceNotes(input),
  };

  assertScope(record, scope);
  return record;
}

function buildCandidateFromRecord(record) {
  const candidateType = record.decision === "approved"
    ? (record.accepted_text === record.draft_text
      ? TRAINING_CANDIDATE_TYPES.approved_unchanged
      : TRAINING_CANDIDATE_TYPES.approved_edited)
    : TRAINING_CANDIDATE_TYPES[record.decision];

  return {
    ...record,
    candidate_type: candidateType,
    is_positive_sft: record.decision === "approved",
  };
}

/**
 * 将一条审批结果映射为可进入后续训练审核流程的候选记录。
 */
export function buildTrainingCandidate(input, scope = {}) {
  const record = normalizeTrainingDecision(input, scope);
  return buildCandidateFromRecord(record);
}

/**
 * 校验并汇总同一公司、同一报告族的人工审批台账。
 */
export function summarizeTrainingLedger(inputs, scope = {}) {
  if (!Array.isArray(inputs)) {
    fail("LEDGER_REQUIRED", "training ledger must be an array");
  }

  const records = inputs.map((input) => normalizeTrainingDecision(input));
  const ledgerScope = resolveLedgerScope(records, scope);
  const candidates = records.map((record) => {
    assertScope(record, ledgerScope);
    return buildCandidateFromRecord(record);
  });
  const byDecision = { ...DECISION_COUNTS };
  const byCandidateType = { ...CANDIDATE_COUNTS };

  for (const candidate of candidates) {
    byDecision[candidate.decision] += 1;
    byCandidateType[candidate.candidate_type] += 1;
  }

  return {
    schema_version: TRAINING_DECISION_LEDGER_VERSION,
    scope: ledgerScope,
    total: candidates.length,
    by_decision: byDecision,
    by_candidate_type: byCandidateType,
    positive_sft_count: candidates.filter((candidate) => candidate.is_positive_sft).length,
    negative_candidate_count: candidates.filter((candidate) => !candidate.is_positive_sft).length,
    candidates,
  };
}

export { LEDGER_FIELDS };
