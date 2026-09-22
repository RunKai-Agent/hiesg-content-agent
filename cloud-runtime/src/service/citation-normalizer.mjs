/**
 * Convert the composer output into a reader-facing body plus structured
 * citation metadata.
 *
 * The composer currently emits source lines such as `[P] ...` and `[S] ...`.
 * Those lines are useful to the audit layer but are distracting in a report.
 * This module keeps the source information in `citations` and puts a stable
 * placeholder (`{{cite:CIT-01}}`) at the end of the nearest useful sentence.
 *
 * The function is deliberately pure: it does not read the database, call a
 * model or render HTML/PDF. A later renderer can replace the placeholders
 * with superscript links and footnotes.
 */

export const CITATION_VERSION = "citation-v1";
export const CITATION_CODES = Object.freeze(["C", "P", "A", "S", "M"]);

const TAG_PATTERN = /^\s*\[([CAPSM](?:\s*\+\s*[CAPSM])*)\]\s*(.*?)\s*$/u;
const INTERNAL_LINE_PATTERN = /^(?:参考稿说明|建议填报字段|待企业确认|现有正文保留提示|填报对象|报告位置)\s*[：:]/u;
const DRAFT_HEADER_PATTERN = /^\s*【.*(?:快速参考底稿|参考稿).*】\s*$/u;
const REPORT_YEAR_LINE_PATTERN = /^(?:报告年度|填报年度|披露年度|报告年份)\s*[：:]\s*(?:19|20)\d{2}(?:\s*(?:年度|年))?(?:\s*(?:报告期间|期间)\s*[：:]\s*[^。；;]*)?$/u;
// Model/template notes may contain workflow language that is useful to the
// audit trail but should never become reader-facing report prose.
const WORKFLOW_NOISE_PATTERN = /同行(?:业)?|相近行业|原始\s*PDF|仅供参考|参考稿|底稿/iu;
const WORKFLOW_LINE_PATTERN = /^(?:参考稿(?:说明)?|参考补全依据|本(?:报告|稿).*(?:参考|复核)|.*(?:仅供参考|需以企业真实资料复核|原始\s*PDF.*参考).*)$/iu;
const MAX_LABEL = 240;
const MAX_EXCERPT = 1200;

const text = (value, max = 12000) => String(value ?? "")
  .replace(/[\u0000-\u001f]/gu, " ")
  .replace(/\s+/gu, " ")
  .trim()
  .slice(0, max);

const nonEmpty = (...values) => values.map(value => text(value, 500)).find(Boolean) || "";

function sourceCodeOf(reference = {}) {
  const code = nonEmpty(reference.code, reference.source_code, reference.sourceCode).toUpperCase();
  if (CITATION_CODES.includes(code)) return code;
  if (nonEmpty(reference.standard_id, reference.standardId, reference.clause_id, reference.clauseId)) return "S";
  if (nonEmpty(reference.company_name, reference.companyName, reference.pdf_title, reference.pdfTitle)) return "P";
  return "M";
}

function pageOf(reference = {}) {
  const raw = reference.page ?? reference.page_no ?? reference.pageNo ?? reference.page_number ?? reference.pageNumber;
  const page = Number(raw);
  return Number.isInteger(page) && page > 0 ? page : null;
}

function sourceIdOf(reference = {}) {
  return nonEmpty(
    reference.source_id,
    reference.sourceId,
    reference.report_source_id,
    reference.reportSourceId,
    reference.source_record_id,
    reference.sourceRecordId,
    reference.record_id,
    reference.recordId,
    reference.standard_id,
    reference.standardId,
  ) || null;
}

function excerptOf(reference = {}) {
  return text(
    reference.excerpt
      ?? reference.snippet
      ?? reference.clause_text
      ?? reference.clauseText
      ?? reference.text,
    MAX_EXCERPT,
  );
}

function labelOf(code, reference = {}, taggedText = "") {
  const explicit = nonEmpty(reference.label, reference.name, reference.document_title, reference.documentTitle);
  if (explicit) return explicit.slice(0, MAX_LABEL);
  if (code === "C") {
    return text(taggedText.replace(/^企业资料摘要\s*[：:]\s*/u, ""), MAX_LABEL) || "企业填报资料";
  }
  if (code === "S") {
    const standard = nonEmpty(reference.title, reference.standard_name, reference.standardName, reference.standard_id, reference.standardId);
    const clause = nonEmpty(reference.clause_id, reference.clauseId);
    return [standard, clause].filter(Boolean).join(" · ").slice(0, MAX_LABEL) || "适用披露标准";
  }
  if (code === "M") return "模板与写作规则";
  return nonEmpty(reference.company_name, reference.companyName, reference.pdf_title, reference.pdfTitle, taggedText) || "公开披露报告";
}

function statusOf(code, reference = {}) {
  if (code === "C") return "company_input";
  if (code === "M") return "internal";
  const hasLocator = Boolean(sourceIdOf(reference) || pageOf(reference) || excerptOf(reference));
  return hasLocator ? "resolved" : "pending";
}

function citationKey(code, reference, taggedText) {
  const sourceId = sourceIdOf(reference);
  const page = pageOf(reference);
  const standard = nonEmpty(reference.standard_id, reference.standardId);
  const clause = nonEmpty(reference.clause_id, reference.clauseId);
  const label = labelOf(code, reference, taggedText);
  const excerpt = excerptOf(reference);
  return [code, sourceId || "", page || "", standard, clause, label, excerpt || text(taggedText, 300)].join("|").toLowerCase();
}

function normalizeReferenceList(references) {
  if (!Array.isArray(references)) return [];
  return references
    .filter(reference => reference && typeof reference === "object")
    .map(reference => ({ ...reference, _code: sourceCodeOf(reference) }));
}

function referenceMatchesLine(reference, line) {
  const source = line.toLowerCase();
  const candidates = [
    reference.company_name,
    reference.companyName,
    reference.pdf_title,
    reference.pdfTitle,
    reference.standard_id,
    reference.standardId,
    reference.clause_id,
    reference.clauseId,
    reference.title,
  ].map(value => text(value, 240).toLowerCase()).filter(value => value.length >= 2);
  return candidates.some(value => source.includes(value));
}

function cleanVisibleText(code, value) {
  let result = text(value, 16000);
  result = result
    .replace(/（仅作参考，不代表本企业(?:已确认的)?事实）/gu, "")
    .replace(/（用于确定披露结构和要求，不代表本企业已执行）/gu, "")
    .replace(/\(仅作参考，不代表本企业(?:已确认的)?事实\)/gu, "")
    .replace(/\(用于确定披露结构和要求，不代表本企业已执行\)/gu, "")
    .trim();
  if (code === "C") return result.replace(/^企业资料摘要\s*[：:]\s*/u, "").trim();
  if (code === "M") {
    result = result
      .replace(/^(?:模板写作参考|补充建议|模型\/模板建议|模型建议)\s*[：:]\s*/u, "")
      .trim();
    if (/^(?:参考稿说明|模板披露要求|填报补充要求)\s*[：:]/u.test(result)) return "";
    if (WORKFLOW_NOISE_PATTERN.test(result)) return "";
    return result;
  }
  // P/A/S lines are source descriptions, not report prose. Their details are
  // retained in the footnote metadata and omitted from the reader-facing body.
  return "";
}

function isInternalLine(value) {
  return INTERNAL_LINE_PATTERN.test(text(value, 500));
}

function marker(id) {
  return `{{cite:${id}}}`;
}

function appendMarkers(line, ids) {
  const unique = [...new Set(ids)].filter(Boolean);
  if (!unique.length) return line;
  return `${line.trimEnd()} ${unique.map(marker).join(" ")}`.trim();
}

/**
 * Build a reader-facing body and citation metadata from one draft.
 *
 * `references` accepts the composer shape (`code`, `company_name`, `page_no`,
 * `standard_id`, `clause_id`, `title`, `excerpt`) as well as camelCase aliases.
 * Existing body text without source tags is returned unchanged. If references
 * are supplied for such legacy text, they are preserved as unbound citations
 * rather than guessing which sentence they support.
 */
export function buildCitationBundle({
  content = "",
  body = "",
  references = [],
  sourceCodes = [],
  pendingFields = [],
  reviewStatus = "pending_review",
} = {}) {
  const source = String(content || body || "").replace(/\r/gu, "");
  const referencesList = normalizeReferenceList(references);
  const referenceQueues = new Map();
  for (const reference of referencesList) {
    const queue = referenceQueues.get(reference._code) || [];
    queue.push(reference);
    referenceQueues.set(reference._code, queue);
  }
  const consumedReferences = new Set();
  const citations = [];
  const citationByKey = new Map();
  const usedCitationIds = new Set();
  const orphanCitations = [];
  let nextNumber = 1;

  const createCitation = (code, taggedText = "", reference = null) => {
    const key = citationKey(code, reference || {}, taggedText);
    const existing = citationByKey.get(key);
    if (existing) return existing.id;
    const id = `CIT-${String(nextNumber++).padStart(2, "0")}`;
    const citation = {
      id,
      code,
      label: labelOf(code, reference || {}, taggedText),
      page: pageOf(reference || {}),
      status: statusOf(code, reference || {}),
      source_id: sourceIdOf(reference || {}),
      report_source_id: nonEmpty(reference?.report_source_id, reference?.reportSourceId) || null,
      standard_id: nonEmpty(reference?.standard_id, reference?.standardId) || null,
      clause_id: nonEmpty(reference?.clause_id, reference?.clauseId) || null,
      // Optional structured-output linkage. Quick/reference drafts do not
      // provide these fields, so this remains backwards compatible while
      // deep-mode evidence_ids can be traced into citation_payload.
      evidence_id: reference?.evidence_id ?? reference?.evidenceId ?? null,
      evidence_type: nonEmpty(reference?.evidence_type, reference?.evidenceType) || null,
      section_heading: nonEmpty(reference?.section_heading, reference?.sectionHeading) || null,
      table_reference: nonEmpty(reference?.table_reference, reference?.tableReference) || null,
      locator: nonEmpty(reference?.locator) || null,
      excerpt: excerptOf(reference || {}) || null,
      visible: code !== "M",
    };
    citations.push(citation);
    citationByKey.set(key, citation);
    return id;
  };

  const referenceForLine = (code, line) => {
    const queue = referenceQueues.get(code) || [];
    const available = queue.filter(reference => !consumedReferences.has(reference));
    const match = available.find(reference => referenceMatchesLine(reference, line)) || available[0] || null;
    if (match) consumedReferences.add(match);
    return match;
  };

  const outputLines = [];
  const pendingCitationIds = [];
  let lastKeptIndex = -1;
  const queueCitation = id => {
    if (id && !pendingCitationIds.includes(id)) pendingCitationIds.push(id);
  };
  const keepLine = (line, ids = []) => {
    const allIds = [...pendingCitationIds, ...ids];
    pendingCitationIds.length = 0;
    const visible = appendMarkers(line, allIds);
    outputLines.push(visible);
    lastKeptIndex = outputLines.length - 1;
    allIds.forEach(id => usedCitationIds.add(id));
  };

  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      outputLines.push("");
      continue;
    }
    if (DRAFT_HEADER_PATTERN.test(line)) continue;
    if (REPORT_YEAR_LINE_PATTERN.test(line)) continue;
    const tagged = line.match(TAG_PATTERN);
    if (tagged) {
      const codes = tagged[1].toUpperCase().split(/\s*\+\s*/u).filter(code => CITATION_CODES.includes(code));
      const taggedText = tagged[2];
      const ids = codes.map(code => createCitation(code, taggedText, referenceForLine(code, taggedText)));
      const cleaned = codes.map(code => cleanVisibleText(code, taggedText)).find(Boolean) || "";
      if (cleaned) keepLine(cleaned, ids);
      else ids.forEach(queueCitation);
      continue;
    }
    if (WORKFLOW_LINE_PATTERN.test(line)) continue;
    if (isInternalLine(line)) continue;
    keepLine(line);
  }

  // Source-only lines at the end are attached to the last useful sentence.
  // If the old text contains no useful sentence at all, leave them explicitly
  // orphaned instead of putting a citation into an otherwise empty body.
  if (pendingCitationIds.length && lastKeptIndex >= 0) {
    outputLines[lastKeptIndex] = appendMarkers(outputLines[lastKeptIndex], pendingCitationIds);
    pendingCitationIds.forEach(id => usedCitationIds.add(id));
    pendingCitationIds.length = 0;
  }

  // Preserve references supplied by the composer even when a legacy body has
  // no source tags. They remain auditable but are not guessed onto a sentence.
  for (const reference of referencesList) {
    if (consumedReferences.has(reference)) continue;
    const code = reference._code;
    const id = createCitation(code, "", reference);
    if (!orphanCitations.includes(id)) orphanCitations.push(id);
  }
  for (const id of citations.map(citation => citation.id)) {
    if (!usedCitationIds.has(id) && !orphanCitations.includes(id)) orphanCitations.push(id);
  }

  const normalizedPending = Array.isArray(pendingFields)
    ? [...new Set(pendingFields.map(value => text(value, 240)).filter(Boolean))]
    : [];
  const normalizedSourceCodes = [...new Set([
    ...(Array.isArray(sourceCodes) ? sourceCodes : []),
    ...citations.map(citation => citation.code),
  ].map(value => text(value, 8).toUpperCase()).filter(code => CITATION_CODES.includes(code)))];
  const cleanedBody = outputLines.join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  return {
    citation_version: CITATION_VERSION,
    body: cleanedBody,
    citations,
    source_codes: normalizedSourceCodes,
    pending_fields: normalizedPending,
    review_status: text(reviewStatus, 40) || "pending_review",
    orphan_citations: orphanCitations,
  };
}

export const normalizeCitationBundle = buildCitationBundle;

export default { buildCitationBundle, normalizeCitationBundle, CITATION_VERSION, CITATION_CODES };
