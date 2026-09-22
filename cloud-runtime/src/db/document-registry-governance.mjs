// 文档注册表治理推导：只根据已有元数据生成可审计的路由字段。
// 本模块无数据库依赖，便于在本地 dry-run、静态测试和受控迁移中复用。

export const ALLOWED_LICENSE_STATUSES = new Set([
  "approved",
  "internal",
  "licensed",
  "permitted",
  "public_domain",
]);

const text = value => String(value ?? "").trim();
const lower = value => text(value).toLowerCase();

export function parseRiskFlags(value) {
  if (Array.isArray(value)) return value.flatMap(parseRiskFlags).map(text).filter(Boolean);
  return text(value).split(/[;,|]/u).map(flag => flag.trim()).filter(Boolean);
}

function hasFlag(flags, flag) {
  return flags.some(value => lower(value) === lower(flag));
}

function dateOnly(value) {
  const normalized = text(value);
  return /^\d{4}-\d{2}-\d{2}$/u.test(normalized) ? normalized : "";
}

function dateFromOption(value) {
  const normalized = dateOnly(value);
  if (normalized) return normalized;
  return new Date().toISOString().slice(0, 10);
}

function classifyContentLayer(record, flags) {
  const role = lower(record.asset_role);
  const use = lower(record.recommended_use);
  const status = lower(record.source_status);

  if (status === "metadata_only" || hasFlag(flags, "metadata_only") || role === "corporate_report_metadata" || role === "standard_metadata") return "metadata";
  if (role === "corporate_report" || use === "sft_style_candidate") return "sample";
  if (role === "underlying_data_source" || use === "rag_data_reference") return "data_reference";
  if (use === "rag_methodology" || role.endsWith("_methodology")) return "methodology";
  if (hasFlag(flags, "explanatory_or_entry_page")) return "explanation";
  if (use === "rag_authoritative" || role.includes("regulation") || role.includes("standard")) return "normative";
  if (use === "reference_only") return "reference";
  return "unclassified";
}

const INDUSTRY_RULES = [
  { code: "sics_taxonomy", name: "SASB SICS 行业分类", pattern: /sics|industry[ _-]?list|行业清单/iu },
  { code: "gri_11", name: "油气", pattern: /gri[_ -]?11|oil[ _-]?and[ _-]?gas|油气/iu },
  { code: "gri_12", name: "煤炭", pattern: /gri[_ -]?12|coal|煤炭/iu },
  { code: "gri_13", name: "农业、水产与渔业", pattern: /gri[_ -]?13|agri(?:culture)?|aquaculture|fishing|农业|水产|渔业/iu },
  { code: "gri_14", name: "采矿", pattern: /gri[_ -]?14|\bmining\b/iu },
  { code: "gresb", name: "房地产与基础设施", pattern: /gresb|房地产|基础设施/iu },
  { code: "icmm_mining", name: "采矿", pattern: /icmm/iu },
  { code: "responsiblesteel", name: "钢铁", pattern: /responsiblesteel|steel|钢铁/iu },
  { code: "rba_electronics_supply_chain", name: "电子制造供应链", pattern: /rba|电子制造|供应链行为准则/iu },
  { code: "glec_logistics", name: "物流运输", pattern: /glec|物流排放|物流运输/iu },
  { code: "technology", name: "科技", pattern: /technology|tech|科技/iu },
  { code: "consumer_goods", name: "消费品", pattern: /consumer|消费品/iu },
];

function classifyIndustry(record) {
  const corpus = [record.record_id, record.filename, record.source_scope, record.source_category].map(text).join(" ");
  const matched = INDUSTRY_RULES.filter(rule => rule.pattern.test(corpus));
  const deduped = [...new Map(matched.map(item => [item.code, item])).values()];
  if (deduped.length) {
    return {
      industry_codes: deduped.map(item => item.code),
      industry_names: deduped.map(item => item.name),
      industry_mapping_status: "mapped",
    };
  }
  if (text(record.source_category).includes("行业") || lower(record.asset_role).includes("industry")) {
    return { industry_codes: [], industry_names: [], industry_mapping_status: "needs_review" };
  }
  return { industry_codes: [], industry_names: [], industry_mapping_status: "unmapped" };
}

function classifyJurisdiction(record) {
  const corpus = [record.record_id, record.filename, record.source_scope, record.source_category].map(text).join(" ");
  const normalized = lower(corpus);
  if (/欧盟|eu\b|esrs|eur-lex/iu.test(corpus)) return { jurisdiction: "EU", regulator: "European Commission", listing_board: null };
  if (/美国|\bsec\b|united states|microsoft|apple/iu.test(corpus)) return { jurisdiction: "US", regulator: /\bsec\b|sec_/iu.test(corpus) ? "SEC" : null, listing_board: null };
  if (/中国|china|上交所|深交所|北交所|证监会|国资委|财政部|生态环境部/iu.test(corpus)) {
    let regulator = null;
    if (/上交所|sse/iu.test(corpus)) regulator = "SSE";
    else if (/深交所|szse/iu.test(corpus)) regulator = "SZSE";
    else if (/北交所|bse/iu.test(corpus)) regulator = "BSE";
    else if (/证监会|csrc/iu.test(corpus)) regulator = "CSRC";
    else if (/国资委|sasac/iu.test(corpus)) regulator = "SASAC";
    else if (/财政部|mof/iu.test(corpus)) regulator = "MOF";
    else if (/生态环境部|mee/iu.test(corpus)) regulator = "MEE";
    return { jurisdiction: "CN", regulator, listing_board: regulator && ["SSE", "SZSE", "BSE"].includes(regulator) ? regulator : null };
  }
  if (/ifrs|gri|sasb|gresb|icmm|rba|glec|international|全球/iu.test(normalized)) return { jurisdiction: "International", regulator: null, listing_board: null };
  return { jurisdiction: null, regulator: null, listing_board: null };
}

function licenseFields(record, flags) {
  const status = lower(record.license_status) || "unreviewed";
  const allowed = ALLOWED_LICENSE_STATUSES.has(status);
  let permitted_use = "review_required";
  if (status === "internal") permitted_use = "internal_only";
  else if (status === "licensed") permitted_use = "licensed_scope_only";
  else if (status === "permitted") permitted_use = "permitted_scope_only";
  else if (status === "public_domain") permitted_use = "retrieval_and_training_review";
  else if (status === "approved") permitted_use = "retrieval_allowed_training_review";
  return {
    permitted_use,
    license_basis: allowed ? "explicit_status" : (hasFlag(flags, "license_review") ? "review_required" : "unreviewed"),
  };
}

function versionFields(record, asOfDate) {
  const current = record.is_current !== false;
  const effectiveDate = dateOnly(record.effective_date);
  const expiryDate = dateOnly(record.expiry_date);
  let version_status = "current_unversioned";
  if (!current || hasFlag(parseRiskFlags(record.risk_flags), "historical_or_version_sensitive")) version_status = "historical_or_noncurrent";
  else if (expiryDate && expiryDate < asOfDate) version_status = "expired";
  else if (text(record.version_label) || effectiveDate) version_status = "versioned_current";
  return { version_status, version_notes: text(record.follow_up) };
}

function policyFields(record, contentLayer, flags, duplicate) {
  const status = lower(record.source_status);
  const current = record.is_current !== false;
  const historical = !current || hasFlag(flags, "historical_or_version_sensitive");
  const metadata = hasFlag(flags, "metadata_only") || contentLayer === "metadata";
  const licenseStatus = lower(record.license_status) || "unreviewed";
  if (historical) return { retrieval_policy: "blocked_historical", training_policy: "blocked_historical" };
  if (metadata) return { retrieval_policy: "blocked_metadata", training_policy: "index_only" };
  if (status !== "downloaded") return { retrieval_policy: "blocked_not_downloaded", training_policy: "blocked_not_downloaded" };
  if (duplicate) return { retrieval_policy: "blocked_duplicate_review", training_policy: "blocked_duplicate_review" };
  if (!ALLOWED_LICENSE_STATUSES.has(licenseStatus)) return { retrieval_policy: "blocked_license_review", training_policy: "blocked_license_review" };
  if (contentLayer === "normative") return { retrieval_policy: "authoritative_current", training_policy: "retrieval_only" };
  if (contentLayer === "methodology") return { retrieval_policy: "methodology_current", training_policy: "retrieval_only" };
  if (contentLayer === "data_reference") return { retrieval_policy: "data_reference_current", training_policy: "fact_reference_only" };
  if (contentLayer === "sample") return { retrieval_policy: "example_only", training_policy: "style_candidate_review" };
  if (contentLayer === "explanation") return { retrieval_policy: "explanation_only", training_policy: "no_training" };
  return { retrieval_policy: "blocked_unclassified", training_policy: "blocked_unclassified" };
}

export function deriveGovernance(record, options = {}) {
  const flags = parseRiskFlags(record.risk_flags);
  const asOfDate = dateFromOption(options.asOfDate);
  const contentLayer = classifyContentLayer(record, flags);
  const industry = classifyIndustry(record);
  const jurisdiction = classifyJurisdiction(record);
  const license = licenseFields(record, flags);
  const version = versionFields(record, asOfDate);
  const policy = policyFields(record, contentLayer, flags, Boolean(options.duplicate));
  return {
    record_id: text(record.record_id),
    content_layer: contentLayer,
    ...policy,
    ...version,
    ...license,
    ...industry,
    ...jurisdiction,
    parser_status: lower(record.file_kind) === "doc" ? "manual_conversion_required" : "not_run",
    parser_quality: "unassessed",
    duplicate_role: options.duplicate ? (options.canonical ? "canonical_candidate" : "duplicate_candidate") : "unique",
    duplicate_basis: options.duplicateBasis || "none",
  };
}

export function deriveRegistryGovernance(records, options = {}) {
  const rows = Array.isArray(records) ? records : [];
  const hashGroups = new Map();
  const declaredGroups = new Map();
  for (const record of rows) {
    const sha256 = lower(record.sha256);
    if (/^[a-f0-9]{64}$/u.test(sha256)) hashGroups.set(sha256, [...(hashGroups.get(sha256) || []), record]);
    const declared = text(record.duplicate_group);
    if (declared) declaredGroups.set(`declared:${declared}`, [...(declaredGroups.get(`declared:${declared}`) || []), record]);
  }
  const duplicateInfo = new Map();
  // 优先保留人工筛选表声明的重复组；SHA-256 仅作为未声明重复的补充证据。
  for (const [key, group] of [...declaredGroups, ...hashGroups]) {
    if (group.length < 2) continue;
    const unique = [...new Map(group.map(row => [text(row.record_id), row])).values()].sort((a, b) => text(a.record_id).localeCompare(text(b.record_id)));
    const canonical = text(unique[0]?.record_id);
    const basis = key.startsWith("declared:") ? "declared_group" : "sha256";
    for (const row of unique) {
      const id = text(row.record_id);
      if (!duplicateInfo.has(id)) duplicateInfo.set(id, { canonical, basis });
    }
  }
  return rows.map(record => {
    const info = duplicateInfo.get(text(record.record_id));
    const result = deriveGovernance(record, {
      ...options,
      duplicate: Boolean(info),
      canonical: Boolean(info && text(record.record_id) === info.canonical),
      duplicateBasis: info?.basis || "none",
    });
    return {
      ...result,
      canonical_record_id: info?.canonical || text(record.record_id),
    };
  });
}
