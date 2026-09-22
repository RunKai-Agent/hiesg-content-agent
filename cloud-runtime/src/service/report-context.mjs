import crypto from "node:crypto";

// 生成、表格、审批和训练共同使用的企业上下文契约；本模块不读取数据库。
export const REPORT_CONTEXT_SCHEMA_VERSION = "report-context.v1";
export const GENERATION_INPUT_SCHEMA_VERSION = "disclosure-generation-input.v1";
export const GENERATION_OUTPUT_SCHEMA_VERSION = "disclosure-generation-output.v1";
export const STYLE_CODES = Object.freeze(["compliance", "strategy", "practice"]);
export const SOURCE_SCOPES = Object.freeze(["enterprise", "standard", "industry", "reference"]);
export const SOURCE_ROLES = Object.freeze(["enterprise_profile", "company_fact", "evidence", "standard_requirement", "peer_reference", "reference"]);
export const COMPANY_FACT_SOURCE_ROLES = Object.freeze(["enterprise_profile", "company_fact", "evidence"]);
export const NON_COMPANY_FACT_SOURCE_ROLES = Object.freeze(["standard_requirement", "peer_reference", "reference"]);

const text = (value, max = 2000) => String(value ?? "").trim().slice(0, max);
const uniqueText = (value, max = 200) => [...new Set((Array.isArray(value) ? value : String(value ?? "").split(/[\n,，;；、]/u)).map(item => text(item, max)).filter(Boolean))];
const required = (value, label, max = 300) => {
  const normalized = text(value, max);
  if (!normalized) throw new Error(`${label}不能为空。`);
  return normalized;
};

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
}

export const stableSerialize = value => JSON.stringify(sortKeys(value));
export const sha256 = value => crypto.createHash("sha256").update(stableSerialize(value), "utf8").digest("hex");

function deriveCompanyId({ companyName = "" } = {}) {
  const normalized = text(companyName, 200);
  return normalized ? `company-${sha256({ company_name: normalized }).slice(0, 20)}` : "";
}

function flatten(input = {}) {
  const enterprise = input.enterprise || {};
  const report = input.report || {};
  const boundary = input.boundary || {};
  return {
    ...input,
    report_id: input.report_id ?? input.reportId ?? report.report_id ?? report.reportId,
    company_id: input.company_id ?? input.companyId ?? enterprise.enterprise_id ?? enterprise.enterpriseId,
    company_name: input.company_name ?? input.companyName ?? enterprise.legal_name ?? enterprise.legalName,
    industry: input.industry ?? input.industry_name ?? input.industryName ?? enterprise.industry ?? enterprise.industry_name,
    industry_code: input.industry_code ?? input.industryCode ?? enterprise.industry_code ?? enterprise.industryCode,
    business_activities: input.business_activities ?? input.businessActivities ?? enterprise.business_activities ?? enterprise.businessActivities,
    report_year: input.report_year ?? input.reportYear ?? report.report_year ?? report.reportYear,
    report_period: input.report_period ?? input.reportPeriod ?? report.report_period ?? report.reportPeriod,
    reporting_period: input.reporting_period ?? input.reportingPeriod ?? report.reporting_period ?? report.reportingPeriod
      ?? ((input.report_year ?? input.reportYear ?? report.report_year ?? report.reportYear) ? `${input.report_year ?? input.reportYear ?? report.report_year ?? report.reportYear}年度` : undefined),
    organizational_boundary: input.organizational_boundary ?? input.organizationalBoundary ?? input.boundary
      ?? boundary.organizational ?? boundary.organizational_boundary,
    source_version: input.source_version ?? input.sourceVersion ?? input.source_snapshot_id ?? input.sourceSnapshotId,
    style_code: input.style_code ?? input.styleCode ?? report.style_code ?? report.styleCode,
    report_family_id: input.report_family_id ?? input.reportFamilyId ?? report.report_family_id ?? report.reportFamilyId,
  };
}

function normalizedPeriod(value, fallbackYear = "") {
  const period = value && typeof value === "object" ? (value.label ?? value.name ?? [value.start, value.end].filter(Boolean).join("至")) : value;
  return required(period || (fallbackYear ? `${fallbackYear}年度` : ""), "reporting_period", 100);
}

export function buildReportFamilyKey({ enterpriseId, reportYear, sourceVersion, templateVersion = "" } = {}) {
  return [text(enterpriseId, 160), text(reportYear, 12), text(sourceVersion, 160), text(templateVersion, 120)].filter(Boolean).join(":");
}

export function buildReportFamilyId({ companyId, companyName, reportYear, reportingPeriod, sourceVersion = "unversioned" } = {}) {
  const identity = {
    company_id: required(companyId || companyName, "company_id", 160),
    reporting_period: normalizedPeriod(reportingPeriod, reportYear),
    source_version: required(sourceVersion, "source_version", 160),
  };
  return `family-${sha256(identity).slice(0, 40)}`;
}

export function createReportContext(input = {}) {
  const source = flatten(input);
  const companyName = text(source.company_name, 200);
  const companyId = text(source.company_id, 160) || deriveCompanyId({ companyName }) || "unassigned-company";
  const reportId = text(source.report_id, 160);
  const industry = text(source.industry, 200) || text(source.industry_code, 80) || "general";
  const period = normalizedPeriod(source.reporting_period, source.report_year);
  const boundary = text(source.organizational_boundary, 1200);
  const sourceVersion = text(source.source_version, 160) || "unversioned";
  const styleCode = text(source.style_code, 40).toLowerCase();
  if (styleCode && !STYLE_CODES.includes(styleCode)) throw new Error(`不支持的 style_code：${styleCode}`);
  const reportYear = text(source.report_year, 12) || (period.match(/(?:19|20)\d{2}/u) || [""])[0];
  return {
    schema_version: REPORT_CONTEXT_SCHEMA_VERSION,
    report_id: reportId,
    company_id: companyId,
    company_key: companyId,
    enterprise_key: companyId,
    company_name: companyName,
    legal_name: companyName,
    industry,
    industry_name: industry,
    industry_code: text(source.industry_code, 80),
    business_activities: uniqueText(source.business_activities, 300),
    ownership: text(source.ownership, 80),
    listed_status: text(source.listed_status ?? source.listedStatus, 40).toLowerCase() || "unknown",
    listing_place: text(source.listing_place ?? source.listingPlace, 80),
    reporting_period: period,
    report_year: reportYear,
    report_period: text(source.report_period, 100) || (/半年度/u.test(period) ? "半年度" : /第[一二三四]季度/u.test(period) ? period.match(/第[一二三四]季度/u)[0] : "年度"),
    organizational_boundary: boundary,
    reporting_boundary: boundary,
    applicable_framework_ids: uniqueText(source.applicable_framework_ids ?? source.applicableFrameworkIds ?? source.applicable_frameworks, 160),
    applicable_frameworks: uniqueText(source.applicable_framework_ids ?? source.applicableFrameworkIds ?? source.applicable_frameworks, 160),
    catalog_version: text(source.catalog_version ?? source.catalogVersion, 120) || "chengjian-esg-general:v0.2",
    standard_snapshot_id: text(source.standard_snapshot_id ?? source.standardSnapshotId, 160),
    fact_snapshot_id: text(source.fact_snapshot_id ?? source.factSnapshotId, 160),
    reference_snapshot_id: text(source.reference_snapshot_id ?? source.referenceSnapshotId, 160),
    source_version: sourceVersion,
    style_code: styleCode || null,
    model_version: text(source.model_version ?? source.modelVersion, 160),
    context_id: text(source.context_id ?? source.contextId, 160) || `context-${sha256({ companyId, reportId, period, sourceVersion }).slice(0, 40)}`,
    report_family_id: text(source.report_family_id, 160) || buildReportFamilyId({ companyId, reportingPeriod: period, sourceVersion }),
  };
}

export function normalizeSourceRole(requestedRole = "") {
  const role = text(requestedRole, 40).toLowerCase();
  return SOURCE_ROLES.includes(role) ? role : "reference";
}

export function resolveSourceRole(input = "") {
  if (input && typeof input === "object") {
    const requested = input.source_role ?? input.sourceRole;
    if (text(requested, 40)) return { source_role: normalizeSourceRole(requested), inferred: false, warning: "" };
    return { source_role: "reference", inferred: true, warning: "不会依据文件名推断企业身份，请明确选择来源角色。" };
  }
  return normalizeSourceRole(input);
}

export function normalizeEnterpriseFact(fact = {}) {
  const sourceScope = text(fact.source_scope ?? fact.sourceScope, 40).toLowerCase() || "enterprise";
  if (sourceScope !== "enterprise") throw new Error("只有 source_scope=enterprise 的事实才能进入企业事实快照。");
  if (fact.reference_only === true || fact.referenceOnly === true) throw new Error("reference_only 事实不得进入企业事实快照。");
  const factKey = required(fact.fact_key ?? fact.factKey ?? fact.metric_code ?? fact.metricCode ?? fact.metric_name ?? fact.metricName, "fact_key", 160);
  const valueNumeric = fact.value_numeric ?? fact.valueNumeric ?? null;
  const valueText = text(fact.value_text ?? fact.valueText ?? (fact.value === 0 ? "0" : fact.value), 1200);
  if (valueNumeric === null && !valueText) throw new Error(`${factKey}缺少事实值。`);
  return {
    fact_key: factKey,
    company_id: text(fact.company_id ?? fact.companyId ?? fact.enterprise_key ?? fact.enterpriseKey, 160),
    metric_code: text(fact.metric_code ?? fact.metricCode, 120),
    metric_name: text(fact.metric_name ?? fact.metricName, 300),
    value_numeric: valueNumeric,
    value_text: valueText,
    unit: required(fact.unit, "fact.unit", 80),
    period: required(fact.period ?? fact.reporting_period ?? fact.reportingPeriod ?? [fact.period_start, fact.period_end].filter(Boolean).join("至"), "fact.period", 120),
    boundary: required(fact.boundary ?? fact.organizational_boundary ?? fact.organizationalBoundary, "fact.boundary", 1200),
    source_scope: "enterprise",
    source_locator: required(fact.source_locator ?? fact.sourceLocator, "source_locator", 800),
    source_version: text(fact.source_version ?? fact.sourceVersion, 160),
    evidence_status: text(fact.evidence_status ?? fact.evidenceStatus, 40) || "provided",
  };
}

export function canonicalFactSnapshot(facts = []) {
  const normalized = (Array.isArray(facts) ? facts : []).map(normalizeEnterpriseFact).sort((a, b) => `${a.fact_key}|${a.period}|${a.unit}`.localeCompare(`${b.fact_key}|${b.period}|${b.unit}`));
  return { facts: normalized, fact_snapshot_id: `facts-${sha256(normalized).slice(0, 40)}` };
}

function assertFactCompanyScope(facts = [], companyId = "") {
  const expected = text(companyId, 160);
  if (!expected) return facts;
  for (const fact of Array.isArray(facts) ? facts : []) {
    const actual = text(fact.company_id ?? fact.companyId ?? fact.enterprise_key ?? fact.enterpriseKey, 160);
    if (actual && actual !== expected) throw new Error("事实企业键与当前报告不一致。");
  }
  return facts;
}

export function validateGenerationInput(input = {}) {
  const context = createReportContext(input.context || input);
  const item = input.item || input.requirement_snapshot || {};
  const itemId = required(item.item_id ?? item.itemId ?? item.id, "item_id", 100);
  const facts = canonicalFactSnapshot(input.enterprise_facts ?? input.enterpriseFacts ?? []);
  assertFactCompanyScope(facts.facts, context.company_id);
  const references = (Array.isArray(input.selected_references ?? input.selectedReferences) ? input.selected_references ?? input.selectedReferences : []).map(reference => {
    const scope = text(reference.source_scope ?? reference.sourceScope, 40).toLowerCase();
    if (!SOURCE_SCOPES.slice(1).includes(scope)) throw new Error("参考资料的 source_scope 必须是 standard、industry 或 reference。");
    if (reference.reference_only !== true && reference.referenceOnly !== true) throw new Error("标准/行业参考资料必须标记 reference_only=true。");
    return { reference_id: required(reference.reference_id ?? reference.referenceId ?? reference.source_locator ?? reference.sourceLocator, "reference_id", 240), source_scope: scope, source_locator: required(reference.source_locator ?? reference.sourceLocator, "reference.source_locator", 800), reference_only: true, excerpt: text(reference.excerpt, 1600) };
  });
  const style = text(input.style_code ?? input.styleCode ?? context.style_code, 40).toLowerCase();
  if (!STYLE_CODES.includes(style)) throw new Error(`生成输入必须指定 style_code：${STYLE_CODES.join("、")}`);
  return {
    schema_version: GENERATION_INPUT_SCHEMA_VERSION,
    context: { ...context, style_code: style, fact_snapshot_id: facts.fact_snapshot_id },
    requirement_snapshot: { item_id: itemId, item_title: required(item.item_title ?? item.itemTitle ?? item.title ?? item.item, "item_title", 800), guidance: text(item.guidance, 2000), standard_snapshot_id: text(item.standard_snapshot_id ?? item.standardSnapshotId ?? context.standard_snapshot_id, 160) },
    enterprise_facts: facts.facts,
    fact_snapshot_id: facts.fact_snapshot_id,
    selected_references: references,
    output_policy: { body_uses_enterprise_facts_only: true, references_are_not_company_facts: true, table_and_body_share_fact_snapshot: true, ...(input.output_policy || {}) },
  };
}

export function assertStyleFactInvariant(candidates = []) {
  if (!Array.isArray(candidates) || candidates.length < 2) return true;
  const snapshots = candidates.map(candidate => {
    const style = text(candidate.style_code ?? candidate.styleCode, 40).toLowerCase();
    if (!STYLE_CODES.includes(style)) throw new Error(`不支持的 style_code：${style}`);
    return canonicalFactSnapshot(candidate.enterprise_facts ?? candidate.enterpriseFacts ?? []).fact_snapshot_id;
  });
  if (new Set(snapshots).size !== 1) throw new Error("同一报告族的不同风格必须共享同一事实快照。");
  return true;
}

export function validateGenerationOutput(output = {}, input = {}) {
  const body = text(output.body, 100000);
  if (!body) throw new Error("生成输出正文不能为空。");
  const facts = new Set((input.enterprise_facts || []).flatMap(fact => [fact.value_numeric, fact.value_text].filter(value => value !== null && value !== undefined && String(value).trim()).map(String)));
  const values = (Array.isArray(output.tables) ? output.tables : []).flatMap(table => Array.isArray(table.rows) ? table.rows : []).map(row => row.company_value ?? row.value ?? row.数值).filter(value => value !== undefined && value !== null && String(value).trim()).map(String);
  const unknown = values.filter(value => !facts.has(value));
  if (unknown.length) throw new Error(`统计表存在未进入企业事实快照的数值：${[...new Set(unknown)].join("、")}`);
  return { schema_version: GENERATION_OUTPUT_SCHEMA_VERSION, body, tables: Array.isArray(output.tables) ? output.tables : [], fact_snapshot_id: required(output.fact_snapshot_id ?? input.fact_snapshot_id, "fact_snapshot_id", 160), style_code: required(output.style_code ?? input.context?.style_code, "style_code", 40) };
}

export function normalizeReportContext(input = {}) {
  const source = flatten(input);
  return {
    schema_version: REPORT_CONTEXT_SCHEMA_VERSION,
    enterprise: { enterprise_id: text(source.company_id || source.company_name, 160), legal_name: text(source.company_name, 200), industry_code: text(source.industry_code, 80), business_activities: uniqueText(source.business_activities, 300) },
    report: { report_id: text(source.report_id, 160), report_family_id: text(source.report_family_id, 180), name: text(source.name, 200), report_year: text(source.report_year || (text(source.reporting_period, 100).match(/(?:19|20)\d{2}/u) || [""])[0], 12), style_code: text(source.style_code, 40).toLowerCase() },
    boundary: { organizational: text(source.organizational_boundary, 1200), confirmation_status: text(input.boundary?.confirmationStatus ?? input.boundary?.confirmation_status, 40) || "pending" },
    sources: (Array.isArray(input.sources) ? input.sources : []).map(row => ({ id: text(row.id ?? row.source_id, 160), file_name: text(row.file_name ?? row.fileName, 240), source_role: normalizeSourceRole(row.source_role ?? row.sourceRole), source_sha256: text(row.source_sha256 ?? row.sourceSha256, 64), is_current: row.is_current !== false && row.isCurrent !== false })),
    source_policy: { company_fact_roles: [...COMPANY_FACT_SOURCE_ROLES], non_company_fact_roles: [...NON_COMPANY_FACT_SOURCE_ROLES] },
  };
}

export function contextFromReportRow(row = {}) {
  return normalizeReportContext({ enterprise: { enterpriseId: row.company_id || row.company_key || row.company_name, legalName: row.company_name, industryCode: row.industry_code, businessActivities: row.business_activities }, report: { reportId: row.report_id || row.id, reportFamilyId: row.report_family_id, name: row.name, reportYear: row.report_year, styleCode: row.style_code }, boundary: { organizational: row.organizational_boundary || row.reporting_boundary } });
}

export const buildReportContextFromRow = contextFromReportRow;

export function validateReportContext(input = {}) {
  const source = flatten(input);
  const errors = [];
  if (!text(source.report_id, 160)) errors.push({ code: "report_id_missing", message: "缺少 report_id" });
  if (!text(source.company_id || source.company_name, 160)) errors.push({ code: "enterprise_id_missing", message: "缺少 enterprise_id" });
  if (!text(source.company_name, 200)) errors.push({ code: "legal_name_missing", message: "缺少企业名称" });
  if (!text(source.reporting_period, 100)) errors.push({ code: "report_period_missing", message: "缺少报告期间" });
  if (!text(source.organizational_boundary, 1200)) errors.push({ code: "boundary_missing", message: "缺少组织边界" });
  return { ok: errors.length === 0, errors, context: errors.length ? null : normalizeReportContext(input) };
}

export function assertReportContext(input = {}) {
  const result = validateReportContext(input);
  if (!result.ok) { const error = new Error("报告上下文不完整，不能进入生成任务。"); error.code = "REPORT_CONTEXT_INVALID"; error.errors = result.errors; throw error; }
  return result.context;
}

export function validateFactProvenance({ context, fact = {}, source = {} } = {}) {
  const normalized = context?.enterprise ? context : normalizeReportContext(context || {});
  const errors = [];
  const expected = text(normalized.enterprise.enterprise_id, 160);
  const actual = text(fact.enterprise_id ?? fact.enterpriseId ?? fact.company_id ?? fact.companyId, 160);
  const role = normalizeSourceRole(source.source_role ?? source.sourceRole);
  if (actual && expected && actual !== expected) errors.push({ code: "fact_enterprise_scope_mismatch", message: "事实企业键与当前报告不一致" });
  if (NON_COMPANY_FACT_SOURCE_ROLES.includes(role)) errors.push({ code: "non_company_source_for_fact", message: "标准或同行来源不能作为企业事实来源" });
  return { ok: errors.length === 0, errors };
}

/**
 * 运行时兼容入口：把报告行、上传资料和用户填写的企业上下文统一成一
 * 个生成边界。旧版报告可以继续使用已有 company_id/report_family_id；
 * 新企业则从当前输入中建立独立边界，不读取任何固定企业常量。
 */
export function normalizeEnterpriseContext(input = {}) {
  const source = flatten(input);
  const companyName = text(source.company_name, 200) || "未填写企业";
  const companyId = text(source.company_id, 160) || text(source.company_key, 160) || companyName || "unassigned-company";
  const year = text(source.report_year, 12) || (text(source.reporting_period, 100).match(/(?:19|20)\d{2}/u) || ["2026"])[0];
  const period = text(source.report_period, 100) || "年度";
  const boundary = text(source.organizational_boundary, 1200) || "待确认：企业运营边界";
  const documents = (Array.isArray(source.source_documents || source.sourceDocuments) ? source.source_documents || source.sourceDocuments : [])
    .map(document => ({
      id: text(document?.id || document?.source_id || document?.sourceId, 160),
      file_name: text(document?.file_name || document?.fileName || document?.name, 240),
      source_role: normalizeSourceRole(document?.source_role || document?.sourceRole),
      source_sha256: text(document?.source_sha256 || document?.sourceSha256, 64),
      is_current: document?.is_current !== false && document?.isCurrent !== false,
    }))
    .filter(document => document.id || document.file_name);
  return {
    schema_version: REPORT_CONTEXT_SCHEMA_VERSION,
    enterprise_key: companyId,
    company_id: companyId,
    company_key: companyId,
    legal_name: companyName,
    company_name: companyName,
    report_id: text(source.report_id, 160),
    report_year: year,
    report_period: period,
    reporting_period: text(source.reporting_period, 100) || `${year}${period}`,
    industry_code: text(source.industry_code, 120),
    industry_name: text(source.industry, 200) || "未分类行业",
    business_activities: uniqueText(source.business_activities, 300),
    organizational_boundary: boundary,
    reporting_boundary: boundary,
    applicable_frameworks: uniqueText(source.applicable_framework_ids, 160),
    source_version: text(source.source_version, 160) || "unversioned",
    source_documents: documents,
    context_status: companyName === "未填写企业" || boundary.startsWith("待确认") ? "pending_confirmation" : "ready_for_review",
  };
}

export function createEnterpriseContext({ report = {}, sources = [], facts = [], industry = "", styleCode = "" } = {}) {
  const normalized = normalizeEnterpriseContext({ ...report, industry: report.industry_name || report.industryName || industry });
  const sourceRows = (Array.isArray(sources) ? sources : []).filter(row => row && row.is_current !== false && row.isCurrent !== false);
  const byRole = {};
  for (const row of sourceRows) {
    const role = normalizeSourceRole(row.source_role || row.sourceRole);
    byRole[role] = (byRole[role] || 0) + 1;
  }
  const factRows = Array.isArray(facts) ? facts : [];
  const statusCount = { total: factRows.length };
  for (const fact of factRows) {
    const status = text(fact?.verification_status || fact?.approval_status, 40).toLowerCase() || "pending";
    statusCount[status] = (statusCount[status] || 0) + 1;
  }
  return {
    schema_version: "enterprise-context.v1",
    report_id: normalized.report_id,
    report_family_id: text(report.report_family_id || report.reportFamilyId, 180),
    company_id: normalized.company_id,
    company_key: normalized.company_key,
    company_name: normalized.company_name,
    report_year: normalized.report_year,
    report_period: normalized.report_period,
    industry: { code: normalized.industry_code, name: normalized.industry_name },
    business_activities: normalized.business_activities,
    organizational_boundary: normalized.organizational_boundary,
    style_code: text(styleCode || report.style_code || report.styleCode, 40).toLowerCase(),
    source_scope: "current_report_only",
    facts_scope: "current_report_and_item_only",
    sources: { current_only: true, by_role: byRole, ids: sourceRows.map(row => text(row.id, 160)).filter(Boolean) },
    facts: statusCount,
    rules: {
      peer_references_are_expression_only: true,
      standards_do_not_prove_company_action: true,
      style_must_not_change_facts_or_metrics: true,
      human_review_required: true,
    },
  };
}

export function buildGenerationInputContext({ context = {}, item = {}, requirements = {}, industryReferences = [], facts = [], tables = [], style = {} } = {}) {
  const styleCode = text(style.code || style.style_code || style.styleCode || context.style_code, 40).toLowerCase() || "compliance";
  if (!STYLE_CODES.includes(styleCode)) throw new Error(`不支持的 style_code：${styleCode}`);
  const enterpriseFacts = (Array.isArray(facts) ? facts : [])
    .filter(fact => {
      const scope = text(fact.source_scope || fact.sourceScope, 40).toLowerCase();
      const role = text(fact.source_role || fact.sourceRole, 40).toLowerCase();
      return (!scope || scope === "enterprise")
        && !["standard_requirement", "peer_reference", "reference"].includes(role)
        && fact.reference_only !== true
        && fact.referenceOnly !== true;
    })
    .map(fact => ({ ...fact, source_scope: "enterprise" }));
  const declaredCompanyId = text(context.company_id ?? context.companyId ?? context.company_key ?? context.companyKey ?? context.enterprise?.enterprise_id ?? context.enterprise?.enterpriseId, 160);
  assertFactCompanyScope(enterpriseFacts, declaredCompanyId);
  const factSnapshotId = `facts-${sha256(enterpriseFacts).slice(0, 40)}`;
  const enterpriseContext = createEnterpriseContext({
    report: context,
    sources: context.sources || [],
    facts: enterpriseFacts,
    industry: context.industry_name || context.industryName || context.industry,
    styleCode,
  });
  const references = (Array.isArray(industryReferences) ? industryReferences : []).map(reference => ({
    ...reference,
    source_scope: reference?.source_scope || reference?.sourceScope || "industry",
    reference_only: true,
  }));
  return {
    schema_version: GENERATION_INPUT_SCHEMA_VERSION,
    context: enterpriseContext,
    requirement_snapshot: {
      item_id: text(item.id || item.item_id || item.itemId, 100),
      item_title: text(item.item || item.item_title || item.itemTitle || item.title, 800),
      guidance: text(requirements.guidance || item.guidance, 2400),
      generation_mode: text(requirements.generation_mode || requirements.generationMode, 40),
      reference_mode: text(requirements.reference_mode || requirements.referenceMode, 40),
    },
    enterprise_facts: enterpriseFacts,
    fact_snapshot_id: factSnapshotId,
    industry_references: references,
    tables: (Array.isArray(tables) ? tables : []).map(table => ({ ...table })),
    style: { code: styleCode, fact_invariant: true },
    output_policy: {
      body_uses_enterprise_facts_only: true,
      references_are_not_company_facts: true,
      table_and_body_share_fact_snapshot: true,
      human_review_required: true,
    },
  };
}
