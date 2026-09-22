import crypto from "node:crypto";
import { stableSerialize } from "./report-context.mjs";

export const DEPENDENCY_SNAPSHOT_VERSION = "dependency-snapshot.v1";
const APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION = "approved-training-reference-v1";

const text = value => String(value ?? "").trim();
const hashText = value => crypto.createHash("sha256").update(text(value), "utf8").digest("hex");

const approvedText = (value, max = 160) => String(value ?? "").replace(/\u0000/gu, "").trim().slice(0, max);
const approvedScalarText = (value, max = 160) => (
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? approvedText(value, max)
    : ""
);

function emptyApprovedTrainingReference() {
  return {
    schema_version: APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION,
    enabled: false,
    batch_id: "",
    item_id: "",
    match_count: 0,
    references: [],
  };
}

function safeInteger(value, fallback = 0, maximum = 10000) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= maximum ? number : fallback;
}

function compactApprovedTrainingReferenceRow(row = {}) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const hint = row.hint && typeof row.hint === "object" && !Array.isArray(row.hint) ? row.hint : {};
  const rawSampleId = row.sample_id ?? row.sampleId;
  const sampleId = Number.isSafeInteger(rawSampleId) && rawSampleId > 0
    ? rawSampleId
    : approvedScalarText(rawSampleId, 160);
  const sourceSha256 = approvedScalarText(row.source_sha256 ?? row.sourceSha256, 64).toLowerCase();
  if (!sampleId || !/^[a-f0-9]{64}$/u.test(sourceSha256)) return null;

  const rawNarrativeOrder = row.narrative_order ?? row.narrativeOrder ?? hint.narrative_order ?? hint.narrativeOrder;
  const narrativeOrder = Array.isArray(rawNarrativeOrder)
    ? rawNarrativeOrder
      .map(value => approvedScalarText(value, 64))
      .filter(value => value && !/[0-9０-９]/u.test(value))
      .slice(0, 16)
    : [];
  return {
    sample_id: sampleId,
    source_sha256: sourceSha256,
    paragraph_count: safeInteger(row.paragraph_count ?? row.paragraphCount ?? hint.paragraph_count ?? hint.paragraphCount),
    table_count: safeInteger(row.table_count ?? row.tableCount ?? hint.table_count ?? hint.tableCount),
    narrative_order: narrativeOrder,
  };
}

/**
 * Keep this digest deliberately separate from sample content. It is optional so
 * callers that do not use approved references retain the v1 snapshot/hash shape.
 */
function compactApprovedTrainingReference(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.enabled !== true) {
    return emptyApprovedTrainingReference();
  }

  const batchId = approvedScalarText(raw.batch_id ?? raw.batchId, 120);
  const itemId = approvedScalarText(raw.item_id ?? raw.itemId, 100);
  const references = (Array.isArray(raw.references) ? raw.references : [])
    .map(compactApprovedTrainingReferenceRow)
    .filter(Boolean)
    .slice(0, 16);
  if (!batchId || !itemId || !references.length) return emptyApprovedTrainingReference();

  return {
    schema_version: APPROVED_TRAINING_REFERENCE_SCHEMA_VERSION,
    enabled: true,
    batch_id: batchId,
    item_id: itemId,
    match_count: Math.max(references.length, safeInteger(raw.match_count ?? raw.matchCount, references.length)),
    references,
  };
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    const rows = value.map(canonicalize);
    return rows.sort((left, right) => stableSerialize(left).localeCompare(stableSerialize(right)));
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
}

function compactSource(row = {}) {
  return {
    id: text(row.id ?? row.source_id, 160),
    role: text(row.source_role ?? row.sourceRole, 64),
    scope: text(row.source_scope ?? row.sourceScope, 64),
    sha256: text(row.source_sha256 ?? row.sourceSha256 ?? row.sha256, 64),
    extracted_text_hash: text(row.extracted_text_hash, 64) || (row.extracted_text ? hashText(row.extracted_text) : ""),
    analysis_hash: text(row.analysis_hash, 64) || (row.analysis ? hashText(row.analysis) : ""),
    source_version: text(row.source_version ?? row.version_label, 160),
    source_status: text(row.source_status, 64),
    asset_role: text(row.asset_role, 64),
    evidence_tier: text(row.evidence_tier, 16),
    recommended_use: text(row.recommended_use, 80),
    legal_force: text(row.legal_force, 80),
    license_status: text(row.license_status, 64),
    retrieval_policy: text(row.retrieval_policy, 80),
    training_policy: text(row.training_policy, 80),
    version_status: text(row.version_status, 64),
    canonical_record_id: text(row.canonical_record_id, 160),
    duplicate_role: text(row.duplicate_role, 40),
    industry_codes: Array.isArray(row.industry_codes) ? row.industry_codes : [],
    industry_names: Array.isArray(row.industry_names) ? row.industry_names : [],
    is_current: row.is_current !== false,
  };
}

function compactRecord(row = {}) {
  const textFields = [
    row.content,
    row.text,
    row.excerpt,
    row.note,
    row.title,
    row.clause_text,
    row.expression_pattern,
  ].filter(value => value !== undefined && value !== null).map(value => typeof value === "string" ? value : JSON.stringify(value));
  return {
    id: row.id ?? row.record_id ?? null,
    item_id: text(row.item_id, 100),
    metric_code: text(row.metric_code ?? row.metricCode, 120),
    metric_name: text(row.metric_name ?? row.metricName, 240),
    value: row.value ?? null,
    value_numeric: row.value_numeric ?? row.valueNumeric ?? null,
    value_text: row.value_text ?? row.valueText ?? null,
    unit: text(row.unit, 80),
    period: text(row.period ?? row.period_start ?? row.reporting_period, 120),
    period_start: text(row.period_start ?? row.periodStart, 40),
    period_end: text(row.period_end ?? row.periodEnd, 40),
    boundary: text(row.boundary ?? row.scope, 240),
    source_scope: text(row.source_scope ?? row.sourceScope, 80),
    evidence_status: text(row.evidence_status, 64),
    confidence: row.confidence ?? null,
    approval_status: text(row.approval_status, 64),
    reference_only: row.reference_only === true,
    company_name: text(row.company_name, 240),
    report_id: text(row.report_id, 160),
    source_record_id: text(row.source_record_id, 160),
    report_source_id: text(row.report_source_id, 160),
    company_fact_id: row.company_fact_id ?? null,
    source_version: text(row.source_version ?? row.version_label, 160),
    content_hash: text(row.content_hash, 64),
    content_text_hash: textFields.length ? hashText(textFields.join("\n")) : "",
    title: text(row.title, 300),
    clause_text: text(row.clause_text, 6000),
    applicability: row.applicability ?? null,
    required_fields: row.required_fields ?? null,
    metric_schema: row.metric_schema ?? null,
    report_structure: row.report_structure ?? null,
    missing_policy: row.missing_policy ?? null,
    evidence_requirement: row.evidence_requirement ?? null,
    preferred_kpis: row.preferred_kpis ?? null,
    prohibited_copy_rules: row.prohibited_copy_rules ?? null,
    source_record_ids: row.source_record_ids ?? null,
  };
}

export function buildDependencySnapshot(input = {}) {
  const safeInput = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const scope = safeInput.scope || {};
  const contract = safeInput.contract || {};
  const snapshot = {
    schema_version: DEPENDENCY_SNAPSHOT_VERSION,
    scope: {
      user_id: scope.user_id ?? scope.userId ?? null,
      report_id: text(scope.report_id ?? scope.reportId, 160),
      company_id: text(scope.company_id ?? scope.companyId, 160),
      report_family_id: text(scope.report_family_id ?? scope.reportFamilyId, 160),
      item_id: text(scope.item_id ?? scope.itemId, 100),
      reporting_period: text(scope.reporting_period ?? scope.reportingPeriod, 120),
      organizational_boundary: text(scope.organizational_boundary ?? scope.organizationalBoundary, 500),
    },
    contract: {
      template_id: text(contract.template_id ?? contract.templateId, 120),
      template_version: text(contract.template_version ?? contract.templateVersion, 80),
      item_requirement_hash: text(contract.item_requirement_hash, 64),
      metric_dictionary_hash: text(contract.metric_dictionary_hash, 64),
      crosswalk_hash: text(contract.crosswalk_hash, 64),
    },
    sources: (Array.isArray(safeInput.sources) ? safeInput.sources : []).map(compactSource),
    facts: (Array.isArray(safeInput.facts) ? safeInput.facts : []).map(compactRecord),
    evidence: (Array.isArray(safeInput.evidence) ? safeInput.evidence : []).map(compactRecord),
    standards: (Array.isArray(safeInput.standards) ? safeInput.standards : []).map(compactRecord),
    industry_references: (Array.isArray(safeInput.industry_references) ? safeInput.industry_references : (Array.isArray(safeInput.patterns) ? safeInput.patterns : [])).map(compactRecord),
    applicability: (Array.isArray(safeInput.applicability) ? safeInput.applicability : []).map(compactRecord),
    inputs_hash: hashText(stableSerialize(safeInput.inputs || [])),
    table_hash: hashText(stableSerialize(safeInput.table || [])),
  };

  // Optional field: omitting it preserves the previous v1 snapshot/hash exactly.
  const hasApprovedReference = Object.prototype.hasOwnProperty.call(safeInput, "approved_training_reference")
    || Object.prototype.hasOwnProperty.call(safeInput, "approvedTrainingReference");
  if (hasApprovedReference) {
    snapshot.approved_training_reference = compactApprovedTrainingReference(
      safeInput.approved_training_reference ?? safeInput.approvedTrainingReference,
    );
  }
  return canonicalize(snapshot);
}

export function dependencySnapshotHash(input = {}) {
  return crypto.createHash("sha256").update(stableSerialize(buildDependencySnapshot(input)), "utf8").digest("hex");
}
