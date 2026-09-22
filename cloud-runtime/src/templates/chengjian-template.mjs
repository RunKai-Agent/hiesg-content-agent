import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TEMPLATE_ID = "chengjian-esg-general";
export const TEMPLATE_VERSION = "v0.2";

export const REPORT_COMPILATION_FIELDS = [
  ["report-overview", "报告编制说明（总述）"], ["report-scope", "报告范围"], ["report-period", "报告期间"], ["report-basis", "编制依据"], ["data-note", "数据说明"], ["report-access", "报告获取方式"], ["contact", "联系我们"],
  ["principles-overview", "报告编制原则（总述）"], ["sustainability-context", "可持续发展背景"], ["accuracy", "准确性"], ["balance", "平衡性"], ["clarity", "清晰性"], ["quantification", "量化性"], ["comparability", "可比性"], ["completeness", "完整性"], ["timeliness", "时效性"], ["verifiability", "可验证性"],
].map(([key, label]) => ({ key, label, placeholder: `请依据企业已核实资料填写“${label}”。未确认的信息请明确标记待补充。` }));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GENERATION_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "generation-templates");
const CARD_LIBRARY_PATH = path.join(GENERATION_ROOT, "card-templates.json");
const QUICK_TEXT_PLAN_PATH = path.join(GENERATION_ROOT, "quick-text-plan.json");
const FLOW_LIBRARY_PATH = path.join(GENERATION_ROOT, "flowchart-library.json");
const CLAUSE_CROSSWALK_PATH = path.join(GENERATION_ROOT, "esg-clause-crosswalk.json");
const METRIC_DICTIONARY_PATH = path.join(GENERATION_ROOT, "esg-metric-dictionary.json");

let quickTextPlan;
let flowLibrary;
let clauseCrosswalk;
let metricDictionary;
const normalizeMatch = value => String(value || "").replace(/[【】\[\]（）()]/g, "").replace(/\s+/g, "").trim();

/**
 * Load the versioned 179→192 clause crosswalk used by downstream generation.
 * The asset contains references and completion policy only; it does not inject
 * facts into a report and therefore remains safe to share with the renderer.
 */
export async function getClauseCrosswalk() {
  if (clauseCrosswalk) return clauseCrosswalk;
  const parsed = JSON.parse(await fs.readFile(CLAUSE_CROSSWALK_PATH, "utf8"));
  if (!parsed || parsed.schema_version !== "esg-clause-crosswalk-v1" || !Array.isArray(parsed.difference_items)) {
    throw new Error("ESG 条款对照资产格式无效");
  }
  clauseCrosswalk = parsed;
  return clauseCrosswalk;
}

/**
 * Load the versioned enterprise metric dictionary used by generation and
 * semantic review. The dictionary defines evidence and measurement rules; it
 * never supplies enterprise values by itself.
 */
export async function getMetricDictionary() {
  if (metricDictionary) return metricDictionary;
  const parsed = JSON.parse(await fs.readFile(METRIC_DICTIONARY_PATH, "utf8"));
  if (!parsed || parsed.schema_version !== "esg-metric-dictionary-v1" || !Array.isArray(parsed.metrics)) {
    throw new Error("ESG 指标字典资产格式无效");
  }
  metricDictionary = parsed;
  return metricDictionary;
}

async function loadQuickTextPlan() {
  if (quickTextPlan) return quickTextPlan;
  try {
    const parsed = JSON.parse(await fs.readFile(QUICK_TEXT_PLAN_PATH, "utf8"));
    quickTextPlan = Array.isArray(parsed.operations) ? parsed.operations.filter(operation => operation.enabled !== false && operation.content && operation.disclosureItemContains) : [];
  } catch {
    quickTextPlan = [];
  }
  return quickTextPlan;
}

async function loadFlowLibrary() {
  if (flowLibrary) return flowLibrary;
  try {
    const parsed = JSON.parse(await fs.readFile(FLOW_LIBRARY_PATH, "utf8"));
    const caseStyleIds = new Set(Array.isArray(parsed.caseInspiredLayouts) ? parsed.caseInspiredLayouts.map(layout => layout?.id).filter(Boolean) : []);
    const caseAutoVariants = parsed.caseAutoVariants && typeof parsed.caseAutoVariants === "object" ? parsed.caseAutoVariants : {};
    const caseSemanticSignals = parsed.caseSemanticSignals && typeof parsed.caseSemanticSignals === "object" ? parsed.caseSemanticSignals : {};
    flowLibrary = Array.isArray(parsed.flows)
      ? parsed.flows
        .filter(flow => flow.id && Array.isArray(flow.match) && Array.isArray(flow.steps) && flow.steps.length >= 3)
        .map(flow => ({
          ...flow,
          caseAutoVariants: Array.isArray(caseAutoVariants[flow.id])
            ? [...new Set(caseAutoVariants[flow.id].filter(style => caseStyleIds.has(style)))]
            : [],
          caseSemanticSignals,
        }))
      : [];
  } catch {
    flowLibrary = [];
  }
  return flowLibrary;
}

export async function findFlowTemplate(item = {}) {
  const target = normalizeMatch(`${item.item || ""}${item.l1 || ""}${item.l2 || ""}`);
  if (!target) return null;
  const flows = await loadFlowLibrary();
  return flows.map(flow => {
    const score = flow.match.reduce((best, keyword) => {
      const key = normalizeMatch(keyword);
      return key && target.includes(key) ? Math.max(best, key.length) : best;
    }, 0);
    return { flow, score };
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score)[0]?.flow || null;
}

export async function getQuickTemplateContent(itemTitle) {
  const target = normalizeMatch(itemTitle);
  if (!target) return "";
  const operations = await loadQuickTextPlan();
  const matches = operations.map(operation => {
    const key = normalizeMatch(operation.disclosureItemContains);
    const score = target.includes(key) ? key.length : key.includes(target) ? target.length : 0;
    return { operation, score };
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score);
  return matches[0]?.operation.content || "";
}

function parseTableRowsFromText(rawSource) {
  const markers = [...String(rawSource || "").matchAll(/表格名称\s*\d+\s*\/\s*\d+/g)];
  const source = markers.length ? String(rawSource).slice(markers.at(-1).index + markers.at(-1)[0].length) : String(rawSource || "");
  const normalized = source.replace(/\s+/g, " ").replace(/(?:定量披露项|披露项)\s*(?:单位)?\s*(?:年份\d*)?/g, " ").trim();
  const units = "(?<=\\s|（)(?:吨二氧化碳当量\\s*/\\s*(?:人|万元人民币)|吨二氧化碳当量|吨标煤\\s*/\\s*产量\\s*单位|吨标煤\\s*/\\s*产量|吨\\s*/\\s*(?:万元|产量单位|单产量)|万元人民币|兆瓦时|吉焦|立方米|吨标煤|万元|人次|小时|千克|升|吨|人|次|项|%|（能源单位）)(?=\\s|$|（)";
  const headers = ["大气污染物", "水污染物", "土壤污染物", "能源使用的基本情况", "清洁能源使用情况", "其中：按废弃物类型分类", "其中：按能源类型分类", "其中：按范围分类", "其中：按业务单位或设施划分", "其中，按国家或地区划分", "其中：按国家或地区划分", "其中：按来源类型划分", "其中：按照不同减排措施划分"];
  const cleanMetric = value => {
    let metric = String(value || "").replace(/[；;，,]+/g, " ").replace(/\s+/g, " ").trim();
    let changed = true;
    while (changed) {
      changed = false;
        for (const header of ["定量披露项", "披露项", "单位", "年份3", "年份2", "年份1", "年份", ...headers]) {
        if (metric.startsWith(header)) { metric = metric.slice(header.length).trim(); changed = true; }
      }
    }
    return metric.replace(/^(?:年份\d*\s*)+/g, "").replace(/^\d+\s+(?=原煤|焦炭|煤油|固定源柴油)/g, "").replace(/^（[^）]{0,100}）\s*/g, "").replace(/^[:：\-]+\s*/g, "").trim();
  };
  const rows = []; const matcher = new RegExp(units, "g"); let cursor = 0; let match;
  while ((match = matcher.exec(normalized)) && rows.length < 80) {
    const metric = cleanMetric(normalized.slice(cursor, match.index));
    const unit = match[0].replace(/\s+/g, "");
    if (metric && !/^(单位|年份|定量|定量披露项)$/.test(metric)) rows.push({ metric, value: "", unit, series: "", note: "" });
    cursor = matcher.lastIndex;
  }
  return rows;
}

function guidanceTableRows(card) {
  const title = String(card.item || "");
  if (!/表格名称\s*\d+\s*\/\s*\d+/.test(card.guidance || "")) return [];
  if (/尽职调查/.test(title)) return [
    { metric: "要求识别", value: "识别适用法律法规与客户要求", unit: "合规管理部门", series: "要求清单与更新记录" },
    { metric: "制度落实", value: "将要求转化为内部制度与流程", unit: "各业务部门", series: "制度文件与培训记录" },
    { metric: "监督检查", value: "定期检查执行情况", unit: "监督检查部门", series: "检查报告" },
    { metric: "持续改进", value: "跟踪整改并优化流程", unit: "责任部门", series: "整改记录" },
  ];
  if (/环境合规管理方面的治理结构/.test(title)) return [
    { metric: "认证名称", value: "", unit: "认证主体", series: "认证有效期", note: "待补充认证名称、主体和有效期" },
  ];
  if (/能源利用方面的管理流程/.test(title)) return [
    { metric: "提升能源使用效率", value: "", note: "待补充具体措施" },
    { metric: "推广清洁能源", value: "", note: "待补充具体措施" },
    { metric: "更换节能设备", value: "", note: "待补充具体措施" },
    { metric: "开展节能培训", value: "", note: "待补充具体措施" },
    { metric: "节能绩效考核", value: "", note: "待补充具体措施" },
  ];
  if (/有害及无害废弃物管理/.test(title)) return [
    { metric: "统计边界与口径", value: "按照本报告统计边界和统一口径，归集有害及无害废弃物管理方面遵守的政策法规和相关规定的数据", unit: "相应责任部门", series: "业务台账、计量记录" },
    { metric: "数据复核", value: "复核数据来源、计算方法、单位及覆盖范围", unit: "相应责任部门", series: "数据来源、计算方法、单位及覆盖范围的相关记录" },
    { metric: "正式披露依据", value: "正式披露以经确认的业务台账、计量记录、财务资料或法定记录为准", unit: "相应责任部门", series: "经确认的业务台账、计量记录、财务资料或法定记录" },
    { metric: "变化说明", value: "如统计边界或方法发生变化，在报告附注中说明原因及可比性影响", unit: "责任部门", series: "报告附注" },
    { metric: "有害废弃物", value: "有害废弃物", series: "处理方式", note: "待补充处理方式" },
    { metric: "无害废弃物", value: "无害废弃物", series: "处理方式", note: "待补充处理方式" },
  ];
  if (/员工培训与发展方面的管理流程/.test(title)) return [
    { metric: "培训名称", value: "", unit: "面向对象", series: "培训内容及成果", note: "待补充培训记录" },
  ];
  if (/创新驱动方面的治理结构/.test(title)) return [
    { metric: "治理架构与责任边界", value: "依据现行治理架构和职责文件，梳理创新驱动相关治理安排，明确决策、执行、监督和信息报告责任。", unit: "决策、执行、监督和信息报告责任主体", series: "公司章程、制度文件、经确认的职责分工" },
    { metric: "组织体系与职权范围", value: "描述研发管理体系建设情况，包括组织构成、专业能力及职权范围。", unit: "研发管理相关组织及职责主体", series: "制度文件、经确认的职责分工" },
    { metric: "资源、资金与创新激励", value: "说明资源和资金管理制度、创新激励机制等制度安排。", unit: "资源和资金管理、创新激励相关责任主体", series: "制度文件、会议记录" },
    { metric: "信息报告、监督与执行", value: "说明信息报告机制、监督程序、监督措施及考核情况，客观反映报告期内执行情况。", unit: "监督及信息报告责任主体", series: "制度文件、会议记录、经确认的职责分工" },
  ];
  if (/社会贡献方面的管理流程/.test(title)) return [
    { metric: "社区公益投入金额", value: "", unit: "万元", series: "报告期" },
    { metric: "员工志愿服务人数", value: "", unit: "人", series: "报告期" },
    { metric: "员工志愿服务总时长", value: "", unit: "小时", series: "报告期" },
    { metric: "员工志愿服务人次", value: "", unit: "人次", series: "报告期" },
  ];
  if (/碳排放权交易市场/.test(title)) return [{ metric: "碳排放权投入金额", value: "", unit: "万元人民币", series: "报告期" }];
  if (/气候相关风险和机遇/.test(title)) return [
    { metric: "气候物理风险", value: "", series: "短期 / 中期 / 长期", note: "待补充风险类型、影响环节和应对措施" },
    { metric: "气候转型风险", value: "", series: "短期 / 中期 / 长期", note: "待补充风险类型、影响环节和应对措施" },
    { metric: "能源来源机遇", value: "", series: "短期 / 中期 / 长期", note: "待补充机遇、影响环节和应对措施" },
    { metric: "产品和服务机遇", value: "", series: "短期 / 中期 / 长期", note: "待补充机遇、影响环节和应对措施" },
    { metric: "市场机遇", value: "", series: "短期 / 中期 / 长期", note: "待补充机遇、影响环节和应对措施" },
  ];
  if (/听取、反馈利益相关方意见建议/.test(title)) return [
    ...["股东及投资者", "客户", "员工", "政府及监管机构", "合作伙伴", "社区、公众及媒体等"].map(metric => ({ metric, value: "", unit: "", series: "" })),
  ];
  return [];
}

function tableRowsFromCard(card) {
  const guidanceRows = guidanceTableRows(card);
  if (guidanceRows.length) return guidanceRows;
  const template = (card.templates || []).find(row => row.source === "咨询顾问推荐表格模板");
  if (!template || /(?:暂无|无预设).*表格/.test(template.text || template.note || "")) return [];
  const structured = (template.tables || []).flatMap(table => (table.rows || []).map(row => ({
    metric: row.metric || row.indicator || row.name || row["指标"] || row["指标名称"] || "",
    value: row.value || row["数值"] || "",
    unit: row.unit || row["单位"] || "",
    series: row.series || row["系列"] || "",
  }))).filter(row => row.metric || row.value || row.unit || row.series);
  if (structured.length) return structured;
  const parsed = parseTableRowsFromText(/表格名称\s*\d+\s*\/\s*\d+/.test(card.guidance || "") ? card.guidance : template.text || "");
  if (parsed.length) return parsed;
  const source = /表格名称\s*\d+\s*\/\s*\d+/.test(card.guidance || "") ? card.guidance : template.text || "";
  const normalized = source.replace(/表格名称\s*\d+\s*\/\s*\d+/g, "").replace(/定量披露项\s*单位\s*年份/g, "").trim();
  const units = "吨二氧化碳当量|兆瓦时|立方米|吨标煤|万元|人次|小时|千克|吨|人|次|项|%";
  const rows = []; const matcher = new RegExp(`(.{2,}?)\\s+(${units})(?=\\s|$)`, "g"); let match;
  while ((match = matcher.exec(normalized)) && rows.length < 40) {
    const metric = match[1].replace(/(其中：按[^\s]+分类|披露项)$/g, "").trim();
    if (metric && !/^(单位|年份|定量|定量披露项)$/.test(metric)) rows.push({ metric, value: "", unit: match[2], series: "" });
  }
  if (rows.length) return rows;
  return template.text.replace(/表格名称\s*\d+\s*\/\s*\d+/g, "").split(/\s+/).map(metric => metric.trim()).filter(metric => metric.length >= 2 && metric.length <= 80 && !/^(单位|年份|定量披露项)$/.test(metric)).slice(0, 40).map(metric => ({ metric, value: "", unit: "", series: "" }));
}

const table = (rows) => rows.map(([metric, unit, value = ""]) => ({ metric, unit, value, series: "" }));
const supplement = [
  ["员工雇佣与权益数据表。", "社会维度议题", "ESG数据表", 30, "请依据经人事部门复核的报告期末员工台账填写人数与结构数据；统计口径、范围和变动原因应在备注中说明。", table([["员工总人数", "人"], ["男性员工人数", "人"], ["女性员工人数", "人"], ["30岁以下员工人数", "人"], ["30-50岁员工人数", "人"], ["50岁以上员工人数", "人"]])],
  ["职业健康与安全数据表。", "社会维度议题", "ESG数据表", 30, "请依据安全、人事及保险记录填写；事故、保险和培训数据均须经责任部门复核后披露。", table([["员工工伤保险投入金额", "万元"], ["员工工伤保险覆盖率", "%"], ["员工安全生产责任险投入金额", "万元"], ["员工安全生产责任险覆盖率", "%"]])],
  ["员工培训与发展数据表。", "社会维度议题", "ESG数据表", 30, "请依据培训签到、考核和人事台账填写；说明培训范围、统计期间及口径。", table([["员工培训次数", "次"], ["员工培训支出金额", "万元"], ["员工培训覆盖率", "%"]])],
  ["创新驱动数据表。", "社会维度议题", "ESG数据表", 30, "请依据财务核算和知识产权登记记录填写研发投入、人员和专利数据。", table([["研发费用投入金额", "万元"], ["研发投入金额占主营业务收入比例", "%"], ["研发人员数量", "人"], ["研发人员比例", "%"], ["应用于主营业务的发明专利数量", "项"], ["报告期内发明专利的申请数", "项"], ["报告期内发明专利的授权数", "项"], ["报告期内有效专利数", "项"]])],
  ["产品和服务安全质量数据表。", "社会维度议题", "ESG数据表", 30, "请依据质量、售后与事故记录填写。未发生重大责任事故时，仅可在核实后填写 0 并说明统计依据。", table([["产品和服务相关重大责任事故损害涉及金额", "万元"]])],
  ["数据安全与客户隐私保护数据表。", "社会维度议题", "ESG数据表", 30, "请依据数据安全事件、客户反馈和内部管理记录填写。未发生事件时须经核实后填写 0。", table([["数据安全事件涉及金额", "万元"], ["客户隐私泄露事件涉及金额", "万元"]])],
  ["平等对待中小企业数据表。", "社会维度议题", "ESG数据表", 30, "请依据财务账面、合同履约和公开公示核查结果填写，逾期判断以合同约定支付时点为准。", table([["报告期末应付账款（含应付票据）余额", "万元"], ["报告期末应付账款余额占总资产比重", "%"], ["报告期末逾期未支付款项金额", "万元"], ["报告期末逾期未支付中小企业款项金额", "万元"]])],
  ["乡村振兴数据表。", "社会维度议题", "ESG数据表", 30, "请依据实际发生的业务、捐赠或项目记录填写；没有实际发生的事项应说明不适用原因。", table([["乡村振兴投入金额", "万元"], ["乡村振兴惠及人数", "人"]])],
  ["社会贡献数据表。", "社会维度议题", "ESG数据表", 30, "请依据财务凭证、活动记录与行政台账填写，确保捐赠、志愿服务及社区事项不重复归集。", table([["慈善捐赠资金金额", "万元"], ["志愿活动参与人次", "人次"], ["志愿活动时长", "小时"]])],
  ["反商业贿赂及反贪污数据表。", "可持续发展治理", "ESG数据表", 31, "请依据培训、合同和合规管理记录填写。董事、管理层或员工不适用的行次应说明原因，不得猜测事件数据。", table([["反商业贿赂及反贪污培训覆盖的董事总数", "人"], ["反商业贿赂及反贪污培训覆盖的董事比例", "%"], ["反商业贿赂及反贪污培训覆盖的管理层总数", "人"], ["反商业贿赂及反贪污培训覆盖的管理层比例", "%"], ["反商业贿赂及反贪污培训覆盖的员工总数", "人"], ["反商业贿赂及反贪污培训覆盖的员工比例", "%"]])],
  ["反不正当竞争数据表。", "可持续发展治理", "ESG数据表", 31, "请依据生效法律文书、公开监管信息和内部合规记录填写。未发生诉讼或重大行政处罚时须经核实后填写 0。", table([["不正当竞争诉讼或重大行政处罚涉案金额", "万元"]])],
  ["《上海证券交易所上市公司自律监管指引第14号——可持续发展报告（试行）》对标索引表。", "指标索引与鉴证", "对标索引", 32, "本表用于将报告章节与适用披露框架逐项对应。请在发布前由项目负责人核对适用规则、章节名称和页码。", table([["第一章 总则", "对应章节", "报告编制说明"], ["第二章 可持续发展信息披露框架", "对应章节", "公司基本信息、重要性评估与治理安排"], ["第三章 环境信息披露", "对应章节", "环境维度议题及数据表"], ["第四章 社会信息披露", "对应章节", "社会维度议题及数据表"], ["第五章 可持续发展相关治理信息披露", "对应章节", "治理维度议题及数据表"]])],
  ["第三方鉴证/审验报告。", "指标索引与鉴证", "第三方鉴证", 33, "未聘请第三方机构时，应说明报告未进行鉴证并由企业对披露信息负责；聘请后仅可依据已签署协议和正式鉴证报告填写机构、范围、标准和结论。", []],
];

const sections = new Map([
  [2, ["报告编制说明", "公司信息", "#5B8DEF"]], [3, ["议题重要性评估", "双重重要性分析", "#EF9F36"]], [4, ["议题重要性评估", "尽职调查", "#EF9F36"]], [5, ["议题重要性评估", "利益相关方沟通", "#EF9F36"]], [6, ["议题重要性评估", "议题重要性分析结论", "#EF9F36"]], [7, ["公司ESG治理安排", "ESG治理架构", "#D76889"]], [8, ["环境维度议题", "环境合规管理", "#3F9E8A"]], [9, ["环境维度议题", "能源利用", "#3F9E8A"]], [10, ["环境维度议题", "水资源利用", "#3F9E8A"]], [11, ["环境维度议题", "污染物排放", "#3F9E8A"]], [12, ["环境维度议题", "废弃物处理", "#3F9E8A"]], [13, ["环境维度议题", "应对气候变化", "#3F9E8A"]], [14, ["环境维度议题", "循环经济", "#3F9E8A"]], [15, ["环境维度议题", "生态系统和生物多样性保护", "#3F9E8A"]], [16, ["社会维度议题", "员工雇佣与权益", "#9368C9"]], [17, ["社会维度议题", "职业健康与安全", "#9368C9"]], [18, ["社会维度议题", "员工培训与发展", "#9368C9"]], [19, ["社会维度议题", "创新驱动", "#9368C9"]], [20, ["社会维度议题", "科技伦理", "#9368C9"]], [21, ["社会维度议题", "产品和服务安全", "#9368C9"]], [22, ["社会维度议题", "数据安全与客户隐私", "#9368C9"]], [23, ["社会维度议题", "供应链安全", "#9368C9"]], [24, ["社会维度议题", "平等对待中小企业", "#9368C9"]], [25, ["社会维度议题", "乡村振兴", "#9368C9"]], [26, ["社会维度议题", "社会贡献", "#9368C9"]], [27, ["可持续发展治理", "反商业贿赂及反贪污", "#9A795D"]], [28, ["可持续发展治理", "反不正当竞争", "#9A795D"]], [29, ["ESG数据表和附注", "ESG数据表", "#63768B"]],
]);

export async function getTemplateItems() {
  let cardSource;
  try { cardSource = await fs.readFile(CARD_LIBRARY_PATH, "utf8"); } catch { cardSource = await fs.readFile(path.join(ROOT, "hiesg-card-templates.json"), "utf8"); }
  const cards = JSON.parse(cardSource).cards;
  const base = cards.filter(card => sections.has(card.pageIndex)).map((card, index) => {
    const [l1, l2, color] = sections.get(card.pageIndex);
    return { id: String(index), pageIndex: card.pageIndex, item: card.item, guidance: card.guidance, templates: card.templates || [], l1, l2, color, tableTemplate: tableRowsFromCard(card) };
  });
  const additions = supplement.map(([item, l1, l2, pageIndex, guidance, tableTemplate], offset) => ({
    id: String(base.length + offset), pageIndex, item, guidance, templates: [{ source: "澄见 ESG v0.2 补充模板", text: "仅依据已填写资料和经复核的数据生成；缺少事实时明确标记待补充。" }], l1, l2, color: l1 === "社会维度议题" ? "#9368C9" : l1 === "可持续发展治理" ? "#9A795D" : "#63768B", tableTemplate,
  }));
  return [...base, ...additions].map(row => ({ ...row, templates: row.templates.map(t => ({ ...t, source: String(t.source || "澄见 ESG 通用模板参考").replace(/HiESG/gi, "澄见 ESG"), text: String(t.text || t.note || "").replace(/HiESG/gi, "澄见 ESG") })) }));
}

export async function findTemplateItem(itemId) {
  return (await getTemplateItems()).find(item => item.id === String(itemId)) || null;
}
