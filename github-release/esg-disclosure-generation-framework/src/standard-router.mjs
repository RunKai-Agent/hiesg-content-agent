const BASE = {
  name: "企业可持续披露准则——基本准则（试行）",
  role: "基础概念、质量要求、边界和治理逻辑"
};

const CLIMATE = {
  name: "企业可持续披露准则第1号——气候（试行）",
  role: "气候治理、战略、风险与机遇、指标和目标"
};

const EXCHANGE = {
  SSE: "上交所《上市公司自律监管指引第14号——可持续发展报告（试行）》",
  SZSE: "深交所《上市公司自律监管指引第17号——可持续发展报告（试行）》",
  BSE: "北交所《上市公司持续监管指引第11号——可持续发展报告》"
};

function normalizeExchange(value) {
  const text = String(value || "").toUpperCase();
  if (text.includes("SSE") || text.includes("上交")) return "SSE";
  if (text.includes("SZSE") || text.includes("深交")) return "SZSE";
  if (text.includes("BSE") || text.includes("北交")) return "BSE";
  return null;
}

/**
 * Return standard context only. This function never invents company facts.
 * @param {{topic?: string, listing_place?: string, listed?: boolean}} input
 */
export function routeStandards(input = {}) {
  const refs = [{ ...BASE }];
  const topic = String(input.topic || "").toLowerCase();
  if (topic.includes("climate") || topic.includes("气候") || topic.includes("排放")) refs.push({ ...CLIMATE });
  const exchange = normalizeExchange(input.listing_place);
  if (input.listed && exchange) refs.push({ name: EXCHANGE[exchange], role: "上市地点对应的披露要求" });
  if (input.governance || topic.includes("治理")) refs.push({ name: "证监会《上市公司治理准则》", role: "上市公司治理和责任机制对照" });
  if (input.central_enterprise) refs.push({ name: "国资委《中央企业社会责任报告编制指南》", role: "中央企业社会责任报告组织和指标参考" });
  return refs;
}

export { normalizeExchange };
