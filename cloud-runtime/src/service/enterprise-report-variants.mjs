const ENTERPRISE_REPORT_VARIANTS_SCHEMA_VERSION = "enterprise-report-variants.v1";

export const COMPANY_KEY = "jinyan-yuce-management-consulting";
export const DISCLOSURE_ITEM_COUNT = 192;

export const LEGAL_NAME_STATUS = Object.freeze({
  PENDING_CONFIRMATION: "pending_confirmation",
  VERIFIED: "verified",
});

export const SOURCE_CATEGORIES = Object.freeze([
  "enterprise_profile",
  "company_fact",
  "evidence",
  "standard_requirement",
  "peer_reference",
  "model_suggestion",
]);

const deepClone = (value) => {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
};

const deepFreeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
};

const stableSerialize = (value) => JSON.stringify(value);

export const SOURCE_NOTE_CONTRACT = deepFreeze({
  enterprise_profile: {
    category: "enterprise_profile",
    required_fields: ["source_locator", "note", "verification_status"],
    note_guidance: "说明主体名称、业务定位或组织属性来自哪份企业材料，并标注名称是否已确认。",
    allowed_verification_statuses: ["verified", "pending_confirmation"],
  },
  company_fact: {
    category: "company_fact",
    required_fields: ["source_locator", "note", "fact_key", "verification_status"],
    note_guidance: "说明该项公司事实的口径、期间、单位及原始材料位置；缺失时不得用同行数据冒充。",
    allowed_verification_statuses: ["verified", "pending", "not_available"],
  },
  evidence: {
    category: "evidence",
    required_fields: ["source_locator", "note", "evidence_id", "page_or_section", "verification_status"],
    note_guidance: "记录可复核的证据编号、页码或章节、摘录范围及与披露项的对应关系。",
    allowed_verification_statuses: ["verified", "pending", "not_available"],
  },
  standard_requirement: {
    category: "standard_requirement",
    required_fields: ["source_locator", "note", "standard_name", "clause_or_item"],
    note_guidance: "记录适用标准、条款或披露项及其来源位置；标准要求与公司事实必须分栏。",
    allowed_verification_statuses: ["applicable", "not_applicable", "pending_scope"],
  },
  peer_reference: {
    category: "peer_reference",
    required_fields: ["source_locator", "note", "peer_name_or_scope", "comparison_basis", "verification_status"],
    note_guidance: "明确同行样本、比较口径和用途；同行内容仅可作参考，不得直接写成公司事实。",
    allowed_verification_statuses: ["verified", "pending", "not_available"],
  },
  model_suggestion: {
    category: "model_suggestion",
    required_fields: ["source_locator", "note", "model_name", "prompt_or_basis", "generated_at", "human_review_status"],
    note_guidance: "标注模型生成依据、时间和人工审批状态；未经人工审批不得进入正式披露或训练正样本。",
    allowed_verification_statuses: ["pending_review", "approved", "rejected"],
  },
});

const STANDARDS = deepFreeze([
  {
    standard_code: "cn-sustainability-basic-trial",
    standard_name: "《企业可持续披露准则——基本准则（试行）》",
    source_category: "standard_requirement",
    application_note: "作为可持续信息披露的总体框架和通用披露边界。",
  },
  {
    standard_code: "cn-sustainability-climate-trial",
    standard_name: "《企业可持续披露准则第1号——气候（试行）》",
    source_category: "standard_requirement",
    application_note: "用于气候风险、机遇、治理、战略、指标与目标等披露结构。",
  },
  {
    standard_code: "csrc-listed-company-governance",
    standard_name: "中国证监会《上市公司治理准则》",
    source_category: "standard_requirement",
    application_note: "作为公司治理、董事会及可持续发展治理职责的上层监管参考。",
  },
  {
    standard_code: "sasac-csr-guide",
    standard_name: "国资委《中央企业社会责任报告编制指南》",
    source_category: "standard_requirement",
    application_note: "作为责任议题、利益相关方、社会价值和报告编制的参考框架。",
  },
  {
    standard_code: "tcfd",
    standard_name: "TCFD 气候相关财务信息披露框架",
    source_category: "standard_requirement",
    application_note: "用于气候治理、战略、风险管理、指标与目标四支柱映射。",
  },
  {
    standard_code: "ifrs-s1",
    standard_name: "IFRS S1《可持续相关财务信息披露一般要求》",
    source_category: "standard_requirement",
    application_note: "用于识别与企业价值相关的可持续风险和机遇及其财务信息连接。",
  },
  {
    standard_code: "ifrs-s2",
    standard_name: "IFRS S2《气候相关披露》",
    source_category: "standard_requirement",
    application_note: "用于气候相关风险和机遇的财务重要性披露参考。",
  },
  {
    standard_code: "gri",
    standard_name: "GRI《可持续发展报告标准》",
    source_category: "standard_requirement",
    application_note: "用于影响、利益相关方和议题指标的通用披露参考。",
  },
  {
    standard_code: "sasb",
    standard_name: "SASB《可持续会计准则》",
    source_category: "standard_requirement",
    application_note: "用于结合行业特征识别与投资者决策相关的可持续议题。",
  },
]);

const SOURCE_PDF_NAME = "北京金言玉策管理咨询有限公司-简介(1).pdf";
const SOURCE_PDF_SHA256 = "5ba41efd9c9fded439664bd3e9083fd071312c11e48c942f8b1ec80c054c7466";
const SOURCE_FACT_POLICY =
  "三种风格共用同一事实集：优先采用企业资料、PDF 已披露事实和可复核证据；缺失内容明确标注待补证；同行材料只能作为参考，不能替代公司事实；风格只能改变叙事结构，不得改变数值、事实或标准。";

const SHARED_VARIANT_FIELDS = Object.freeze([
  "company_key",
  "legal_name",
  "pdf_name_variant",
  "source_pdf_sha256",
  "legal_name_status",
  "source_pdf_name",
  "source_fact_policy",
  "disclosure_item_count",
  "standards",
  "source_note_contract",
]);

const ENTERPRISE_PROFILE = deepFreeze({
  schema_version: ENTERPRISE_REPORT_VARIANTS_SCHEMA_VERSION,
  company_key: COMPANY_KEY,
  legal_name: "北京市金言玉策管理咨询有限公司",
  pdf_name_variant: "北京金言玉策管理咨询有限公司",
  source_pdf_sha256: SOURCE_PDF_SHA256,
  legal_name_status: LEGAL_NAME_STATUS.VERIFIED,
  source_pdf_name: SOURCE_PDF_NAME,
  source_fact_policy: SOURCE_FACT_POLICY,
  disclosure_item_count: DISCLOSURE_ITEM_COUNT,
  standards: STANDARDS,
  source_note_contract: SOURCE_NOTE_CONTRACT,
  source_notes: [
    {
      category: "enterprise_profile",
      source_locator: "user_request",
      note: "用户指定报告主体为“北京市金言玉策管理咨询有限公司”。",
      verification_status: "verified",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p1-p3正文名称`,
      note: "PDF 正文中的“北京金言玉策管理咨询有限公司”与报告主体名称为同一企业，已按用户确认统一使用报告主体名称。",
      verification_status: "verified",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p3`,
      fact_key: "business_positioning",
      note: "企业自述为专业化管理咨询机构，聚焦 ESG 与企业可持续发展，以本土企业经营、监管政策及资本市场洞察构建解决方案式咨询服务；服务特色为系统化、标准化、实战化。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p4`,
      fact_key: "mission_and_vision",
      note: "企业自述使命是基于行业理解和市场洞察提升企业增长动能与核心竞争力，愿景是输出务实可落地的综合解决方案，提升客户 ESG 治理水平与可持续发展能力。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p5`,
      fact_key: "core_business",
      note: "PDF 将核心业务细分为 CSR/ESG 战略制定及体系搭建、ESG 金融赋能、CSR/ESG 报告辅导与全流程编制；报告服务包含数据归集指导、指标与报告框架、内容编制辅导、修订审核、排版优化和发布支持。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p6`,
      fact_key: "service_method",
      note: "项目方法包括启动前行业政策梳理、监管要求对标和同业实践研究，以及信息采集模板、尽职调查清单、风险诊断框架、行业对标数据库等工具；项目交付后提供年度政策同步、数据复盘和体系迭代跟进。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p7`,
      fact_key: "value_creation",
      note: "PDF 将价值创造归纳为品牌与市场竞争力、风险管理与长期价值、技术创新与效率提升、全球化视野与本土化实践，并自述具备诊断与规划、报告与披露、落地执行的全链条服务能力；碳足迹和供应链改造属于服务能力表述，不等于本企业已完成项目数量。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p8-p9`,
      fact_key: "industry_exchange",
      note: "PDF 列示 2023 年北京市企业管理创新与社会责任交流会、2024 年中国责任投资周专题研讨会及 2024—2026 年北京市企业管理创新与社会责任交流会，并自述长期开展社会责任优秀案例征集、梳理与整编；活动举办次数、参与人数和成果影响需另取证明。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p10-p11`,
      fact_key: "training_practice",
      note: "PDF 自述自 2024 年起与北京企业联合会、北京企业家协会联合开展 ESG 与高质量发展企业领导高级研修班，课程包括理论授课、标杆分享和实地研学；“每年多期”和“全国数百家优质企业”属于数量/频次宣传表述，未经证明不得写入正式指标。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p10#数量性表述`,
      fact_key: "training_participant_claim",
      note: "PDF 使用“汇聚全国数百家优质企业参与研学交流”的数量性表述，当前没有独立名单、签到或统计口径证明，只能作为待核实宣传信息。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p12-p16`,
      fact_key: "partner_and_activity_scope",
      note: "PDF 第 12—16 页列示多期活动中的参与企业、联合会/协会和参访交流场景；这些内容只能作为公开宣传材料列示的参与/研学范围，不得自动推导为客户数量、项目业绩、收入或合作合同。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p19`,
      fact_key: "outlook",
      note: "PDF 展望部分提出继续秉持专业、创新、共赢理念，深耕管理咨询，为企业可持续发展和绿色、低碳、高质量发展提供支持；属于企业愿景/展望，不是已完成绩效。",
      verification_status: "pending_confirmation",
    },
    {
      category: "enterprise_profile",
      source_locator: `pdf:${SOURCE_PDF_NAME}#p20`,
      fact_key: "contact_information",
      note: "PDF 第 20 页提供地址和联系方式，仅用于企业资料核验与联系，不自动进入 ESG 正文或训练样本。",
      verification_status: "pending_confirmation",
    },
  ],
});

const REPORT_VARIANTS = deepFreeze([
  {
    variant_id: `${COMPANY_KEY}:compliance`,
    style_code: "compliance",
    style_name: "ESG报告",
    style_label: "合规清晰",
    title_suggestion: "北京市金言玉策管理咨询有限公司2026年环境、社会与公司治理（ESG）报告",
    narrative_description: "同一套 ESG 披露要求下的合规清晰表达，突出责任、流程、指标和标准对应关系。",
    narrative_structure: [
      "编制说明与主体边界",
      "治理架构与责任机制",
      "重要性议题与风险机遇",
      "环境、社会、治理逐项披露",
      "标准索引、来源备注与待补证清单",
    ],
    style_boundary: "只调整章节顺序、解释密度和合规提示，不改变共享事实、数值和标准。",
    company_key: COMPANY_KEY,
    legal_name: ENTERPRISE_PROFILE.legal_name,
    pdf_name_variant: ENTERPRISE_PROFILE.pdf_name_variant,
    source_pdf_sha256: SOURCE_PDF_SHA256,
    legal_name_status: ENTERPRISE_PROFILE.legal_name_status,
    source_pdf_name: SOURCE_PDF_NAME,
    source_fact_policy: SOURCE_FACT_POLICY,
    disclosure_item_count: DISCLOSURE_ITEM_COUNT,
    standards: STANDARDS,
    source_note_contract: SOURCE_NOTE_CONTRACT,
  },
  {
    variant_id: `${COMPANY_KEY}:strategy`,
    style_code: "strategy",
    style_name: "ESG报告",
    style_label: "战略关联",
    title_suggestion: "北京市金言玉策管理咨询有限公司2026年环境、社会与公司治理（ESG）报告",
    narrative_description: "同一套 ESG 披露要求下的战略关联表达，突出 ESG 与业务定位、客户价值和长期能力的连接。",
    narrative_structure: [
      "公司定位与可持续发展愿景",
      "服务能力、客户价值与行业影响",
      "重要性议题对战略和风险的影响",
      "环境、社会、治理行动与目标",
      "战略指标、标准索引与证据说明",
    ],
    style_boundary: "只调整价值叙事和章节组织，不新增未经来源支持的业绩、客户或影响数据。",
    company_key: COMPANY_KEY,
    legal_name: ENTERPRISE_PROFILE.legal_name,
    pdf_name_variant: ENTERPRISE_PROFILE.pdf_name_variant,
    source_pdf_sha256: SOURCE_PDF_SHA256,
    legal_name_status: ENTERPRISE_PROFILE.legal_name_status,
    source_pdf_name: SOURCE_PDF_NAME,
    source_fact_policy: SOURCE_FACT_POLICY,
    disclosure_item_count: DISCLOSURE_ITEM_COUNT,
    standards: STANDARDS,
    source_note_contract: SOURCE_NOTE_CONTRACT,
  },
  {
    variant_id: `${COMPANY_KEY}:practice`,
    style_code: "practice",
    style_name: "ESG报告",
    style_label: "实务落地",
    title_suggestion: "北京市金言玉策管理咨询有限公司2026年环境、社会与公司治理（ESG）报告",
    narrative_description: "同一套 ESG 披露要求下的实务落地表达，突出咨询服务流程、项目动作和持续改进。",
    narrative_structure: [
      "专业服务模式与责任边界",
      "项目方法、质量管理与客户沟通",
      "人才培养、伙伴协作与行业交流",
      "环境管理、社会责任与治理实践",
      "案例证据、指标口径和标准索引",
    ],
    style_boundary: "只调整实践案例的编排方式；案例、数量、时间和标准适用性必须回到同一来源备注。",
    company_key: COMPANY_KEY,
    legal_name: ENTERPRISE_PROFILE.legal_name,
    pdf_name_variant: ENTERPRISE_PROFILE.pdf_name_variant,
    source_pdf_sha256: SOURCE_PDF_SHA256,
    legal_name_status: ENTERPRISE_PROFILE.legal_name_status,
    source_pdf_name: SOURCE_PDF_NAME,
    source_fact_policy: SOURCE_FACT_POLICY,
    disclosure_item_count: DISCLOSURE_ITEM_COUNT,
    standards: STANDARDS,
    source_note_contract: SOURCE_NOTE_CONTRACT,
  },
]);

const createUnknownStyleError = (styleCode) => {
  const error = new Error(`Unknown style_code: ${String(styleCode)}`);
  error.code = "UNKNOWN_STYLE_CODE";
  return error;
};

const createUnknownSourceCategoryError = (category) => {
  const error = new Error(`Unknown source category: ${String(category)}`);
  error.code = "UNKNOWN_SOURCE_CATEGORY";
  return error;
};

export function getEnterpriseProfile() {
  return deepClone(ENTERPRISE_PROFILE);
}

export function getReportVariants() {
  return REPORT_VARIANTS.map((variant) => deepClone(variant));
}

export function getSourceNoteContract(category) {
  if (!SOURCE_CATEGORIES.includes(category)) {
    throw createUnknownSourceCategoryError(category);
  }
  return deepClone(SOURCE_NOTE_CONTRACT[category]);
}

export function buildReportVariantMetadata(styleCode) {
  const variant = REPORT_VARIANTS.find((item) => item.style_code === styleCode);
  if (!variant) {
    throw createUnknownStyleError(styleCode);
  }
  return deepClone({
    schema_version: ENTERPRISE_REPORT_VARIANTS_SCHEMA_VERSION,
    ...variant,
    shared_fact_fields: [...SHARED_VARIANT_FIELDS],
    source_notes: ENTERPRISE_PROFILE.source_notes,
  });
}

export function assertVariantFamilyInvariant(variants = getReportVariants()) {
  if (!Array.isArray(variants)) {
    throw new TypeError("variants must be an array");
  }
  if (variants.length !== REPORT_VARIANTS.length) {
    throw new Error(`Variant family must contain exactly ${REPORT_VARIANTS.length} variants`);
  }

  const expectedStyleCodes = new Set(REPORT_VARIANTS.map((variant) => variant.style_code));
  const actualStyleCodes = variants.map((variant) => variant?.style_code);
  if (new Set(actualStyleCodes).size !== actualStyleCodes.length) {
    throw new Error("style_code must be unique within a variant family");
  }
  if (actualStyleCodes.some((styleCode) => !expectedStyleCodes.has(styleCode))) {
    throw createUnknownStyleError(actualStyleCodes.find((styleCode) => !expectedStyleCodes.has(styleCode)));
  }

  const baseline = variants[0];
  for (const field of SHARED_VARIANT_FIELDS) {
    const baselineValue = stableSerialize(baseline?.[field]);
    for (const variant of variants.slice(1)) {
      if (stableSerialize(variant?.[field]) !== baselineValue) {
        throw new Error(`Variant family invariant violated: ${field}`);
      }
    }
  }

  for (const variant of variants) {
    if (typeof variant.title_suggestion !== "string" || variant.title_suggestion.trim() === "") {
      throw new Error(`Variant ${variant.style_code} requires title_suggestion`);
    }
    if (typeof variant.narrative_description !== "string" || variant.narrative_description.trim() === "") {
      throw new Error(`Variant ${variant.style_code} requires narrative_description`);
    }
  }

  return true;
}

export { ENTERPRISE_REPORT_VARIANTS_SCHEMA_VERSION };
