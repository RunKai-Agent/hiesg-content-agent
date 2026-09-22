export const PRIORITY_SCHEMA_VERSION = "focus-priority-v1";

const DEFAULT_LIMIT = 20;
const MAX_TEMPLATE_ITEMS = 192;
const REQUIRED_THEMES = ["governance", "environment_climate", "employee_safety", "supply_chain", "compliance"];
const WEIGHTS = {
  regulatory_intensity: 0.30,
  materiality_business_signal: 0.25,
  data_risk: 0.20,
  current_gap: 0.25,
};

const STANDARD_RANK = {
  mandatory: 0,
  authority: 1,
  transition: 2,
  methodology: 3,
  unknown: 4,
};

const STANDARD_SCORE = {
  mandatory: 100,
  authority: 82,
  transition: 60,
  methodology: 35,
  unknown: 25,
};

const APPROVED_STATUSES = new Set(["approved", "verified", "confirmed", "company_verified", "current"]);
const PENDING_STATUSES = new Set(["pending", "pending_review", "pending_enterprise_confirmation", "needs_review", "unreviewed"]);
const GOVERNANCE_WORDS = /治理|董事|监事|审计|内部控制|内部制度|esg|可持续发展治理|鉴证|责任边界|governance|assurance|board|audit/i;
const ENVIRONMENT_WORDS = /环境|气候|温室气体|碳排|能源|水资源|耗水|污染|废弃物|循环经济|生态|生物多样性|排放|environment|climate|ghg|carbon|energy|water|waste|biodiversity/i;
const EMPLOYEE_WORDS = /员工|雇佣|劳动|劳工|职业健康|工伤|安全生产|培训与发展|employee|employment|occupational|safety|training|labor/i;
const SUPPLY_CHAIN_WORDS = /供应链|供应商|中小企业|采购|应付账款|逾期未支付|supplier|supply.?chain|sme|procurement/i;
const COMPLIANCE_WORDS = /合规|反商业贿赂|反贪污|反不正当竞争|不正当竞争|数据安全|客户隐私|隐私保护|科技伦理|产品和服务安全|重大责任事故|法律法规|商业贿赂|腐败|compliance|anti.?corruption|privacy|data.?security|product.?safety/i;
const HIGH_RISK_WORDS = /重大|事故|处罚|诉讼|贿赂|贪污|腐败|排放|气候|温室气体|碳|数据安全|隐私|职业健康|安全|供应链|逾期|合规|泄露|incident|penalty|risk|security|privacy|emission|climate|safety/i;

const asArray = value => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    for (const key of ["items", "metrics", "rows", "standards", "difference_items", "differenceItems", "clauses", "mappings", "entries"]) {
      if (Array.isArray(value[key])) return value[key];
    }
  }
  return value === undefined || value === null || value === "" ? [] : [value];
};

const text = (value, max = 320) => String(value ?? "").trim().slice(0, max);

const lower = value => text(value, 500).toLowerCase();

const clamp = (value, min = 0, max = 100) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));

const explicitScore = (...values) => {
  for (const value of values) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return clamp(numeric);
  }
  return null;
};

const first = (object, keys) => {
  for (const key of keys) if (object && object[key] !== undefined && object[key] !== null) return object[key];
  return undefined;
};

const itemIdOf = item => text(first(item, ["item_id", "itemId", "id", "runtime_id", "runtimeId", "target_item_no", "targetItemNo"]), 120);

const titleOf = item => text(first(item, ["item_title", "itemTitle", "title", "item", "name", "label"]), 400) || itemIdOf(item);

const stableCompare = (left, right) => left < right ? -1 : left > right ? 1 : 0;

const statusOf = value => lower(first(value, ["approval_status", "approvalStatus", "review_status", "reviewStatus", "status"]));

const normalizeLimit = value => {
  if (value === undefined || value === null || value === "") return DEFAULT_LIMIT;
  const numeric = Number(value);
  if (Number.isNaN(numeric)) return DEFAULT_LIMIT;
  if (numeric === Infinity) return MAX_TEMPLATE_ITEMS;
  if (numeric === -Infinity) return 0;
  return Math.max(0, Math.min(MAX_TEMPLATE_ITEMS, Math.floor(numeric)));
};

const normalizeIdList = value => asArray(value).flatMap(entry => {
  if (entry && typeof entry === "object") {
    return [first(entry, ["id", "standard_id", "standardId", "code", "clause_id", "clauseId"])];
  }
  return [entry];
}).map(entry => text(entry, 180)).filter(Boolean);

function buildStandardRegistry(crosswalk) {
  const registry = new Map();
  const source = crosswalk && typeof crosswalk === "object" && !Array.isArray(crosswalk)
    ? first(crosswalk, ["standard_registry", "standardRegistry", "standards"])
    : [];
  for (const raw of asArray(source)) {
    const id = text(first(raw, ["id", "standard_id", "standardId", "code"]), 180);
    if (!id) continue;
    registry.set(id, {
      id,
      name: text(first(raw, ["short_name", "shortName", "name", "title"]), 300) || id,
      priority: lower(raw.priority) || "unknown",
      status: text(raw.status, 120),
      applicability: text(first(raw, ["applicability_status", "applicabilityStatus"]), 160),
    });
  }
  return registry;
}

function crosswalkEntries(crosswalk) {
  if (Array.isArray(crosswalk)) return crosswalk;
  if (!crosswalk || typeof crosswalk !== "object") return [];
  return [
    ...asArray(crosswalk.difference_items),
    ...asArray(crosswalk.differenceItems),
    ...asArray(crosswalk.items),
    ...asArray(crosswalk.item_mappings),
    ...asArray(crosswalk.itemMappings),
    ...asArray(crosswalk.clauses),
    ...asArray(crosswalk.mappings),
  ];
}

function mappingItemIds(mapping) {
  return [
    first(mapping, ["item_id", "itemId", "runtime_id", "runtimeId", "target_item_no", "targetItemNo"]),
    ...normalizeIdList(first(mapping, ["item_ids", "itemIds", "runtime_ids", "runtimeIds"])),
  ].map(value => text(value, 120)).filter(Boolean);
}

function buildCrosswalkIndex(crosswalk) {
  const index = new Map();
  for (const mapping of crosswalkEntries(crosswalk)) {
    if (!mapping || typeof mapping !== "object") continue;
    const ids = mappingItemIds(mapping);
    const standardIds = normalizeIdList(first(mapping, [
      "standard_binding_ids", "standardBindingIds", "standard_ids", "standardIds",
      "standards", "standard_bindings", "standardBindings", "clause_ids", "clauseIds",
    ]));
    const unresolved = lower(first(mapping, ["status", "clause_mapping_status", "clauseMappingStatus"])).includes("pending")
      || Boolean(first(mapping, ["unresolved_question", "unresolvedQuestion"]));
    for (const id of ids) {
      const prior = index.get(id) || { standardIds: [], unresolved: false };
      prior.standardIds = [...new Set([...prior.standardIds, ...standardIds])];
      prior.unresolved = prior.unresolved || unresolved;
      index.set(id, prior);
    }
  }
  return index;
}

function normalizeMetricDictionary(metricDictionary) {
  const source = metricDictionary && typeof metricDictionary === "object" && !Array.isArray(metricDictionary)
    ? first(metricDictionary, ["metrics", "items"])
    : metricDictionary;
  return asArray(source).filter(metric => metric && typeof metric === "object");
}

function metricsForItem(item, itemId, metricDictionary) {
  const itemText = lower(`${titleOf(item)} ${item.l1 || ""} ${item.l2 || ""}`);
  return normalizeMetricDictionary(metricDictionary).filter(metric => {
    const ids = normalizeIdList(first(metric, ["item_ids", "itemIds"]));
    if (ids.includes(itemId)) return true;
    const metricCodes = normalizeIdList(first(item, ["metric_codes", "metricCodes"]));
    const code = text(first(metric, ["code", "metric_code", "metricCode"]), 180);
    const name = lower(first(metric, ["name", "metric_name", "metricName", "label"]));
    return metricCodes.includes(code) || Boolean(name && itemText.includes(name));
  });
}

function normalizeStandard(raw, registry) {
  const rawId = text(typeof raw === "object" ? first(raw, ["id", "standard_id", "standardId", "code", "clause_id", "clauseId"]) : raw, 180);
  if (!rawId) return null;
  const registered = registry.get(rawId) || [...registry.values()].find(entry => rawId.startsWith(`${entry.id}/`));
  const rawPriority = lower(typeof raw === "object" ? raw.priority : "");
  const priority = rawPriority || registered?.priority || "unknown";
  return {
    id: rawId,
    name: text(typeof raw === "object" ? first(raw, ["name", "title", "short_name", "shortName"]) : "", 300) || registered?.name || rawId,
    clause_id: text(typeof raw === "object" ? first(raw, ["clause_id", "clauseId"]) : "", 180),
    priority: Object.hasOwn(STANDARD_RANK, priority) ? priority : "unknown",
    status: text(typeof raw === "object" ? raw.status : "", 120) || registered?.status || "",
    applicability: text(typeof raw === "object" ? first(raw, ["applicability_status", "applicabilityStatus"]) : "", 160) || registered?.applicability || "",
  };
}

function standardsForItem(item, itemId, mapping, metrics, coverageMatrix, registry) {
  const values = [
    first(item, ["standard_ids", "standardIds", "standard_binding_ids", "standardBindingIds", "standards"]),
    mapping?.standardIds,
    metrics.flatMap(metric => first(metric, ["standard_context_ids", "standardContextIds"]) || []),
    coverageMatrix?.standards,
  ].flatMap(asArray);
  const byId = new Map();
  for (const value of values) {
    const standard = normalizeStandard(value, registry);
    if (standard && !byId.has(standard.id)) byId.set(standard.id, standard);
  }
  return [...byId.values()].sort((left, right) =>
    (STANDARD_RANK[left.priority] ?? STANDARD_RANK.unknown) - (STANDARD_RANK[right.priority] ?? STANDARD_RANK.unknown)
    || stableCompare(left.id, right.id),
  );
}

function explicitTheme(item) {
  const raw = lower(first(item, ["theme", "topic_theme", "topicTheme", "focus_theme", "focusTheme"]));
  if (!raw) return "";
  if (/governance|治理/.test(raw)) return "governance";
  if (/environment|climate|环境|气候|carbon|energy|water|waste|生态/.test(raw)) return "environment_climate";
  if (/employee|worker|labor|safety|employee_safety|员工|职业健康|安全/.test(raw)) return "employee_safety";
  if (/supply|supplier|chain|采购|供应链|中小企业/.test(raw)) return "supply_chain";
  if (/compliance|conduct|legal|合规|廉政|腐败|隐私|数据安全/.test(raw)) return "compliance";
  return "";
}

function themeFor(item, metrics) {
  const explicit = explicitTheme(item);
  if (explicit) return explicit;
  const categories = metrics.map(metric => lower(metric.category)).join(" ");
  const dimensions = lower(first(item, ["binding_dimensions", "bindingDimensions"]));
  const source = `${titleOf(item)} ${item.l1 || ""} ${item.l2 || ""} ${categories} ${dimensions}`;
  if (ENVIRONMENT_WORDS.test(source) || /energy|climate|water|waste|ghg|environment|circular|biodiversity/.test(categories)) return "environment_climate";
  if (SUPPLY_CHAIN_WORDS.test(source) || /supplier|supply|procurement/.test(categories)) return "supply_chain";
  if (EMPLOYEE_WORDS.test(source) || /employee|occupational|training|labor|social_performance/.test(categories)) return "employee_safety";
  if (COMPLIANCE_WORDS.test(source) || /compliance|conduct|privacy|security|product_quality|business_conduct/.test(categories)) return "compliance";
  if (GOVERNANCE_WORDS.test(source) || /governance|assurance|internal_control/.test(categories)) return "governance";
  return "other";
}

function factsForItem(itemId, facts) {
  return asArray(facts).filter(fact => fact && typeof fact === "object" && itemIdOf(fact) === itemId);
}

function evidenceForItem(itemId, facts, evidence, coverageMatrix) {
  const factIds = new Set(facts.map(fact => text(first(fact, ["id", "fact_id", "factId"]), 180)).filter(Boolean));
  const matched = [];
  const seen = new Set();
  for (const raw of [...asArray(evidence), ...asArray(coverageMatrix?.evidence)]) {
    if (!raw || typeof raw !== "object") continue;
    const rawItemId = text(first(raw, ["item_id", "itemId"]), 120);
    const factId = text(first(raw, ["company_fact_id", "companyFactId", "fact_id", "factId"]), 180);
    if (rawItemId !== itemId && !factIds.has(factId)) continue;
    const key = text(first(raw, ["id", "evidence_id", "evidenceId"]), 180) || `${rawItemId}|${factId}|${matched.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(raw);
  }
  return matched;
}

function factStatus(facts) {
  if (!facts.length) return "missing";
  const statuses = facts.map(statusOf);
  if (statuses.some(status => PENDING_STATUSES.has(status) || !APPROVED_STATUSES.has(status))) return "pending_review";
  return "verified";
}

function evidenceStatus(facts, evidence) {
  if (!evidence.length) return "missing";
  if (!facts.length) return "unlinked";
  return "present";
}

function metricNeedsReview(metrics) {
  return metrics.some(metric => {
    const status = statusOf(metric);
    return !APPROVED_STATUSES.has(status);
  });
}

function normalizeSignal(value, fallback) {
  return explicitScore(value) ?? fallback;
}

function materialityScore(item, theme, metrics, standards) {
  const raw = explicitScore(first(item, ["materiality", "materiality_score", "materialityScore", "importance", "importance_score", "business_signal", "businessSignal"]));
  if (raw !== null) return raw;
  const baseline = {
    governance: 76,
    environment_climate: 84,
    employee_safety: 74,
    supply_chain: 79,
    compliance: 88,
    other: 48,
  }[theme] ?? 48;
  const signal = HIGH_RISK_WORDS.test(`${titleOf(item)} ${item.l1 || ""} ${item.l2 || ""}`) ? 7 : 0;
  const metricSignal = Math.min(8, metrics.length * 2);
  const regulatorySignal = Math.min(5, standards.length);
  return clamp(baseline + signal + metricSignal + regulatorySignal);
}

function regulatoryScore(item, standards) {
  const raw = explicitScore(first(item, ["regulatory_intensity", "regulatoryIntensity", "regulatory_score", "regulatoryScore"]));
  if (raw !== null) return raw;
  if (!standards.length) {
    return clamp(COMPLIANCE_WORDS.test(`${titleOf(item)} ${item.l1 || ""} ${item.l2 || ""}`) ? 55 : 25);
  }
  const strongest = Math.max(...standards.map(standard => STANDARD_SCORE[standard.priority] ?? STANDARD_SCORE.unknown));
  const currentAuthority = standards.some(standard => /current_authority|mandatory/.test(`${lower(standard.status)} ${lower(standard.priority)}`));
  const reviewPenalty = standards.some(standard => /metadata_only|license_review/.test(lower(standard.status))) ? 5 : 0;
  return clamp(strongest + (currentAuthority ? 3 : 0) - reviewPenalty);
}

function dataRiskScore(item, theme, metrics, factState, evidenceState) {
  const raw = explicitScore(first(item, ["data_risk", "dataRisk", "data_risk_score", "dataRiskScore"]));
  if (raw !== null) return raw;
  let score = metrics.length ? 62 : 46;
  if (["environment_climate", "employee_safety", "supply_chain", "compliance"].includes(theme)) score += 5;
  if (HIGH_RISK_WORDS.test(`${titleOf(item)} ${item.l1 || ""} ${item.l2 || ""}`)) score += 8;
  if (metricNeedsReview(metrics)) score += 12;
  if (factState === "missing") score += 12;
  if (factState === "pending_review") score += 15;
  if (evidenceState !== "present") score += 12;
  return clamp(score);
}

function currentGapScore(factState, evidenceState, metrics, mapping) {
  if (factState === "missing") return 100;
  if (factState === "pending_review") return 94;
  if (evidenceState !== "present") return 78;
  if (metricNeedsReview(metrics) || mapping?.unresolved) return 48;
  return 18;
}

function reasonBundle({ item, theme, standards, metrics, facts, evidence, factState, evidenceState, dimensions, mapping }) {
  const standardSummary = standards.length
    ? standards.map(standard => `${standard.priority}:${standard.name}`).join("、")
    : "未发现逐项标准绑定";
  const metricSummary = metrics.length ? `关联 ${metrics.length} 个指标口径` : "未发现指标口径";
  const gapSummary = factState === "missing"
    ? "缺少企业事实"
    : factState === "pending_review"
      ? "企业事实待复核"
      : evidenceState === "present" ? "企业事实与证据已提供" : "缺少与企业事实对应的证据";
  const reasons = [
    `监管强度 ${dimensions.regulatory_intensity}/100：${standardSummary}。`,
    `重要性/业务信号 ${dimensions.materiality_business_signal}/100：主题为${theme}，${metricSummary}。`,
    `数据风险 ${dimensions.data_risk}/100：${metricNeedsReview(metrics) ? "指标口径待企业确认；" : ""}${evidenceState !== "present" ? "证据链不完整。" : "证据状态可追溯。"}`,
    `当前缺口 ${dimensions.current_gap}/100：${gapSummary}。`,
  ];
  if (factState === "missing") reasons.push("缺少企业事实，待核实企业口径并由企业提供后再填报；本队列不生成事实值。");
  if (factState === "pending_review") reasons.push("企业事实待复核，暂不视为可披露事实；本队列不替代企业确认。");
  if (facts.length && evidenceState !== "present") reasons.push("缺少与企业事实对应的证据，待补充来源、期间和口径。");
  if (!facts.length && evidence.length) reasons.push("已有证据线索但未关联企业事实，待核实其归属和适用范围。");
  if (mapping?.unresolved) reasons.push("标准逐条条款映射待复核，不把模板项直接当作法定要求。");
  return reasons;
}

function safeMetric(metric) {
  return {
    code: text(first(metric, ["code", "metric_code", "metricCode"]), 180),
    name: text(first(metric, ["name", "metric_name", "metricName", "label"]), 260),
    category: text(metric.category, 160),
    review_status: text(first(metric, ["review_status", "reviewStatus", "status"]), 120),
  };
}

function buildEntry(item, sourceIndex, context) {
  const itemId = itemIdOf(item) || `item-${sourceIndex}`;
  const title = titleOf(item);
  const metrics = metricsForItem(item, itemId, context.metricDictionary);
  const theme = themeFor(item, metrics);
  const mapping = context.crosswalkIndex.get(itemId);
  const coverage = context.coverageByItem.get(itemId) || null;
  const standards = standardsForItem(item, itemId, mapping, metrics, coverage, context.standardRegistry);
  const facts = factsForItem(itemId, context.facts);
  const evidence = evidenceForItem(itemId, facts, context.evidence, coverage);
  const factState = factStatus(facts);
  const evidenceState = evidenceStatus(facts, evidence);
  const dimensions = {
    regulatory_intensity: regulatoryScore(item, standards),
    materiality_business_signal: materialityScore(item, theme, metrics, standards),
    data_risk: dataRiskScore(item, theme, metrics, factState, evidenceState),
    current_gap: currentGapScore(factState, evidenceState, metrics, mapping),
  };
  const score = clamp(
    dimensions.regulatory_intensity * WEIGHTS.regulatory_intensity
    + dimensions.materiality_business_signal * WEIGHTS.materiality_business_signal
    + dimensions.data_risk * WEIGHTS.data_risk
    + dimensions.current_gap * WEIGHTS.current_gap,
  );
  const dimensionExplanations = {
    regulatory_intensity: `监管强度 ${dimensions.regulatory_intensity}/100：${standards.length ? `最高标准优先级为 ${standards[0].priority}` : "尚无明确逐项标准绑定"}。`,
    materiality_business_signal: `重要性/业务信号 ${dimensions.materiality_business_signal}/100：${theme} 主题${metrics.length ? `关联 ${metrics.length} 个指标` : "暂无指标口径"}。`,
    data_risk: `数据风险 ${dimensions.data_risk}/100：事实状态为 ${factState}，证据状态为 ${evidenceState}。`,
    current_gap: `当前缺口 ${dimensions.current_gap}/100：${factState === "missing" ? "缺少企业事实，待核实" : evidenceState !== "present" ? "证据链待补充" : "仍需按口径复核"}。`,
  };
  const reasons = reasonBundle({ item, theme, standards, metrics, facts, evidence, factState, evidenceState, dimensions, mapping });
  const status = factState === "missing"
    ? "missing_fact"
    : factState === "pending_review"
      ? "pending_review"
      : evidenceState !== "present" ? "evidence_missing" : "covered";
  const nextAction = status === "missing_fact"
    ? "补充企业事实、期间、边界和责任部门"
    : status === "pending_review"
      ? "复核企业事实并确认是否可披露"
      : status === "evidence_missing"
        ? "补充来源证据并完成事实回链"
        : mapping?.unresolved
          ? "复核适用条款映射后再进入深度生成"
          : "进入重点项深度生成与人工复核";
  return {
    rank: 0,
    item_id: itemId,
    item_no: first(item, ["item_no", "itemNo", "target_item_no", "targetItemNo"]) ?? itemId,
    item_title: title,
    l1: text(first(item, ["l1", "level1", "section"]), 180),
    l2: text(first(item, ["l2", "level2", "topic"]), 180),
    theme,
    score,
    priority_score: score,
    dimensions,
    dimension_explanations: dimensionExplanations,
    explanation: reasons.join(" "),
    reasons,
    status,
    needs_verification: status !== "covered",
    fact_status: factState,
    evidence_status: evidenceState,
    next_action: nextAction,
    fact_count: facts.length,
    evidence_count: evidence.length,
    standards,
    standard_ids: standards.map(standard => standard.id),
    metrics: metrics.map(safeMetric),
    metric_codes: metrics.map(metric => text(first(metric, ["code", "metric_code", "metricCode"]), 180)).filter(Boolean),
    _source_index: sourceIndex,
  };
}

function selectWithThemeCoverage(entries, limit) {
  if (!limit) return [];
  const selected = [];
  const selectedIds = new Set();
  if (limit >= REQUIRED_THEMES.length) {
    for (const theme of REQUIRED_THEMES) {
      const representative = entries.find(entry => entry.theme === theme);
      if (representative && !selectedIds.has(representative.item_id)) {
        selected.push(representative);
        selectedIds.add(representative.item_id);
      }
    }
  }
  for (const entry of entries) {
    if (selected.length >= limit) break;
    if (selectedIds.has(entry.item_id)) continue;
    selected.push(entry);
    selectedIds.add(entry.item_id);
  }
  return selected.sort((left, right) => right.score - left.score || left._source_index - right._source_index);
}

/**
 * Build a deterministic, read-only focus queue from template, standard,
 * metric, report-row, fact, and evidence inputs. Facts are used only for
 * status/count signals; their values are deliberately never copied to output.
 */
export function prioritizeFocusItems({
  items = [],
  crosswalk = {},
  metricDictionary = {},
  rows = [],
  coverageMatrix = [],
  facts = [],
  evidence = [],
  limit,
} = {}) {
  const normalizedLimit = normalizeLimit(limit);
  const uniqueItems = [];
  const seenIds = new Set();
  for (const [sourceIndex, raw] of asArray(items).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const id = itemIdOf(raw) || `item-${sourceIndex}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    uniqueItems.push({ raw, sourceIndex, id });
  }
  const coverageByItem = new Map();
  for (const row of asArray(coverageMatrix)) {
    if (!row || typeof row !== "object") continue;
    const id = itemIdOf(row);
    if (id) coverageByItem.set(id, row);
  }
  const rowIds = new Set(asArray(rows).map(itemIdOf).filter(Boolean));
  const context = {
    crosswalkIndex: buildCrosswalkIndex(crosswalk),
    standardRegistry: buildStandardRegistry(crosswalk),
    metricDictionary,
    facts: asArray(facts),
    evidence: asArray(evidence),
    coverageByItem,
    rowIds,
  };
  const entries = uniqueItems
    .map(({ raw, sourceIndex }) => buildEntry(raw, sourceIndex, context))
    .sort((left, right) => right.score - left.score || left._source_index - right._source_index);
  const selected = selectWithThemeCoverage(entries, Math.min(normalizedLimit, entries.length));
  const outputItems = selected.map((entry, index) => {
    const { _source_index, ...publicEntry } = entry;
    return { ...publicEntry, rank: index + 1 };
  });
  return {
    schema_version: PRIORITY_SCHEMA_VERSION,
    limit: normalizedLimit,
    total_items: entries.length,
    items: outputItems,
    covered_themes: [...new Set(outputItems.map(item => item.theme))],
    weights: { ...WEIGHTS },
  };
}
