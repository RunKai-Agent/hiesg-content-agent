const EXCHANGE_BASIS = Object.freeze({
  szse: "深交所《上市公司自律监管指引第17号——可持续发展报告（试行）》（深证上〔2024〕284号）",
  sse: "上交所《上市公司自律监管指引第14号——可持续发展报告（试行）》（上证发〔2024〕33号）",
  bse: "北交所《上市公司持续监管指引第11号——可持续发展报告》（2025年修订）",
});

const TOPIC_BASIS = Object.freeze({
  company_info: "基本准则关于报告主体、范围、期间及可靠、可比、可验证信息的要求；GRI 2组织概况披露",
  materiality: "基本准则第3条、第11条及第18条关于影响、风险、机遇和重要信息的要求（标准库PDF第2、4、6页）；IFRS S1重要性判断；GRI 3重要议题识别",
  stakeholder: "基本准则关于影响识别和重要性判断的要求；GRI 2、GRI 3利益相关方参与方法",
  governance: "基本准则第18条、第19条关于治理机构、管理层职责、报告频率、目标监督和薪酬联动的要求（标准库PDF第6—8页）；IFRS S1治理披露",
  environment: "基本准则第18条、第20条、第22条、第23条关于战略、风险管理、指标和目标的要求（标准库PDF第6、8、11—13页）；GRI环境主题标准及适用环境法律法规",
  climate: "《企业可持续披露准则第1号——气候（试行）》第4条、第26条、第32条、第41条、第43条、第44条（标准库公报PDF第13、16—18页）；IFRS S2；TCFD治理、战略、风险管理、指标与目标四支柱（标准库PDF第22—25页）",
  employment: "基本准则四项核心要素；GRI 401雇佣、GRI 405多元化与平等机会、GRI 406反歧视",
  health: "基本准则四项核心要素；GRI 403职业健康与安全及适用安全生产法律法规",
  training: "基本准则四项核心要素；GRI 404培训与教育；SASB对应行业人力资本指标",
  innovation: "基本准则关于可持续风险、机遇、战略及指标目标的要求；SASB对应行业创新与活动指标",
  tech_ethics: "基本准则关于治理、风险管理和信息质量的要求；SASB对应行业技术、数据与商业道德议题",
  service: "基本准则关于影响、风险、机遇及指标目标的要求；GRI 416客户健康与安全、GRI 418客户隐私；SASB对应行业产品与服务指标",
  privacy: "基本准则关于治理、风险管理和指标目标的要求；GRI 418客户隐私；SASB对应行业数据安全指标及适用数据保护法律法规",
  supply_chain: "基本准则关于价值链、风险管理和指标目标的要求；GRI 204采购实践及GRI 308、GRI 414供应商评估",
  sme: "基本准则关于利益相关方影响和责任经营的要求；交易所关于平等对待中小企业、应付账款及逾期款项的披露要求",
  rural: "基本准则关于社会影响、战略、风险管理和指标目标的要求；GRI社会影响类披露方法",
  social: "基本准则关于社会影响、利益相关方及指标目标的要求；GRI 203间接经济影响、GRI 413当地社区",
  integrity: "基本准则关于治理和风险管理的要求；GRI 205反腐败、GRI 206反竞争行为；适用反商业贿赂和反不正当竞争法律法规",
  data: "基本准则第23条关于指标定义、绝对值或相对值、计算方法、假设、验证、目标进展及趋势分析的要求（标准库PDF第12—13页）；对应GRI主题指标和SASB行业指标",
  index: "基本准则的信息质量和完整披露要求；GRI 1内容索引方法；适用交易所指引的披露索引要求",
  assurance: "基本准则关于可靠性、可验证性及第三方验证的要求；GRI 1外部鉴证说明；适用交易所指引的鉴证披露要求",
});

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

export function disclosureItemNumber(item = {}) {
  const explicit = clean(item.item_id || item.itemId || item.code || item.disclosure_id || item.disclosureId);
  const explicitMatch = explicit.match(/(?:ESG\.BASE\.)?(\d{1,3})$/iu);
  if (explicitMatch) return Number(explicitMatch[1]);
  const rawId = item.id ?? item.runtime_id ?? item.runtimeId;
  if (Number.isInteger(rawId) && rawId >= 0 && rawId <= 191) return rawId + 1;
  if (/^\d{1,3}$/u.test(clean(rawId))) {
    const numeric = Number(rawId);
    if (numeric >= 0 && numeric <= 191) return numeric + 1;
  }
  const match = clean(rawId).match(/ESG\.BASE\.(\d{3})/iu);
  return match ? Number(match[1]) : 0;
}

export function disclosureTopic(item = {}) {
  const n = disclosureItemNumber(item);
  if (n === 1) return "company_info";
  if ([2, 3, 4, 7].includes(n)) return "materiality";
  if ([5, 6].includes(n)) return "stakeholder";
  if (n >= 8 && n <= 11) return "governance";
  if (n >= 12 && n <= 92) return n >= 65 && n <= 75 ? "climate" : "environment";
  if (n >= 93 && n <= 98) return "employment";
  if (n >= 99 && n <= 104) return "health";
  if (n >= 105 && n <= 109) return "training";
  if (n >= 110 && n <= 114) return "innovation";
  if (n >= 115 && n <= 121) return "tech_ethics";
  if (n >= 122 && n <= 130) return "service";
  if (n >= 131 && n <= 138) return "privacy";
  if (n >= 139 && n <= 142) return "supply_chain";
  if (n >= 143 && n <= 148) return "sme";
  if (n >= 149 && n <= 154) return "rural";
  if (n >= 155 && n <= 160) return "social";
  if (n >= 161 && n <= 172) return "integrity";
  if (n >= 173 && n <= 190) return "data";
  if (n === 191) return "index";
  if (n === 192) return "assurance";
  const title = clean(item.item || item.title || item.item_title || item.itemTitle);
  if (/气候|温室气体|碳排放/u.test(title)) return "climate";
  if (/治理|董事会|管理层/u.test(title)) return "governance";
  return "data";
}

export function resolveExchange({ companyKey = "", companyName = "", exchange = "" } = {}) {
  const source = `${clean(companyKey)} ${clean(companyName)} ${clean(exchange)}`.toLowerCase();
  if (/baosteel|宝山钢铁|宝钢|上交所|sse/u.test(source)) return "sse";
  if (/sf|顺丰|byd|比亚迪|深交所|szse/u.test(source)) return "szse";
  if (/北交所|bse/u.test(source)) return "bse";
  return "";
}

function csrcBasis(n, topic) {
  if (topic === "governance") return "证监会《上市公司治理准则》（2025修订）第57条、第89条、第96条和第98条（标准库PDF第15、23—25页；2026年1月1日起施行）";
  if (topic === "environment" || topic === "climate") return "证监会《上市公司治理准则》（2025修订）第89条绿色发展要求（标准库PDF第23页；2026年1月1日起施行）";
  if (topic === "index" || topic === "assurance" || n === 191 || n === 192) return "证监会《上市公司治理准则》（2025修订）第94条、第96条、第98条关于自愿披露、披露责任和可持续发展报告的要求（标准库PDF第24—25页；2026年1月1日起施行）";
  return "";
}

function sasacBasis({ companyKey = "", companyName = "" } = {}, topic) {
  const source = `${clean(companyKey)} ${clean(companyName)}`.toLowerCase();
  if (!/baosteel|宝山钢铁|宝钢/u.test(source)) return "";
  if (!["governance", "stakeholder", "social", "index", "assurance", "data"].includes(topic)) return "";
  return "国务院国资委《中央企业社会责任报告编制指引（试行）》编制参照；国资发社责规〔2024〕28号第十二、十六、十七项关于ESG统筹、定期报告和监督考核的要求（《指引》完整公开正文待补）";
}

export function standardBasisForDisclosure(item = {}, context = {}) {
  const n = disclosureItemNumber(item);
  const topic = disclosureTopic(item);
  const market = resolveExchange(context);
  const parts = [TOPIC_BASIS[topic] || TOPIC_BASIS.data];
  if (market) parts.push(EXCHANGE_BASIS[market]);
  else parts.push("按上市地点选择上交所第14号、深交所第17号或北交所第11号可持续发展报告指引");
  const csrc = csrcBasis(n, topic);
  if (csrc) parts.push(csrc);
  const sasac = sasacBasis(context, topic);
  if (sasac) parts.push(sasac);
  return {
    itemNumber: n,
    topic,
    exchange: market,
    parts,
    text: parts.join("；") + "。",
  };
}

export function bodyCoverageSignals(item = {}) {
  const n = disclosureItemNumber(item);
  const topic = disclosureTopic(item);
  if (topic === "governance") {
    if (n === 8) return ["董事会|委员会|治理机构", "工作组|工作小组|管理委员会|管理层|执行机构|责任部门", "监督|审议|职责"];
    if (n === 9) return ["报告|汇报|信息", "董事会|委员会|管理层", "频率|定期|会议|年度"];
    if (n === 10) return ["目标|进展|战略", "监督|审议|考核"];
    return ["决策|投资|风险管理", "可持续|ESG|环境|社会"];
  }
  if (topic === "climate") {
    const map = {
      65: ["温室气体|碳排放", "来源|范围一|范围二|能源"],
      66: ["气候|碳", "法规|要求|管理|履约"],
      67: ["董事会|委员会|治理", "监督|管理|职责"],
      68: ["风险|机遇", "短期|中期|长期", "现金流|融资|资本成本|财务"],
      69: ["战略|策略|商业模式|业务|转型", "风险|机遇|气候|低碳"],
      70: ["情景|韧性|适应", "物理风险|转型风险|气候"],
      71: ["转型|低碳", "计划|路径|项目|投入", "进展|目标|减排"],
      72: ["识别|评估|排序|监控", "风险|机遇", "流程|管理"],
      73: ["目标", "基准|期限|进展", "排放|强度|指标"],
      74: ["措施|项目|行动", "减排|节能|能源", "效果|进展|数据"],
      75: ["碳市场|碳排放权|配额|CCER", "交易|履约|清缴|核销"],
    };
    return map[n] || ["气候|温室气体|碳"];
  }
  if (topic === "materiality") {
    if (n === 4) return ["尽职调查", "负面影响|风险", "识别|预防|减缓|整改"];
    if (n === 7) return ["重要性|议题", "结果|矩阵|排序|清单"];
    return ["影响|风险|机遇", "重要性|议题", "评估|识别|排序"];
  }
  // 数据表的指标、单位、期间和口径主要存在于同一披露项的表格中，
  // 不能仅因叙述正文简短而误报标准覆盖缺口。
  if (topic === "data") return [];
  if (topic === "assurance") return ["鉴证|审验|复核", "范围|标准|结论"];
  return [];
}
