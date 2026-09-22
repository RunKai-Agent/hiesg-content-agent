import crypto from "node:crypto";

const IDENTITY_SCHEMA_VERSION = "company-identity.v1";
// A report contains many ordinary phrases ending in “集团” or “股份”.  Those
// words alone are not reliable legal-name suffixes and previously caused text
// such as “推动和跟进集团” to be selected as the report company.
const LEGAL_SUFFIX = "(?:股份有限公司|有限责任公司|有限公司|集团公司)";

const clean = (value, max = 240) => String(value ?? "").replace(/\s+/gu, " ").trim().slice(0, max);

export function normalizeLegalName(value) {
  return clean(value, 200)
    .replace(/[“”"'‘’（）()【】[\]·]/gu, "")
    .replace(/^(?:企业名称|公司名称|报告主体|主体名称|单位名称|公司全称|企业全称)\s*[:：]?/u, "")
    .replace(/\s+/gu, "")
    .trim();
}

export function companyIdForIdentity(legalName, registrationId = "") {
  const normalizedName = normalizeLegalName(legalName);
  const normalizedRegistrationId = clean(registrationId, 40).toUpperCase();
  if (!normalizedName) return "";
  return `company-${crypto.createHash("sha256").update(`${normalizedName}|${normalizedRegistrationId}`, "utf8").digest("hex").slice(0, 24)}`;
}

export function isUnconfirmedCompanyName(value) {
  const normalized = normalizeLegalName(value);
  return !normalized || /^(?:未确认企业|未填写|当前企业|待确认|企业名称)$/u.test(normalized);
}

function identityScore({ name, evidence, confidence, position, documentLength }) {
  let score = confidence === "high" ? 120 : 40;
  if (/(?:本报告主体为|报告主体为|本报告将|报告将|使用说明)/u.test(evidence)) score += 90;
  if (/(?:可持续发展报告|环境、社会与公司治理报告|ESG报告)/iu.test(evidence)) score += 30;
  if (/(?:证券交易所|期货交易所|银行保险监督|市场监督管理)/u.test(name)) score -= 90;
  const length = Math.max(1, Number(documentLength || 0));
  const ratio = Math.max(0, Number(position || 0)) / length;
  if (ratio <= 0.08 || ratio >= 0.9) score += 25;
  return score;
}

function addCandidate(candidates, name, evidence, confidence, source = "document_text", meta = {}) {
  const normalized = normalizeLegalName(name);
  if (!normalized || normalized.length < 4 || normalized.length > 100) return;
  if (!new RegExp(`${LEGAL_SUFFIX}$`, "u").test(normalized)) return;
  if (/^(?:本公司|该公司|相关公司|报告公司|参考企业)$/u.test(normalized)) return;
  const score = identityScore({ name: normalized, evidence, confidence, ...meta });
  const existing = candidates.find(candidate => candidate.legal_name === normalized);
  if (existing) {
    existing._mentions += 1;
    existing._score = Math.max(existing._score, score) + 8;
    if (score > existing._evidence_score) {
      existing.evidence = clean(evidence, 320);
      existing.confidence = confidence;
      existing._evidence_score = score;
    }
    return;
  }
  candidates.push({
    legal_name: normalized,
    evidence: clean(evidence, 320),
    confidence,
    source,
    _score: score,
    _evidence_score: score,
    _mentions: 1,
  });
}

export function extractCompanyIdentity(extractedText = "") {
  const text = String(extractedText || "").replace(/\r\n?/gu, "\n");
  const candidates = [];
  const labeled = /(?:企业名称|公司名称|报告主体|主体名称|单位名称|公司全称|企业全称)\s*(?:[:：]|为)?\s*([^\n，。,；;]{4,100})/gu;
  let match;
  while ((match = labeled.exec(text)) && candidates.length < 8) {
    addCandidate(candidates, match[1], match[0], "high", "document_text", { position: match.index, documentLength: text.length });
  }
  const reportStatements = new RegExp(`(?:本报告主体为|报告主体为|本报告将|报告将|使用说明[^。；\\n]{0,40}?)([\\u4e00-\\u9fffA-Za-z0-9（）()·&.\\-]{2,80}${LEGAL_SUFFIX})`, "gu");
  while ((match = reportStatements.exec(text)) && candidates.length < 16) {
    addCandidate(candidates, match[1], match[0], "high", "report_statement", { position: match.index, documentLength: text.length });
  }
  const named = new RegExp(`[\\u4e00-\\u9fffA-Za-z0-9（）()·&.\\-]{4,100}${LEGAL_SUFFIX}`, "gu");
  while ((match = named.exec(text)) && candidates.length < 32) {
    const start = Math.max(0, match.index - 80);
    const end = Math.min(text.length, match.index + match[0].length + 80);
    addCandidate(candidates, match[0], text.slice(start, end), "medium", "document_text", { position: match.index, documentLength: text.length });
  }
  candidates.sort((left, right) => right._score - left._score || right._mentions - left._mentions || left.legal_name.localeCompare(right.legal_name, "zh-CN"));
  const publicCandidates = candidates.slice(0, 8).map(({ _score, _evidence_score, _mentions, ...candidate }) => candidate);
  const registrationId = (text.match(/(?:统一社会信用代码|社会信用代码|信用代码)\s*[:：]?\s*([0-9A-Z]{18})/iu) || [])[1] || "";
  const primary = publicCandidates[0] || null;
  return {
    schema_version: IDENTITY_SCHEMA_VERSION,
    detected: Boolean(primary),
    primary,
    candidates: publicCandidates,
    registration_id: registrationId,
    status: primary ? "pending_confirmation" : "not_detected",
  };
}

export function sameCompanyIdentity(left, right) {
  const a = normalizeLegalName(left);
  const b = normalizeLegalName(right);
  return Boolean(a && b && a === b);
}

export { IDENTITY_SCHEMA_VERSION };
