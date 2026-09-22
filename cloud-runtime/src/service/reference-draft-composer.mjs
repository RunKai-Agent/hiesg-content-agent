/**
 * Fast, reference-only draft composer for the 192-item ESG template.
 *
 * This module deliberately has no database, model or network dependency. A
 * route can assemble `knowledge` once and pass it here for every item. The
 * result is suitable for a quick-fill draft, while the metadata keeps peer
 * and standard material distinguishable from company-provided facts.
 */

export const REFERENCE_DRAFT_VERSION = "reference-draft-composer-v1";

export const SOURCE_CODES = Object.freeze({
  company: "C",
  peerIndustry: "P",
  adjacentIndustry: "A",
  standard: "S",
  modelSuggestion: "M",
});

export const SOURCE_LABELS = Object.freeze({
  C: "企业输入",
  P: "同行业公开报告参考",
  A: "相近行业参考",
  S: "标准/条款要求",
  M: "模板生成建议",
});

const SOURCE_ORDER = ["C", "P", "A", "S", "M"];
const MAX_TEXT = 1600;
const MAX_GUIDANCE = 900;
const MAX_REFERENCES = 8;

const DEFAULT_WRITING_RECIPE = Object.freeze([
  "conclusion",
  "management_actions",
  "data_scope",
  "continuous_improvement",
]);

// Approved training samples may guide structure, but their free text is never
// an input to this composer. These labels are the only bridge from a sample
// hint to the four paragraphs produced by genericSuggestion().
const APPROVED_NARRATIVE_LABELS = Object.freeze([
  "业务场景",
  "管理动作",
  "量化结果",
  "改进安排",
]);

const NARRATIVE_TO_RECIPE = Object.freeze({
  "业务场景": Object.freeze({ key: "conclusion", paragraphIndex: 0 }),
  "管理动作": Object.freeze({ key: "management_actions", paragraphIndex: 1 }),
  "量化结果": Object.freeze({ key: "data_scope", paragraphIndex: 2 }),
  "改进安排": Object.freeze({ key: "continuous_improvement", paragraphIndex: 3 }),
});

const STYLE_RECIPES = Object.freeze({
  compliance: Object.freeze({
    name: "合规审慎",
    lead: "先核对披露要求、适用边界和责任安排，再组织企业事实、数据口径与待核实事项。",
  }),
  strategy: Object.freeze({
    name: "战略价值",
    lead: "先说明本议题与业务定位、客户价值和长期能力的关系，再组织行动、指标与改进方向。",
  }),
  practice: Object.freeze({
    name: "专业服务实践",
    lead: "先呈现服务流程、项目动作和责任分工，再组织执行记录、数据口径与持续改进。",
  }),
});

const clean = (value, max = MAX_TEXT) => String(value ?? "")
  .replace(/[\u0000-\u001f]/gu, " ")
  .replace(/\s+/gu, " ")
  .trim()
  .slice(0, max);

const array = value => Array.isArray(value) ? value : [];
const firstNonEmpty = (...values) => values.map(value => clean(value, 500)).find(Boolean) || "";

function companyInfo(input = {}) {
  const value = input && typeof input === "object" ? input : {};
  return {
    name: firstNonEmpty(value.name, value.companyName, value.company_name),
    industry: firstNonEmpty(value.industry, value.industryName, value.industry_name) || "通用制造业",
    year: firstNonEmpty(value.year, value.reportYear, value.report_year),
    period: firstNonEmpty(value.period, value.reportPeriod, value.report_period) || "年度",
    profile: clean(value.profile || value.companyProfile || value.company_profile || value.description, 1800),
    business: clean(value.business || value.mainBusiness || value.main_business, 800),
    scope: clean(value.scope || value.reportScope || value.report_scope, 700),
    headquarters: clean(value.headquarters || value.address || value.headquartersAddress, 500),
  };
}

function normalizeItem(item = {}) {
  const value = item && typeof item === "object" ? item : {};
  return {
    id: firstNonEmpty(value.id, value.itemId, value.item_id),
    title: firstNonEmpty(value.item, value.itemTitle, value.item_title, value.title) || "未命名披露项",
    guidance: clean(value.guidance, MAX_GUIDANCE),
    l1: clean(value.l1 || value.section, 120),
    l2: clean(value.l2 || value.subsection, 120),
    tableTemplate: array(value.tableTemplate || value.table_template || value.tableRows),
    templates: array(value.templates),
  };
}

function normalizeKnowledge(input = {}) {
  const value = input && typeof input === "object" ? input : {};
  const pdf = value.pdfReference || value.pdf_reference || {};
  const pages = [
    ...array(value.peerPages || value.peer_pages || pdf.peerPages || pdf.results),
    ...array(value.adjacentPages || value.adjacent_pages || pdf.adjacentPages),
  ]
    .map(row => ({
      ...row,
      source_code: clean(row?.source_code || row?.sourceCode, 8).toUpperCase(),
      snippet: clean(row?.snippet || row?.text || row?.excerpt, 520),
      company_name: firstNonEmpty(row?.company_name, row?.companyName, row?.report_company),
      page_no: Number.isInteger(Number(row?.page_no ?? row?.pageNo)) ? Number(row.page_no ?? row.pageNo) : null,
      report_source_id: firstNonEmpty(row?.report_source_id, row?.reportSourceId, row?.source_id),
      industry: firstNonEmpty(row?.industry, row?.matched_industry),
    }))
    .filter(row => row.snippet || row.company_name);
  const peerPages = pages.filter(row => row.source_code !== "A" && row.reference_stage !== "adjacent_industry");
  const adjacentPages = pages.filter(row => row.source_code === "A" || row.reference_stage === "adjacent_industry");
  const standards = array(value.standardRefs || value.standard_refs || value.clauses)
    .map(row => ({
      ...row,
      standard_id: firstNonEmpty(row?.standard_id, row?.standardId, row?.source_record_id),
      clause_id: firstNonEmpty(row?.clause_id, row?.clauseId),
      title: firstNonEmpty(row?.title, row?.name, row?.standard_name),
      clause_text: clean(row?.clause_text || row?.text || row?.excerpt, 700),
    }))
    .filter(row => row.title || row.clause_text || row.standard_id);
  const patterns = array(value.industryPatterns || value.industry_patterns || value.patterns)
    .map(row => ({
      ...row,
      expression_pattern: clean(row?.expression_pattern || row?.expressionPattern || row?.text, 900),
      industry_name: firstNonEmpty(row?.industry_name, row?.industryName, row?.industry),
      preferred_kpis: array(row?.preferred_kpis || row?.preferredKpis).map(entry => clean(entry, 120)).filter(Boolean).slice(0, 8),
    }))
    .filter(row => row.expression_pattern);
  const modelSuggestions = array(value.modelSuggestions || value.model_suggestions || value.suggestions)
    .map(row => clean(typeof row === "string" ? row : row?.text || row?.suggestion, 700))
    .filter(Boolean);
  return { peerPages, adjacentPages, standards, patterns, modelSuggestions };
}

function templateHint(item) {
  const rows = item.tableTemplate
    .map(row => firstNonEmpty(row?.metric, row?.indicator, row?.name, row?.label))
    .filter(Boolean)
    .slice(0, 12);
  if (rows.length) return rows;
  const template = item.templates.find(row => row && typeof row === "object" && (row.text || row.note));
  const text = clean(template?.text || template?.note, 600);
  return text ? [text] : [];
}

function missingFields(item, company) {
  const fields = [];
  const rows = item.tableTemplate.map(row => firstNonEmpty(row?.metric, row?.indicator, row?.name, row?.label)).filter(Boolean);
  fields.push(...rows);
  if (/公司信息|基本情况/iu.test(item.title)) {
    fields.push("法定全称", "统一社会信用代码", "总部地址", "主要运营地", "员工人数", "营业收入", "资产总额");
  }
  if (/数据表|指标|排放|能源|水|废弃物|培训|安全|研发|专利|捐赠|志愿/iu.test(item.title)) {
    fields.push("统计边界", "统计期间", "计量单位", "数据来源与复核人");
  }
  if (!company.profile) fields.push("企业业务简介和报告范围");
  return [...new Set(fields)].slice(0, 14);
}

function dataFieldText(hints) {
  return [...new Set([
    ...hints.slice(0, 8),
    "统计期间",
    "组织边界",
    "计量单位",
    "数据来源与复核责任",
  ])].filter(Boolean).join("、");
}

function integerHint(value, minimum, maximum) {
  if (!Number.isInteger(value)) return null;
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Convert the approved-reference envelope into a structure-only recipe.
 *
 * Deliberately do not inspect any sample text, prompt, company, source or
 * numeric result. A malformed/empty envelope returns null so the caller can
 * retain the original composer output byte-for-byte.
 */
function approvedStructureHint(referenceContext) {
  try {
    if (!referenceContext || typeof referenceContext !== "object" || referenceContext.enabled !== true) return null;
    if (!Array.isArray(referenceContext.references) || !referenceContext.references.length) return null;

    const narrativeOrder = [];
    const paragraphCounts = [];
    const tableCounts = [];
    let usableReferenceCount = 0;
    for (const reference of referenceContext.references.slice(0, 3)) {
      const hint = reference && typeof reference === "object" ? reference.hint : null;
      if (!hint || typeof hint !== "object") continue;
      const paragraphCount = integerHint(hint.paragraph_count, 1, 8);
      const tableCount = integerHint(hint.table_count, 0, 4);
      const order = Array.isArray(hint.narrative_order)
        ? hint.narrative_order.filter(value => APPROVED_NARRATIVE_LABELS.includes(value))
        : [];
      if (paragraphCount !== null) paragraphCounts.push(paragraphCount);
      if (tableCount !== null) tableCounts.push(tableCount);
      if (order.length) {
        usableReferenceCount += 1;
        for (const label of order) {
          if (!narrativeOrder.includes(label)) narrativeOrder.push(label);
        }
      }
    }
    // One isolated or unknown label is not enough to alter the established
    // draft. Requiring two labels prevents accidental partial reordering.
    if (usableReferenceCount === 0 || narrativeOrder.length < 2) return null;

    const orderedRecipe = [];
    for (const label of narrativeOrder) {
      const recipe = NARRATIVE_TO_RECIPE[label];
      if (recipe && !orderedRecipe.includes(recipe.key)) orderedRecipe.push(recipe.key);
    }
    for (const key of DEFAULT_WRITING_RECIPE) {
      if (!orderedRecipe.includes(key)) orderedRecipe.push(key);
    }
    if (orderedRecipe.length !== DEFAULT_WRITING_RECIPE.length) return null;

    return {
      narrativeOrder,
      recipe: orderedRecipe,
      paragraphCount: paragraphCounts.length ? Math.max(...paragraphCounts) : null,
      tableCount: tableCounts.length ? Math.max(...tableCounts) : null,
      referenceCount: usableReferenceCount,
    };
  } catch {
    return null;
  }
}

function reorderSuggestionParagraphs(paragraphs, structureHint) {
  if (!structureHint?.recipe?.length) return paragraphs;
  const paragraphByKey = new Map(DEFAULT_WRITING_RECIPE.map((key, index) => [key, paragraphs[index]]));
  return structureHint.recipe.map(key => paragraphByKey.get(key)).filter(Boolean);
}

function genericSuggestion(item, company, knowledge, hints) {
  const subject = company.name ? `${company.name}（以下简称“公司”）` : "公司";
  const industry = company.industry;
  const period = company.year ? `${company.year}年${company.period}` : `报告期（${company.period}）`;
  const profile = company.profile || company.business;
  const fields = dataFieldText(hints);
  const isGovernance = /治理|ESG治理|监督|董事会|机构|报告机制|决策|内部控制|风险管理/iu.test(item.title);
  if (/公司信息|基本情况/iu.test(item.title)) {
    return [
      `${subject}围绕${industry}开展经营活动，报告期为${period}，本项披露应以企业主体、业务范围和运营边界为主线组织。`,
      "本项重点交代法定全称、主营业务、主要运营地、组织形式和报告边界；业务介绍只保留与本项直接相关的内容，不在后续披露项中重复铺陈。",
      "本项建议统一记录法定全称、组织形式、总部及主要运营地、员工人数、营业收入和资产总额等字段；具体数值、期间、单位和统计边界待企业资料确认。",
      "后续如发生组织架构、业务范围或报告边界变化，应在报告编制说明和数据附注中说明变化原因及其影响。",
    ].join("\n\n");
  }
  if (/重要性|利益相关方|尽职调查/iu.test(item.title)) {
    return [
      `${subject}结合${industry}业务特征、价值链环节、监管要求及利益相关方关注事项，识别与“${item.title}”相关的实际或潜在影响、风险和机遇，并按影响重要性与财务重要性组织评估。`,
      "评估过程应形成议题清单、利益相关方沟通记录、尽职调查底稿和管理层审议记录，说明识别范围、评价方法、排序标准及回应措施。",
      "建议记录受影响利益相关方、议题数量、评分方法、评估参与范围、沟通频率和资源投入等字段；具体评分、数量、结论及变化原因待企业确认。",
      "后续应结合业务变化、法规更新、风险事件和沟通反馈定期复核重要性结论，并说明调整依据。",
    ].join("\n\n");
  }
  if (/气候|碳|温室气体/iu.test(item.title)) {
    return [
      `${subject}围绕${industry}经营活动识别气候相关物理风险、转型风险和发展机遇，结合资产、能源、供应链及产品服务等环节评估对经营和财务的潜在影响。`,
      "管理安排应覆盖治理、战略、风险管理、指标与目标四个层次，明确风险识别、情景分析、责任分工、减排措施和信息报告路径，并将重要结论纳入经营决策。",
      "建议至少记录风险或机遇类型、短期/中期/长期时间范围、受影响资产或业务、情景假设、财务影响、温室气体排放范围、基准年和目标值；本企业数据、边界及目标状态待核实。",
      "下一阶段应逐步完善 Scope 1、Scope 2 及适用的 Scope 3 排放核算、气候情景分析和目标进展跟踪，并在统计方法或边界变化时说明可比性影响。",
    ].join("\n\n");
  }
  if (/数据表|指标|统计|排放|能源|水资源|污染|废弃物|员工|培训|研发|专利|安全|捐赠|志愿/iu.test(item.title)) {
    return [
      `${subject}围绕“${item.title}”建立责任部门归集、业务部门初核、管理部门复核和报告编制统一披露的工作链条，确保指标与管理行动相互对应。`,
      "数据管理应保留原始台账、计算底稿、异常说明和复核记录；对未发生事项、零值、估算值或不适用项，应说明判断依据，避免将空白误解为零。",
      `本项建议至少记录${fields}；报告期数值、变化原因、计算方法及数据质量说明待结合企业台账、财务记录或业务系统确认。`,
      "后续应持续提升指标的覆盖范围、时间序列和组织边界一致性，必要时对重述、重分类或核算方法变更进行附注说明。",
    ].join("\n\n");
  }
  if (isGovernance) {
    return [
      `${subject}可按照“董事会监督、管理层统筹、职能部门执行”的治理链条组织“${item.title}”披露，明确监督机构、责任主体、信息报告频率和决策嵌入方式。`,
      "管理安排应围绕战略执行、目标设定、风险识别和进展监督建立留痕机制，将会议审议、责任分工、培训或考核记录纳入本项证据范围。",
      "建议记录责任机构及人员构成、报告频率、纳入决策的事项或案例、目标进展和复核记录等字段；具体机构名称、数量、频率和结论待企业确认。",
      "下一阶段应结合监管要求和业务变化定期复核治理职责、信息报告和监督结果，并在报告中说明改进措施及其执行情况。",
    ].join("\n\n");
  }
  const pattern = knowledge.patterns[0]?.expression_pattern;
  return [
    `${subject}结合${industry}行业管理实践，围绕“${item.title}”建立责任、制度、执行、监督和持续改进安排，按${period}形成管理记录。`,
    `${pattern ? `现有行业写法可用于完善管理链条：${pattern}` : "建议进一步明确制度名称、责任部门、执行记录和异常处理机制，并说明管理措施如何作用于本项风险或影响。"}`,
    `本项建议记录${fields}；企业专属数值、统计边界、变化原因和绩效结果待结合已确认资料补充。`,
    "后续应根据执行效果、利益相关方反馈和适用标准变化持续改进，并保留可回溯的制度、记录和复核证据。",
  ].join("\n\n");
}

function referenceLine(code, text) {
  const value = clean(text, MAX_TEXT);
  return value ? `[${code}] ${value}` : "";
}

// The quick plan may contain a fully written example from an earlier demo.
// Only carry that text into a new draft when its legal-entity name matches the
// current company; otherwise it would leak the previous customer's facts.
function compatibleTemplateContent(templateContent, company) {
  const value = clean(templateContent, MAX_TEXT);
  if (!value) return "";
  const legalNames = [...value.matchAll(/[\u4e00-\u9fffA-Za-z0-9·（）()]{2,80}(?:有限责任公司|股份有限公司|集团有限公司|集团公司|有限公司)/gu)]
    .map(match => match[0])
    .filter(name => !/^(?:公司|本公司|贵公司|企业)\s*/u.test(name));
  if (!legalNames.length) return value;
  const currentName = clean(company?.name, 240);
  if (!currentName) return "";
  return legalNames.every(name => currentName.includes(name) || name.includes(currentName)) ? value : "";
}

function pageReference(row, code) {
  const source = [row.company_name, row.page_no ? `原始 PDF 第${row.page_no}页` : "原始 PDF 页级索引", row.snippet].filter(Boolean).join("｜");
  return referenceLine(code, `${source}（仅作参考，不代表本企业事实）`);
}

function standardReference(row) {
  const source = [row.title || row.standard_id, row.clause_id, row.clause_text].filter(Boolean).join("｜");
  return referenceLine("S", `${source}（用于确定披露结构和要求，不代表本企业已执行）`);
}

function sourceCodesFor({ company, knowledge }) {
  const codes = [];
  if (company.name || company.profile || company.business) codes.push("C");
  if (knowledge.peerPages.length) codes.push("P");
  if (knowledge.adjacentPages.length) codes.push("A");
  if (knowledge.standards.length) codes.push("S");
  codes.push("M");
  return SOURCE_ORDER.filter(code => codes.includes(code));
}

function referencesFor(knowledge) {
  const references = [];
  for (const row of knowledge.peerPages.slice(0, 3)) references.push({ code: "P", label: SOURCE_LABELS.P, report_source_id: row.report_source_id || null, company_name: row.company_name || null, page_no: row.page_no, industry: row.industry || null, excerpt: row.snippet || "" });
  for (const row of knowledge.adjacentPages.slice(0, 2)) references.push({ code: "A", label: SOURCE_LABELS.A, report_source_id: row.report_source_id || null, company_name: row.company_name || null, page_no: row.page_no, industry: row.industry || null, excerpt: row.snippet || "" });
  for (const row of knowledge.standards.slice(0, 3)) references.push({ code: "S", label: SOURCE_LABELS.S, standard_id: row.standard_id || null, clause_id: row.clause_id || null, title: row.title || null, excerpt: row.clause_text || "" });
  return references.slice(0, MAX_REFERENCES);
}

/**
 * Compose one reference-only draft. `knowledge` accepts the shape returned by
 * retrieveKnowledgeContext as well as the smaller `{ peerPages, standards }`
 * shape used by tests and offline callers.
 */
export function composeReferenceDraft({ item = {}, company = {}, knowledge = {}, templateContent = "", existingContent = "", styleCode = "", approvedTrainingReference = null } = {}) {
  const normalizedItem = normalizeItem(item);
  const normalizedCompany = companyInfo(company);
  const normalizedKnowledge = normalizeKnowledge(knowledge);
  const hints = templateHint(normalizedItem);
  const sources = sourceCodesFor({ company: normalizedCompany, knowledge: normalizedKnowledge });
  const style = STYLE_RECIPES[String(styleCode || "").trim().toLowerCase()] || null;
  const approvedStructure = approvedStructureHint(approvedTrainingReference);
  const lines = [];
  lines.push(`【${normalizedItem.title}｜快速参考底稿】`);
  if (style) lines.push(`叙事方式：${style.name}。${style.lead}`);
  lines.push(`填报对象：${normalizedCompany.name || "待填写企业"}　行业：${normalizedCompany.industry}　期间：${normalizedCompany.year ? `${normalizedCompany.year}年${normalizedCompany.period}` : normalizedCompany.period}`);
  if (normalizedItem.l1 || normalizedItem.l2) lines.push(`报告位置：${[normalizedItem.l1, normalizedItem.l2].filter(Boolean).join(" / ")}`);
  if (normalizedCompany.profile) lines.push(referenceLine("C", `企业资料摘要：${normalizedCompany.profile}`));
  lines.push(referenceLine(normalizedKnowledge.standards.length ? "S" : "M", normalizedItem.guidance ? `模板披露要求：${normalizedItem.guidance}` : "按适用 ESG 披露标准组织本项内容，并补充统计口径、责任主体和证据来源。"));
  for (const row of normalizedKnowledge.peerPages.slice(0, 2)) lines.push(pageReference(row, "P"));
  for (const row of normalizedKnowledge.adjacentPages.slice(0, 1)) lines.push(pageReference(row, "A"));
  for (const row of normalizedKnowledge.standards.slice(0, 2)) lines.push(standardReference(row));
  const safeTemplateContent = compatibleTemplateContent(templateContent, normalizedCompany);
  if (safeTemplateContent) lines.push(referenceLine("M", `模板写作参考：${safeTemplateContent}`));
  for (const suggestion of normalizedKnowledge.modelSuggestions.slice(0, 1)) lines.push(referenceLine("M", `补充建议：${suggestion}`));
  const genericParagraphs = genericSuggestion(normalizedItem, normalizedCompany, normalizedKnowledge, hints)
    .split(/\n{2,}/u)
    .map(value => value.trim())
    .filter(Boolean);
  for (const paragraph of reorderSuggestionParagraphs(genericParagraphs, approvedStructure)) {
    lines.push(referenceLine("M", paragraph));
  }
  if (hints.length) lines.push(`建议填报字段：${hints.join("、")}。`);
  const pending = missingFields(normalizedItem, normalizedCompany);
  if (pending.length) lines.push(`待企业确认：${pending.join("、")}。`);
  if (existingContent) lines.push(`现有正文保留提示：已存在正文，快速填报时应优先人工比较后再替换。`);
  lines.push("参考稿说明：本底稿用于快速形成可阅读初稿；[P]/[A]/[S]/[M] 内容均为同行、相近行业、标准或模板参考，涉及企业事实、数值、认证、处罚、目标和结论的内容须以企业资料复核后再发布。");
  const content = lines.filter(Boolean).join("\n\n");
  const sourceCodes = sources;
  return {
    draftVersion: REFERENCE_DRAFT_VERSION,
    styleCode: styleCode || null,
    style_code: styleCode || null,
    styleName: style?.name || null,
    style_name: style?.name || null,
    itemId: normalizedItem.id,
    itemTitle: normalizedItem.title,
    item_id: normalizedItem.id,
    item_title: normalizedItem.title,
    content,
    sourceCodes,
    source_codes: sourceCodes,
    sourceLabels: sourceCodes.map(code => SOURCE_LABELS[code]),
    references: referencesFor(normalizedKnowledge),
    dataStatus: "reference_only",
    data_status: "reference_only",
    reviewStatus: "pending_review",
    review_status: "pending_review",
    needsReview: true,
    usableForTraining: false,
    usable_for_training: false,
    productionSftEligible: false,
    production_sft_eligible: false,
    pendingFields: pending,
    pending_fields: pending,
    contextStats: {
      peerPages: normalizedKnowledge.peerPages.length,
      adjacentPages: normalizedKnowledge.adjacentPages.length,
      standards: normalizedKnowledge.standards.length,
      patterns: normalizedKnowledge.patterns.length,
    },
    writingRecipe: approvedStructure?.recipe || DEFAULT_WRITING_RECIPE,
    ...(approvedStructure ? {
      writingRecipeMeta: {
        schema: "approved-structure-hint-v1",
        referenceCount: approvedStructure.referenceCount,
        paragraphCount: approvedStructure.paragraphCount,
        tableCount: approvedStructure.tableCount,
        narrativeOrder: approvedStructure.narrativeOrder,
      },
    } : {}),
    dataRequirements: [...new Set([
      ...hints,
      "统计期间",
      "组织边界",
      "计量单位",
      "数据来源与复核责任",
    ])].slice(0, 18),
  };
}

function contextForItem(contextByItem, item) {
  if (contextByItem instanceof Map) return contextByItem.get(String(item.id)) || contextByItem.get(item.item) || {};
  const value = contextByItem && typeof contextByItem === "object" ? contextByItem : {};
  return value[String(item.id)] || value[item.item] || {};
}

/**
 * Compose the complete current template in memory. The function is pure from
 * the caller's perspective and does not write to a report or database.
 */
export function composeFullReferenceDraft({ items = [], company = {}, contextByItem = {}, defaultContext = {}, templateContentByItem = {}, existingContentByItem = {}, styleCode = "" } = {}) {
  const sourceItems = array(items);
  if (!sourceItems.length) throw new Error("整本参考底稿至少需要一个模板披露项");
  const drafts = sourceItems.map(item => {
    const id = String(item?.id ?? item?.itemId ?? "");
    const context = { ...defaultContext, ...contextForItem(contextByItem, item) };
    const templateContent = templateContentByItem instanceof Map
      ? templateContentByItem.get(id) || templateContentByItem.get(item.item) || ""
      : templateContentByItem?.[id] || templateContentByItem?.[item.item] || "";
    const existingContent = existingContentByItem instanceof Map
      ? existingContentByItem.get(id) || existingContentByItem.get(item.item) || ""
      : existingContentByItem?.[id] || existingContentByItem?.[item.item] || "";
    return composeReferenceDraft({ item, company, knowledge: context, templateContent, existingContent, styleCode });
  });
  const sourceCounts = Object.fromEntries(SOURCE_ORDER.map(code => [code, drafts.filter(draft => draft.sourceCodes.includes(code)).length]));
  return {
    draftVersion: REFERENCE_DRAFT_VERSION,
    draft_version: REFERENCE_DRAFT_VERSION,
    company: companyInfo(company),
    itemCount: drafts.length,
    item_count: drafts.length,
    drafts,
    summary: {
      itemCount: drafts.length,
      item_count: drafts.length,
      sourceCounts,
      source_counts: sourceCounts,
      pendingReviewCount: drafts.filter(draft => draft.needsReview).length,
      pending_review_count: drafts.filter(draft => draft.needsReview).length,
      referenceOnlyCount: drafts.filter(draft => draft.dataStatus === "reference_only").length,
      reference_only_count: drafts.filter(draft => draft.dataStatus === "reference_only").length,
      usableForTrainingCount: drafts.filter(draft => draft.usableForTraining).length,
      usable_for_training_count: drafts.filter(draft => draft.usableForTraining).length,
      status: "reference_draft_ready",
    },
  };
}

export default { composeReferenceDraft, composeFullReferenceDraft, REFERENCE_DRAFT_VERSION, SOURCE_CODES, SOURCE_LABELS };
