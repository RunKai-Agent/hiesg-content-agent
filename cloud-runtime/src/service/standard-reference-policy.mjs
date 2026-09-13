const text = (value, limit = 6000) => String(value ?? "").replace(/\r\n?/gu, "\n").trim().slice(0, limit);

const BASELINE_IDS = new Set([
  "china_mof_basic_standard_trial_2024",
  "ifrs_s1",
  "gri_standards",
]);

const TOPIC_RULES = Object.freeze([
  { signal: /气候|碳|温室气体|排放|情景分析|转型|韧性/u, dimensions: ["climate", "scenario", "ghg", "metrics_targets"] },
  { signal: /治理|董事|监事|管理层|内部控制|合规|廉洁|反腐|信息披露/u, dimensions: ["governance", "internal_control", "stakeholder_rights", "information_disclosure"] },
  { signal: /重要性|议题|利益相关方|影响|风险|机遇|价值链/u, dimensions: ["materiality", "impact", "risk_management", "value_chain"] },
  { signal: /员工|雇佣|劳动|健康|安全|培训|发展|多元|平等|人权/u, dimensions: ["employee", "employment", "training", "occupational", "human_rights", "social"] },
  { signal: /能源|水|废弃物|污染|生态|生物多样性|环境/u, dimensions: ["environment", "energy", "water", "waste", "biodiversity", "topic_metrics"] },
  { signal: /行业|研发|创新|产品|服务质量|客户|数据安全|隐私|供应链/u, dimensions: ["industry", "innovation", "product", "service", "customer", "data_security", "supplier"] },
]);

const DIMENSION_ALIASES = Object.freeze({
  climate: /climate|carbon|transition/u,
  scenario: /scenario/u,
  ghg: /ghg|emission/u,
  metrics_targets: /metric|target/u,
  governance: /governance/u,
  internal_control: /internal_control/u,
  stakeholder_rights: /stakeholder/u,
  information_disclosure: /information_disclosure/u,
  materiality: /materiality|material_topics/u,
  impact: /impact/u,
  risk_management: /risk_management/u,
  value_chain: /value_chain/u,
  employee: /employee/u,
  employment: /employment/u,
  training: /training|career/u,
  occupational: /occupational|injury|safety/u,
  human_rights: /human_rights/u,
  social: /social/u,
  environment: /environment/u,
  energy: /energy/u,
  water: /water/u,
  waste: /waste/u,
  biodiversity: /biodiversity|nature/u,
  topic_metrics: /topic_metrics/u,
  industry: /industry/u,
  innovation: /innovation|research/u,
  product: /product/u,
  service: /service/u,
  customer: /customer/u,
  data_security: /data_security|privacy/u,
  supplier: /supplier/u,
});

function matchesDimension(standard, wanted) {
  const corpus = (standard.binding_dimensions || []).join(" ");
  return DIMENSION_ALIASES[wanted]?.test(corpus) || false;
}

export function selectStandardReferences(crosswalk = {}, item = {}, { limit = 7 } = {}) {
  const standards = Array.isArray(crosswalk.standard_registry) ? crosswalk.standard_registry : [];
  const source = text([item.itemTitle, item.guidance, item.industry, item.companyProfile].filter(Boolean).join(" "), 12000);
  const wanted = TOPIC_RULES.filter(rule => rule.signal.test(source)).flatMap(rule => rule.dimensions);
  const explicitIds = new Set(Array.isArray(item.standardBindingIds) ? item.standardBindingIds : []);
  const governanceItem = /治理|董事|监事|管理层|内部控制|合规|廉洁|反腐|信息披露/u.test(source);
  const socialResponsibilityItem = /社会责任|员工|客户|供应链|乡村|公益|利益相关方|报告编制/u.test(source);
  const climateItem = /气候|碳|温室气体|排放|情景分析|转型|韧性/u.test(source);

  return standards
    .map(standard => {
      let score = explicitIds.has(standard.id) ? 100 : 0;
      if (BASELINE_IDS.has(standard.id)) score += 8;
      score += wanted.filter(dimension => matchesDimension(standard, dimension)).length * 6;
      if (standard.status === "current_authority") score += 2;
      // 用户指定的三组重点依据只在对应主题中提高优先级，不把名称写入正式正文。
      if (standard.id === "csrc_governance_code_2025" && governanceItem) score += 24;
      if (standard.id === "sasac_social_responsibility_guide_trial" && socialResponsibilityItem) score += 18;
      if (standard.id === "tcfd_2017_recommendations" && climateItem) score += 24;
      if (standard.id === "china_mof_climate_standard_no1_trial_2025" && climateItem) score += 18;
      if (standard.id === "ifrs_s2" && climateItem) score += 15;
      if (standard.id === "sasb_sics" && /行业|研发|创新|产品|服务质量|客户|数据安全|隐私|供应链/u.test(source)) score += 10;
      if (standard.id === "sasac_social_responsibility_guide_trial" && !socialResponsibilityItem && !explicitIds.has(standard.id)) score -= 20;
      if (standard.id === "tcfd_2017_recommendations" && !climateItem && !explicitIds.has(standard.id)) score -= 20;
      return { standard, score };
    })
    .filter(row => row.score > 0)
    .sort((left, right) => right.score - left.score || String(left.standard.id).localeCompare(String(right.standard.id)))
    .slice(0, Math.max(1, Number(limit) || 7))
    .map(({ standard }) => ({
      id: standard.id,
      name: standard.name,
      source_record_id: standard.source_record_id || null,
      priority: standard.priority || "methodology",
      status: standard.status || "unknown",
      applicability_note: standard.applicability_note || "仅用于校准披露边界，正式适用性由人工确认。",
      known_clause_refs: Array.isArray(standard.known_clause_refs) ? standard.known_clause_refs : [],
      binding_dimensions: Array.isArray(standard.binding_dimensions) ? standard.binding_dimensions : [],
    }));
}

export function formatStandardReferences(references = []) {
  if (!Array.isArray(references) || !references.length) return "- 按基本准则和当前披露项指引组织内容。";
  return references.map(reference => {
    const clauses = reference.known_clause_refs?.length ? `；重点条款：${reference.known_clause_refs.join("、")}` : "";
    return `- ${reference.name}｜适用边界：${reference.applicability_note}${clauses}`;
  }).join("\n");
}
