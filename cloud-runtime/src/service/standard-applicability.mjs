export const STANDARD_APPLICABILITY_SCHEMA_VERSION = "standard-applicability-v1";
export const APPLICABILITY_CLASSES = Object.freeze(["mandatory", "conditional", "reference", "not_applicable"]);
export const DECISION_STATUSES = Object.freeze(["pending", "confirmed"]);

const clean = (value, max = 500) => String(value ?? "").trim().slice(0, max);
const unique = values => [...new Set((Array.isArray(values) ? values : []).map(value => clean(value, 160)).filter(Boolean))];

const classForRegistryStatus = status => {
  const value = clean(status, 120).toLowerCase();
  if (value.includes("listed_company") || value.includes("enterprise_type") || value.includes("conditional")) return "conditional";
  if (value.includes("historical") || value.includes("methodology") || value.includes("voluntary")) return "reference";
  return "reference";
};

const basisForRegistryStatus = status => {
  const value = clean(status, 120).toLowerCase();
  if (value.includes("listed_company")) return "listed_company";
  if (value.includes("enterprise_type")) return "central_enterprise";
  if (value.includes("historical")) return "historical_framework";
  if (value.includes("methodology")) return "voluntary_adoption";
  if (value.includes("conditional")) return "listing_board_and_report_purpose";
  return "scope_and_voluntary_adoption";
};

const conditionForRegistry = standard => clean(standard?.applicability_note || standard?.license_note || "结合本企业主体属性、报告用途、上市地点和主动采用情况确认。", 800);

function registryRows(crosswalk) {
  return Array.isArray(crosswalk?.standard_registry) ? crosswalk.standard_registry : [];
}

function differenceForItem(crosswalk, itemId) {
  return (Array.isArray(crosswalk?.difference_items) ? crosswalk.difference_items : []).find(item => String(item?.runtime_id ?? "") === String(itemId)) || null;
}

export function buildStandardApplicabilitySuggestions({ templateItem = {}, crosswalk = {} } = {}) {
  const itemId = clean(templateItem?.id ?? templateItem?.item_id, 64);
  const difference = differenceForItem(crosswalk, itemId);
  const registry = new Map(registryRows(crosswalk).map(standard => [clean(standard?.id, 160), standard]));
  const standardIds = unique(difference?.standard_binding_ids);
  const standards = standardIds.map(standardId => {
    const standard = registry.get(standardId) || {};
    const registryStatus = clean(standard.applicability_status, 120);
    return {
      standard_id: standardId,
      standard_name: clean(standard.name || standard.short_name || standardId, 240),
      clause_id: clean(difference?.clause_id, 120),
      applicability_class: classForRegistryStatus(registryStatus),
      decision_status: "pending",
      applicability_basis: basisForRegistryStatus(registryStatus),
      applicability_condition: conditionForRegistry(standard),
      decision_reason: "",
      source_locator: clean(difference?.source_locator || standard.source_ref || standard.source_record_id, 800),
      mapping_status: "mapped",
      suggestion_only: true,
    };
  });
  if (!standards.length) standards.push({
    standard_id: "",
    standard_name: "未匹配到具体标准条款",
    clause_id: "",
    applicability_class: "",
    decision_status: "pending",
    applicability_basis: "item_level_mapping_required",
    applicability_condition: "请人工确认不适用，或补充本披露项对应的标准和条款后再确认。",
    decision_reason: "",
    source_locator: clean(difference?.source_locator, 800),
    mapping_status: "missing_mapping",
    suggestion_only: true,
  });
  return {
    schema_version: STANDARD_APPLICABILITY_SCHEMA_VERSION,
    item_id: itemId,
    item_title: clean(templateItem?.item || templateItem?.item_title, 500),
    mapping_status: standards.some(row => row.mapping_status === "mapped") ? "mapped" : "missing_mapping",
    standards,
  };
}

export function validateApplicabilityDecision(input = {}) {
  const applicabilityClass = clean(input.applicability_class ?? input.applicabilityClass, 32).toLowerCase();
  const decisionStatus = clean(input.decision_status ?? input.decisionStatus, 32).toLowerCase() || "pending";
  const decisionReason = clean(input.decision_reason ?? input.decisionReason ?? input.reason, 2000);
  if (!APPLICABILITY_CLASSES.includes(applicabilityClass)) throw new Error("适用性分类必须为 mandatory、conditional、reference 或 not_applicable。");
  if (!DECISION_STATUSES.includes(decisionStatus)) throw new Error("标准适用性状态必须为 pending 或 confirmed。");
  if (decisionStatus === "confirmed" && !decisionReason) throw new Error("确认标准适用性必须填写理由。");
  return { applicability_class: applicabilityClass, decision_status: decisionStatus, decision_reason: decisionReason };
}

export function summarizeStandardApplicability(rows = [], { expectedItemIds = [] } = {}) {
  const normalized = Array.isArray(rows) ? rows : [];
  const byItem = new Map();
  for (const row of normalized) {
    const itemId = clean(row?.item_id, 64);
    if (!itemId) continue;
    const list = byItem.get(itemId) || [];
    list.push(row);
    byItem.set(itemId, list);
  }
  const expectedIds = unique(expectedItemIds);
  const itemIds = expectedIds.length ? expectedIds : [...byItem.keys()];
  let confirmedItems = 0;
  let pendingItems = 0;
  let missingMappingItems = 0;
  let mappedItems = 0;
  for (const itemId of itemIds) {
    const itemRows = byItem.get(itemId) || [];
    const hasMissingMapping = itemRows.some(row => row.mapping_status === "missing_mapping");
    const itemConfirmed = itemRows.length > 0 && itemRows.every(row => row.decision_status === "confirmed")
      && (!hasMissingMapping || itemRows.every(row => row.mapping_status !== "missing_mapping" || row.applicability_class === "not_applicable"));
    if (itemConfirmed) confirmedItems += 1;
    else pendingItems += 1;
    if (hasMissingMapping && !itemConfirmed) missingMappingItems += 1;
    if (itemRows.length > 0 && !hasMissingMapping) mappedItems += 1;
  }
  return {
    schema_version: STANDARD_APPLICABILITY_SCHEMA_VERSION,
    total_items: itemIds.length,
    item_decision_status: itemIds.length > 0 && pendingItems === 0 ? "confirmed" : "pending",
    confirmed_items: confirmedItems,
    pending_items: pendingItems,
    mapped_items: mappedItems,
    missing_mapping_items: missingMappingItems,
    all_items_confirmed: itemIds.length > 0 && pendingItems === 0 && missingMappingItems === 0,
  };
}
