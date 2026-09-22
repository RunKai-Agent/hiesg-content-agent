const text = (value, max = 320) => String(value ?? "").trim().slice(0, max);

const asList = value => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray(value.items)) return value.items;
  return value === undefined || value === null || value === "" ? [] : [value];
};

const uniqueBy = (items, keyOf) => {
  const seen = new Set();
  return items.filter(item => {
    const key = keyOf(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const ITEM_KEYS = new Set([
  "item_id", "itemId", "item_ids", "itemIds",
  "filing_item_id", "filingItemId", "filing_item_ids", "filingItemIds",
  "disclosure_item_id", "disclosureItemId", "disclosure_item_ids", "disclosureItemIds",
]);
const NESTED_ITEM_KEYS = new Set(["items", "applicable_items", "applicableItems", "disclosures", "report_items", "reportItems", "mapping", "mappings"]);

function collectItemIds(value, output = [], depth = 0) {
  if (depth > 4 || value === undefined || value === null) return output;
  if (Array.isArray(value)) {
    value.forEach(item => collectItemIds(item, output, depth + 1));
    return output;
  }
  if (typeof value !== "object") {
    const itemId = text(value, 120);
    if (itemId) output.push(itemId);
    return output;
  }
  for (const [key, child] of Object.entries(value)) {
    if (ITEM_KEYS.has(key)) collectItemIds(child, output, depth + 1);
    else if (NESTED_ITEM_KEYS.has(key)) collectItemIds(child, output, depth + 1);
  }
  return output;
}

function clauseAppliesToItem(clause, itemId) {
  const references = [
    clause?.item_id,
    clause?.itemId,
    clause?.item_ids,
    clause?.itemIds,
    collectItemIds(clause?.applicability),
    collectItemIds(clause?.required_fields),
    collectItemIds(clause?.metric_schema),
    collectItemIds(clause?.report_structure),
  ].flatMap(asList).map(value => text(value, 120)).filter(Boolean);
  return references.includes(text(itemId, 120));
}

function belongsToContext(row, { reportId, userId }) {
  if (!row || (reportId !== undefined && reportId !== null && row.report_id !== undefined && row.report_id !== null && String(row.report_id) !== String(reportId))) return false;
  if (userId !== undefined && userId !== null && row.user_id !== undefined && row.user_id !== null && String(row.user_id) !== String(userId)) return false;
  return true;
}

function normalizeIndustry(pattern) {
  const code = text(pattern?.industry_code, 80);
  const name = text(pattern?.industry_name, 200) || code;
  return code || name ? { code, name } : null;
}

function normalizeMetric(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "object") {
    const name = text(value, 240);
    return name ? { code: "", name, unit: "" } : null;
  }
  const code = text(value.metric_code ?? value.metricCode ?? value.code, 120);
  const name = text(value.metric_name ?? value.metricName ?? value.name ?? value.label ?? value.title, 240) || code;
  const unit = text(value.unit ?? value.uom, 80);
  return name || code ? { code, name, unit } : null;
}

function normalizeStandard(clause) {
  const standardId = text(clause?.standard_id ?? clause?.standardId, 120);
  const clauseId = text(clause?.clause_id ?? clause?.clauseId, 160);
  const title = text(clause?.title, 240) || [standardId, clauseId].filter(Boolean).join("/");
  if (!standardId && !clauseId && !title) return null;
  return {
    id: [standardId, clauseId].filter(Boolean).join("/") || title,
    name: title,
    clause_id: clauseId,
    source_record_id: text(clause?.source_record_id ?? clause?.sourceRecordId, 200),
  };
}

function normalizeEvidence(evidence) {
  const id = evidence?.id;
  if (id === undefined || id === null || String(id).trim() === "") return null;
  const locator = evidence?.locator;
  const locatorText = typeof locator === "string"
    ? text(locator, 240)
    : text(locator?.label ?? locator?.path ?? locator?.text ?? locator?.anchor, 240);
  return {
    id,
    report_source_id: evidence?.report_source_id ?? evidence?.reportSourceId ?? null,
    page_number: evidence?.page_number ?? evidence?.pageNumber ?? null,
    section_heading: text(evidence?.section_heading ?? evidence?.sectionHeading, 240),
    table_reference: text(evidence?.table_reference ?? evidence?.tableReference, 120),
    locator: locatorText,
  };
}

function reportRows(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => ({
    item_id: text(row?.item_id ?? row?.itemId, 120),
    item_title: text(row?.item_title ?? row?.itemTitle ?? row?.item, 240),
  })).filter(row => row.item_id);
}

/**
 * Build the optional report coverage matrix from rows already scoped to one
 * report. Standards are attached only when their applicability explicitly
 * names the filing item; this prevents global rules from being misreported as
 * applicable facts. Facts and evidence retain report/user boundaries.
 */
export function buildCoverageMatrix({ reportId, userId, rows = [], patterns = [], clauses = [], facts = [], evidence = [] } = {}) {
  const filingRows = reportRows(rows);
  const itemIds = new Set(filingRows.map(row => row.item_id));
  if (!itemIds.size) return [];

  const patternsByItem = new Map();
  for (const pattern of Array.isArray(patterns) ? patterns : []) {
    const itemId = text(pattern?.item_id ?? pattern?.itemId, 120);
    if (!itemIds.has(itemId)) continue;
    const list = patternsByItem.get(itemId) || [];
    list.push(pattern);
    patternsByItem.set(itemId, list);
  }
  const factsByItem = new Map();
  for (const fact of Array.isArray(facts) ? facts : []) {
    const itemId = text(fact?.item_id ?? fact?.itemId, 120);
    if (!itemIds.has(itemId) || !belongsToContext(fact, { reportId, userId })) continue;
    if (!["approved", "pending"].includes(text(fact?.approval_status ?? fact?.approvalStatus, 40))) continue;
    const list = factsByItem.get(itemId) || [];
    list.push(fact);
    factsByItem.set(itemId, list);
  }
  const evidenceByFact = new Map();
  for (const span of Array.isArray(evidence) ? evidence : []) {
    if (!belongsToContext(span, { reportId, userId })) continue;
    const factId = span?.company_fact_id ?? span?.companyFactId;
    if (factId === undefined || factId === null || String(factId).trim() === "") continue;
    const itemId = text(span?.item_id ?? span?.itemId, 120);
    if (!itemIds.has(itemId)) continue;
    const list = evidenceByFact.get(String(factId)) || [];
    list.push(span);
    evidenceByFact.set(String(factId), list);
  }

  return filingRows.map(row => {
    const rowPatterns = patternsByItem.get(row.item_id) || [];
    const rowFacts = factsByItem.get(row.item_id) || [];
    const industries = uniqueBy(rowPatterns.map(normalizeIndustry).filter(Boolean), value => `${value.code}|${value.name}`);
    const standards = uniqueBy(
      (Array.isArray(clauses) ? clauses : []).filter(clause => clauseAppliesToItem(clause, row.item_id)).map(normalizeStandard).filter(Boolean),
      value => `${value.id}|${value.name}`,
    );
    const preferredMetrics = rowPatterns.flatMap(pattern => asList(pattern?.preferred_kpis).map(normalizeMetric).filter(Boolean));
    const factMetrics = rowFacts.map(normalizeMetric).filter(Boolean);
    const keyMetrics = uniqueBy([...factMetrics, ...preferredMetrics], value => `${value.code}|${value.name}|${value.unit}`);
    const spans = rowFacts.flatMap(fact => evidenceByFact.get(String(fact.id)) || []).map(normalizeEvidence).filter(Boolean);
    const evidenceRefs = uniqueBy(spans, value => `${value.id}|${value.report_source_id || ""}`);
    return {
      item_id: row.item_id,
      item_title: row.item_title,
      industry: industries.length === 1 ? industries[0] : industries,
      standards,
      key_metrics: keyMetrics,
      evidence: evidenceRefs,
    };
  }).filter(row => Boolean(
    (Array.isArray(row.industry) ? row.industry.length : row.industry?.name)
    || row.standards.length
    || row.key_metrics.length
    || row.evidence.length
  ));
}

