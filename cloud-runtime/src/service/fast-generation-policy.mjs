const text = (value, limit = 20000) => String(value ?? "").replace(/\r\n?/gu, "\n").trim().slice(0, limit);

const TABLE_SIGNAL = /(?:数据表|统计表|定量披露|数量|总量|强度|比例|比率|覆盖率|发生率|排放量|消耗量|用水量|能源利用|员工结构|培训时长|金额|人次)/u;
const COMPLEX_SIGNAL = /(?:双重重要性|重要性分析|气候相关|情景分析|风险和机遇|风险与机遇|现金流|融资渠道|资本成本|财务影响|韧性|战略影响|价值链|范围[一二三123]|温室气体)/u;
const INTERNAL_REFERENCE_SIGNAL = /(?:\{\{\s*cite\s*:|\[[PASM]\]|参考稿.{0,10}(?:复核|核实)|同业(?:原始|公开|报告|案例|参考)|(?<!不)同行(?:企业|业|报告|案例)|相近行业参考|模型建议|标准\/企业案例参照|内部来源说明|训练提示)/iu;
const PLACEHOLDER_SIGNAL = /(?:【\s*(?:待补充|待确认|待核实|待核验|请填写)[^】]*】|_{3,}|____年)/u;
const CONSERVATIVE_VOID_SIGNAL = /(?:暂未|尚未|暂无|待补充|待核实|待确认|正在完善|未单独列示|未取得可直接写入|无新增事实|无独立统计表)/u;
const BOILERPLATE_OPENING = /^(?:[　\s]{0,2})(?:本公司|公司|报告期内，公司)作为[^。；]{4,80}[，,]/u;
const DATA_WITH_UNIT = /(?:\d+(?:\.\d+)?\s*(?:%|％|人|人次|小时|天|次|项|件|元|万元|亿元|吨|千克|兆瓦时|千瓦时|立方米|吨二氧化碳当量|tCO2e|平方米))/iu;
const SERVICE_INDUSTRY_SIGNAL = /(?:管理咨询|专业服务|咨询服务|会计|审计|法律服务|人力资源服务|软件服务|信息服务|商务服务)/u;
const MANUFACTURING_SCENE_SIGNAL = /(?:生产车间|生产线|生产设备|生产基地|工厂|产线|工艺流程|制造业|制造加工|零部件加工|模具|门窗制造|门窗安装|建筑用金属配件|排污许可|污染防治设施|废水排放|废气排放|危险废物转移联单|危废联单|锅炉|烟气|厂界噪声)/u;
const SERVICE_SCENE_SIGNAL = /(?:办公|员工|差旅|咨询项目|客户沟通|客户现场|资料处理|信息设备|采购|供应商|项目交付|研究分析|报告编制)/gu;

const PLAN_BY_TYPE = Object.freeze({
  factual: Object.freeze({ type: "factual", label: "事实说明类", maxTokens: 780, minimumLength: 280, maximumLength: 650, targetLength: "正文300—600字", timeoutMs: 18000 }),
  table: Object.freeze({ type: "table", label: "数据表类", maxTokens: 1100, minimumLength: 280, maximumLength: 650, targetLength: "正文300—600字，Markdown统计表另计", timeoutMs: 28000 }),
  complex: Object.freeze({ type: "complex", label: "复杂分析类", maxTokens: 900, minimumLength: 280, maximumLength: 650, targetLength: "正文300—600字", timeoutMs: 35000 }),
});

export function classifyDisclosureItem({ itemTitle = "", guidance = "", tableRows = [], metricDictionary = [] } = {}) {
  const source = `${text(itemTitle, 1200)}\n${text(guidance, 5000)}`;
  if (COMPLEX_SIGNAL.test(source)) return "complex";
  if ((Array.isArray(tableRows) && tableRows.length) || (Array.isArray(metricDictionary) && metricDictionary.length) || TABLE_SIGNAL.test(source)) return "table";
  return "factual";
}

export function buildFastGenerationPlan(input = {}) {
  const type = classifyDisclosureItem(input);
  const base = PLAN_BY_TYPE[type];
  const businessActivities = Array.isArray(input.businessActivities)
    ? input.businessActivities.map(value => text(value, 240)).filter(Boolean).join("、")
    : text(input.businessActivities, 800);
  const industryProfile = text([input.industry, businessActivities].filter(Boolean).join("；"), 1200);
  return {
    ...base,
    industryProfile,
    companyProfile: text(input.companyProfile, 2200),
    serviceIndustry: SERVICE_INDUSTRY_SIGNAL.test(industryProfile) || SERVICE_INDUSTRY_SIGNAL.test(text(input.companyProfile, 2200)),
    requiresServiceScenario: !/(?:公司信息|报告编制说明|报告范围|报告期间|联系我们)/u.test(`${input.itemTitle || ""}${input.guidance || ""}`),
    reasoningEffort: "low",
    temperature: type === "complex" ? 0.45 : 0.35,
    requiresData: type === "table",
    autoRepairEligible: true,
    contextLimits: {
      clauses: 3200,
      patterns: 3600,
      facts: 4200,
      evidence: 4200,
      pdfPages: type === "complex" ? 3800 : 2400,
      reportSources: 4800,
      history: 1600,
      existingContent: 5000,
    },
  };
}

function keywordsFrom(value) {
  return [...new Set(text(value, 2000)
    .replace(/[【】（）()、，。；：:／/\-—_]/gu, " ")
    .split(/\s+/u)
    .map(word => word.trim())
    .filter(word => word.length >= 2 && word.length <= 16))]
    .slice(0, 24);
}

export function selectRelevantContext(value, { itemTitle = "", guidance = "", limit = 4000 } = {}) {
  // Scan the complete extracted context first (within a generous hard cap),
  // otherwise a relevant metric near the end of a long upload can be lost
  // before relevance scoring begins.
  const source = text(value, Math.max(limit * 24, 80000));
  if (source.length <= limit) return source;
  const keywords = keywordsFrom(`${itemTitle} ${guidance}`);
  const chunks = source.split(/\n+/u).map((line, index) => {
    const normalized = line.trim();
    const score = keywords.reduce((total, keyword) => total + (normalized.includes(keyword) ? 3 : 0), 0)
      + (DATA_WITH_UNIT.test(normalized) ? 2 : 0)
      + (/来源|页码|指标|制度|数据|报告期/u.test(normalized) ? 1 : 0);
    return { line: normalized, index, score };
  }).filter(row => row.line);
  const chosen = chunks
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, 28)
    .map(row => row.line)
    .join("\n");
  return text(chosen || source, limit);
}

export function sanitizeIndustryReferenceContext(value, { serviceIndustry = false, limit = 4000 } = {}) {
  const source = text(value, Math.max(limit * 24, 80000));
  if (!serviceIndustry || !source) return text(source, limit);
  const safeLines = source
    .split(/\n+/u)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(line => !hasPositiveManufacturingScene(line));
  return text(safeLines.join("\n") || "（已过滤与当前专业服务业务不匹配的外部制造业场景）", limit);
}

export function compactGenerationContext(context = {}, plan = buildFastGenerationPlan()) {
  const selector = (value, key) => selectRelevantContext(value, {
    itemTitle: context.itemTitle,
    guidance: context.guidance,
    limit: plan.contextLimits[key],
  });
  return {
    clauses: selector(context.clauses, "clauses"),
    patterns: selector(sanitizeIndustryReferenceContext(context.patterns, { serviceIndustry: plan.serviceIndustry, limit: plan.contextLimits.patterns * 24 }), "patterns"),
    facts: selector(context.facts, "facts"),
    evidence: selector(context.evidence, "evidence"),
    pdfPages: selector(sanitizeIndustryReferenceContext(context.pdfPages, { serviceIndustry: plan.serviceIndustry, limit: plan.contextLimits.pdfPages * 24 }), "pdfPages"),
    reportSources: selector(context.reportSources, "reportSources"),
    history: text(context.history, plan.contextLimits.history),
    existingContent: text(context.existingContent, plan.contextLimits.existingContent),
  };
}

function countMatches(value, pattern) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return [...value.matchAll(new RegExp(pattern.source, flags))].length;
}

function hasPositiveManufacturingScene(value) {
  const source = text(value);
  for (const match of source.matchAll(new RegExp(MANUFACTURING_SCENE_SIGNAL.source, "gu"))) {
    const sentenceStart = Math.max(source.lastIndexOf("。", match.index), source.lastIndexOf("；", match.index), source.lastIndexOf("\n", match.index)) + 1;
    const prefix = source.slice(sentenceStart, match.index);
    if (/(?:不拥有|不含|不设|不涉及|不纳入|不包括|不属于|客户的|客户生产经营)/u.test(prefix)) continue;
    return true;
  }
  return false;
}

export function countProseCharacters(value) {
  return text(value)
    .split("\n")
    .filter(line => !/^\s*\|.*\|\s*$/u.test(line))
    .join("")
    .replace(/\s+/gu, "")
    .length;
}

export function assessGeneratedDraft(value, plan = PLAN_BY_TYPE.factual) {
  const content = text(value);
  const proseLength = countProseCharacters(content);
  const issues = [];
  const add = (code, severity, message) => issues.push({ code, severity, message });
  if (proseLength < Number(plan.minimumLength || 280)) add("content_too_short", "error", `正文约${proseLength}字，未达到300字左右的完整度要求。`);
  if (proseLength > Number(plan.maximumLength || 650)) add("content_too_long", "error", `正文约${proseLength}字，超过600字左右的审批阅读目标。`);
  if (PLACEHOLDER_SIGNAL.test(content)) add("visible_placeholder", "error", "正文仍含待补充、空年份或占位符。 ");
  if (CONSERVATIVE_VOID_SIGNAL.test(content)) add("conservative_void_language", "error", "正文以‘暂未、尚未、待补充、正在完善’等缺省句代替实质披露。 ");
  if (INTERNAL_REFERENCE_SIGNAL.test(content)) add("internal_reference_visible", "error", "正文暴露了同行、模型建议、训练或内部参考说明。 ");
  if (BOILERPLATE_OPENING.test(content)) add("boilerplate_opening", "warning", "正文使用了“公司作为……”式模板化开头。 ");
  if (countMatches(content, /在[^。；，,]{1,18}方面/gu) >= 2) add("repeated_aspect_phrase", "warning", "正文重复使用“在……方面”的模板化表达。 ");
  if (plan.serviceIndustry && hasPositiveManufacturingScene(content)) add("industry_scenario_mismatch", "error", "专业服务企业正文出现生产制造、排污许可或工业污染治理场景，业务适配性不足。 ");
  if (plan.serviceIndustry && plan.requiresServiceScenario && countMatches(content, SERVICE_SCENE_SIGNAL) < 2) add("service_business_scene_missing", "error", "专业服务企业正文没有形成至少两个与办公运营、客户服务或咨询交付直接相关的业务场景。 ");
  if (plan.companyProfile && text(plan.companyProfile, 2200).length >= 60) {
    const profile = text(plan.companyProfile, 2200).replace(/\s+/gu, "").slice(0, 360);
    const normalizedContent = content.replace(/\s+/gu, "");
    const first = normalizedContent.indexOf(profile);
    const second = first >= 0 ? normalizedContent.indexOf(profile, first + profile.length) : -1;
    if (first >= 0 && second >= 0) add("repeated_enterprise_profile", "error", "企业画像在正文中被逐字重复，内容需要压缩并改为披露项针对性表述。 ");
  }
  if (plan.requiresData && !DATA_WITH_UNIT.test(content) && !/^\|.+\|$/mu.test(content)) add("quantitative_content_missing", "error", "定量披露项未在正文或表格中出现带单位的候选数值。 ");
  if (/启明星辰|中远海科|其他企业|某公司/u.test(content)) add("foreign_company_name", "error", "正文疑似出现固定案例或其他企业名称。 ");
  const errorCount = issues.filter(issue => issue.severity === "error").length;
  const warningCount = issues.length - errorCount;
  const score = Math.max(0, 100 - errorCount * 22 - warningCount * 8);
  const hasTemplatePhraseWarning = issues.some(issue => issue.code === "repeated_aspect_phrase" || issue.code === "boilerplate_opening");
  return { status: errorCount ? "failed" : warningCount ? "needs_revision" : "passed", score, proseLength, issues, shouldRepair: errorCount > 0 || warningCount >= 2 || hasTemplatePhraseWarning };
}

export function buildRepairInstruction({ content = "", assessment = {}, plan = PLAN_BY_TYPE.factual, companyName = "", itemTitle = "", facts = "", table = "" } = {}) {
  const issueText = (assessment.issues || []).map((issue, index) => `${index + 1}. ${issue.message}`).join("\n") || "1. 删除模板化表达并提高内容针对性。";
  const businessScenario = plan.serviceIndustry
    ? "当前企业画像包含专业服务或咨询类活动，优先使用办公运营、员工活动、差旅、信息设备、采购供应商、客户沟通、资料处理和项目交付场景。"
    : "当前企业不按专业服务预设处理，只能使用当前行业、主要业务活动和组织边界中能够支持的场景。";
  return `请只修正下面这份ESG审批候选正文，不解释修改过程。\n披露项：${text(itemTitle, 1000)}\n当前企业：${text(companyName, 300)}\n企业业务画像：${text(plan.industryProfile, 1200) || "以当前报告资料为准"}\n任务类型：${plan.label || plan.type}\n篇幅要求：${plan.targetLength || "正文300—600字"}\n必须修正：\n${issueText}\n\n可使用的本企业事实或审批候选数据：\n${text(facts, 3200) || "未提供额外企业事实"}\n\n当前统计表：\n${text(table, 2200) || "未提供独立统计表"}\n\n原正文：\n${text(content, 10000)}\n\n重写方法：即使没有可核验数值，也必须围绕本披露项写出有业务含义的完整事实链，依次交代业务场景、责任主体、执行流程、控制动作、记录与复核、结果用途；根据披露项本身选择真正相关的环节，不要机械照抄六个标签。企业画像只能作为背景，正文不得逐字重复企业画像，也不要把企业简介当成每个披露项的固定开头。删去“在……方面”式分段起手句，不按治理、制度、执行、成效套用固定段落，改由责任主体、业务动作、流程节点或指标结果自然引出内容。事件类项目应写识别、分级、上报、处置、调查、整改和复盘机制，不得凭空宣称零事件；指标类项目应写统计对象、指标定义、数据来源、归集频率、复核责任和管理用途，不得把同行数值改写为本企业实绩。${businessScenario}\n\n输出要求：只输出修正后的正式正文；正文压缩到300—600字，统计表不计入正文篇幅；优先保留最能回答披露要求的企业事实、数据、动作和结果，删除重复背景、同义反复和泛化总结；不得使用“暂未、尚未、待补充、待核实、正在完善”等缺省句式；不得出现同行名称、案例来源、标准依据、训练提示、空年份或审批动作；保留原文已有的可靠数据和口径；不得虚构具体数值、认证、处罚、事故或已经实现的结果；不得新增与当前披露项无关的内容。`;
}

export function formatReviewDraft(value) {
  const lines = text(value).split(/\n+/u).map(line => line.trim()).filter(Boolean);
  return lines.map(line => {
    if (/^(?:\|.*\||[-*+]\s|\d+[.、]\s*|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])/.test(line)) return line;
    return `　　${line.replace(/^[　\s]+/u, "")}`;
  }).join("\n");
}

export const FAST_GENERATION_POLICY_VERSION = "fast-generation-policy-v2";
