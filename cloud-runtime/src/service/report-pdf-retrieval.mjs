import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PDF_PAGE_INDEX_PATH = path.resolve(
  SERVICE_DIR,
  "../../../tasks/mainline-20260831/data/pdf-page-index.jsonl",
);
export const BUNDLED_PDF_PAGE_INDEX_PATH = path.resolve(
  SERVICE_DIR,
  "../../runtime-fixtures/pdf-page-index.jsonl",
);
export const PDF_PAGE_INDEX_PATH = process.env.ESG_PDF_PAGE_INDEX_PATH || DEFAULT_PDF_PAGE_INDEX_PATH;

let cachedIndex;
let cachedIndexPath;

export const REFERENCE_FALLBACK_ROUTE = [
  "peer_industry",
  "adjacent_industry",
  "standard_requirement",
  "model_suggested",
];
export const REFERENCE_SOURCE_CODES = Object.freeze({
  peer_industry: "P",
  adjacent_industry: "A",
  standard_requirement: "S",
  model_suggested: "M",
});
const DEFAULT_ADJACENT_INDUSTRIES = Object.freeze({
  制造业: ["能源", "科技"],
  能源: ["制造业", "科技"],
  医药: ["科技", "制造业"],
  科技: ["制造业", "金融"],
  金融: ["科技", "制造业"],
});

const normalize = value => String(value ?? "")
  .replace(/[\u0000-\u001f]/g, " ")
  .replace(/\s+/gu, " ")
  .trim();

function parseLine(line, lineNumber) {
  try {
    const row = JSON.parse(line);
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const reportSourceId = normalize(row.report_source_id);
    const companyName = normalize(row.company_name);
    const industry = normalize(row.industry);
    const pageNo = Number(row.page_no);
    const totalPages = Number(row.total_pages);
    const text = normalize(row.text);
    if (!reportSourceId || !companyName || !industry || !Number.isInteger(pageNo) || pageNo < 1) return null;
    return {
      report_source_id: reportSourceId,
      company_name: companyName,
      industry,
      page_no: pageNo,
      total_pages: Number.isInteger(totalPages) && totalPages > 0 ? totalPages : null,
      pdf_title: normalize(row.pdf_title),
      text,
      char_count: Number.isFinite(Number(row.char_count)) ? Number(row.char_count) : text.length,
      is_image_page: row.is_image_page === true,
      native_pdf_required: row.native_pdf_required === true,
      _line_number: lineNumber,
    };
  } catch {
    return null;
  }
}

/**
 * Read the page index once and retain only its structured page records.
 * This is intentionally file-backed and read-only; no database or parser is
 * involved. A custom path is supported for deployments that mount the index.
 */
export async function loadPdfPageIndex({ filePath = PDF_PAGE_INDEX_PATH, refresh = false } = {}) {
  const requestedPath = path.resolve(filePath);
  if (!refresh && cachedIndex && cachedIndexPath === requestedPath) return cachedIndex;
  const candidates = requestedPath === path.resolve(DEFAULT_PDF_PAGE_INDEX_PATH)
    ? [requestedPath, path.resolve(BUNDLED_PDF_PAGE_INDEX_PATH)]
    : [requestedPath];
  let resolvedPath = requestedPath;
  let raw;
  let lastError;
  for (const candidate of candidates) {
    try {
      raw = await fs.readFile(candidate, "utf8");
      resolvedPath = candidate;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (raw === undefined) throw lastError;
  const rows = [];
  for (const [index, line] of raw.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    const row = parseLine(line, index + 1);
    if (row) rows.push(row);
  }
  if (!filePath || requestedPath === path.resolve(PDF_PAGE_INDEX_PATH)) {
    cachedIndex = rows;
    cachedIndexPath = requestedPath;
  }
  return rows;
}

function queryTerms(disclosureItem, keywords) {
  const values = [disclosureItem, ...(Array.isArray(keywords) ? keywords : [])]
    .map(normalize)
    .filter(value => value.length >= 2);
  const terms = new Map();
  const add = (term, weight) => {
    const value = normalize(term).toLowerCase();
    if (value.length < 2) return;
    terms.set(value, Math.max(weight, terms.get(value) || 0));
  };
  for (const value of values) {
    add(value, value.length >= 3 ? 5 : 3);
    for (const token of value.match(/[a-z0-9_]{2,}/giu) || []) add(token, 4);
    const chinese = value.replace(/[^\u4e00-\u9fff]/gu, "");
    for (let index = 0; index < chinese.length - 1; index += 1) add(chinese.slice(index, index + 2), 1);
  }
  return [...terms.entries()].map(([term, weight]) => ({ term, weight }));
}

function scorePage(row, terms) {
  const source = `${row.pdf_title} ${row.text}`.toLowerCase();
  let score = 0;
  const matchedTerms = [];
  for (const { term, weight } of terms) {
    if (!source.includes(term)) continue;
    matchedTerms.push(term);
    let occurrences = 0;
    let cursor = 0;
    while ((cursor = source.indexOf(term, cursor)) >= 0 && occurrences < 4) {
      occurrences += 1;
      cursor += term.length;
    }
    score += weight * Math.min(occurrences, 3);
  }
  return { score, matchedTerms };
}

function snippetFor(row, matchedTerms, maxLength = 600) {
  const text = normalize(row.text);
  if (!text) return "";
  const lower = text.toLowerCase();
  const position = matchedTerms
    .map(term => lower.indexOf(term.toLowerCase()))
    .filter(position => position >= 0)
    .sort((left, right) => left - right)[0] ?? 0;
  const startsWithEllipsis = position > 180;
  const start = Math.max(0, Math.min(position - 180, text.length - maxLength));
  const endsWithEllipsis = start + maxLength < text.length;
  const prefix = startsWithEllipsis ? "…" : "";
  const suffix = endsWithEllipsis ? "…" : "";
  const budget = Math.max(1, maxLength - prefix.length - suffix.length);
  const snippet = text.slice(start, start + budget).trim();
  return `${prefix}${snippet}${suffix}`.slice(0, maxLength);
}

/**
 * Retrieve same-industry page snippets for draft/reference use.
 * Returned pages retain report_source_id and page_no so the caller can show
 * a source page without treating a peer report as the customer's fact.
 */
export async function retrieveIndustryPdfPages({ industry, disclosureItem = "", keywords = [], topK = 5, filePath } = {}) {
  const normalizedIndustry = normalize(industry);
  const terms = queryTerms(disclosureItem, keywords);
  const limit = Math.max(1, Math.min(20, Number(topK) || 5));
  if (!normalizedIndustry || terms.length === 0) {
    return { industry: normalizedIndustry, disclosure_item: normalize(disclosureItem), topK: limit, total_matches: 0, results: [] };
  }
  const index = await loadPdfPageIndex({ filePath });
  const candidates = [];
  for (const row of index) {
    if (row.industry !== normalizedIndustry || !row.text) continue;
    const { score, matchedTerms } = scorePage(row, terms);
    if (score <= 0) continue;
    candidates.push({
      report_source_id: row.report_source_id,
      company_name: row.company_name,
      industry: row.industry,
      page_no: row.page_no,
      total_pages: row.total_pages,
      pdf_title: row.pdf_title,
      score,
      matched_terms: matchedTerms,
      snippet: snippetFor(row, matchedTerms),
      source_page: {
        report_source_id: row.report_source_id,
        page_no: row.page_no,
        total_pages: row.total_pages,
        company_name: row.company_name,
      },
      content_role: "peer_industry_reference",
      data_status: "reference_only",
    });
  }
  candidates.sort((left, right) => right.score - left.score || left.page_no - right.page_no || left.report_source_id.localeCompare(right.report_source_id));
  return {
    industry: normalizedIndustry,
    disclosure_item: normalize(disclosureItem),
    keywords: (Array.isArray(keywords) ? keywords : []).map(normalize).filter(Boolean),
    topK: limit,
    total_matches: candidates.length,
    results: candidates.slice(0, limit),
  };
}

export function getAdjacentIndustries(industry, explicitIndustries = []) {
  const normalizedIndustry = normalize(industry);
  const candidates = explicitIndustries.length ? explicitIndustries : DEFAULT_ADJACENT_INDUSTRIES[normalizedIndustry] || [];
  return [...new Set(candidates.map(normalize).filter(value => value && value !== normalizedIndustry))];
}

/**
 * Select the first usable reference layer without promoting non-company data.
 * `standard_requirement` and `model_suggested` are availability signals only;
 * they do not contain enterprise facts. Strict mode disables every reference
 * layer and leaves the caller with company facts/pending fields.
 */
export function buildReferenceFallbackPlan({
  referenceMode = "reference",
  companyFactCount = 0,
  peerResultCount = 0,
  adjacentResultCount = 0,
  standardResultCount = 0,
} = {}) {
  const strict = String(referenceMode).toLowerCase() === "strict";
  const counts = {
    peer_industry: Math.max(0, Number(peerResultCount) || 0),
    adjacent_industry: Math.max(0, Number(adjacentResultCount) || 0),
    standard_requirement: Math.max(0, Number(standardResultCount) || 0),
    model_suggested: 1,
  };
  const stages = REFERENCE_FALLBACK_ROUTE.map(id => ({
    id,
    source_code: REFERENCE_SOURCE_CODES[id],
    available: counts[id] > 0,
    enabled: !strict,
    result_count: counts[id],
  }));
  const selectedStage = strict
    ? (Number(companyFactCount) > 0 ? "company_verified" : "company_pending")
    : stages.find(stage => stage.enabled && stage.available)?.id || "model_suggested";
  return {
    version: "reference-fallback-v1",
    mode: strict ? "strict_company_facts" : "full_reference",
    route: REFERENCE_FALLBACK_ROUTE.join(" -> "),
    stage_order: [...REFERENCE_FALLBACK_ROUTE],
    selected_stage: selectedStage,
    company_fact_count: Math.max(0, Number(companyFactCount) || 0),
    source_codes: { ...REFERENCE_SOURCE_CODES },
    stages,
  };
}

/**
 * Retrieve peer pages first, then retry the same lexical query in explicitly
 * adjacent industries. The result keeps a stage/source code for audit and
 * leaves standard/model fallback decisions to the caller's plan.
 */
export async function retrieveIndustryReferencePages({
  industry,
  adjacentIndustries = [],
  disclosureItem = "",
  keywords = [],
  topK = 5,
  filePath,
} = {}) {
  const normalizedIndustry = normalize(industry);
  const peer = await retrieveIndustryPdfPages({ industry: normalizedIndustry, disclosureItem, keywords, topK, filePath });
  if (peer.results.length > 0) {
    return {
      ...peer,
      reference_stage: "peer_industry",
      source_code: REFERENCE_SOURCE_CODES.peer_industry,
      fallback_used: false,
      adjacent_industries: getAdjacentIndustries(normalizedIndustry, adjacentIndustries),
      peer_match_count: peer.results.length,
    };
  }
  const adjacent = getAdjacentIndustries(normalizedIndustry, adjacentIndustries);
  const limit = peer.topK;
  const candidates = [];
  for (const adjacentIndustry of adjacent) {
    const result = await retrieveIndustryPdfPages({ industry: adjacentIndustry, disclosureItem, keywords, topK: limit, filePath });
    candidates.push(...result.results.map(row => ({
      ...row,
      reference_stage: "adjacent_industry",
      source_code: REFERENCE_SOURCE_CODES.adjacent_industry,
      matched_industry: adjacentIndustry,
    })));
    if (candidates.length >= limit) break;
  }
  candidates.sort((left, right) => right.score - left.score || left.page_no - right.page_no || left.report_source_id.localeCompare(right.report_source_id));
  return {
    ...peer,
    total_matches: candidates.length,
    results: candidates.slice(0, limit),
    reference_stage: candidates.length ? "adjacent_industry" : "none",
    source_code: candidates.length ? REFERENCE_SOURCE_CODES.adjacent_industry : null,
    fallback_used: true,
    adjacent_industries: adjacent,
    peer_match_count: 0,
  };
}
