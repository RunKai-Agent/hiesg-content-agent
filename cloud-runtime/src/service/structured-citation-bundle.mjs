/**
 * Convert the deep-mode structured JSON output into the reader-facing
 * citation bundle used by the report templates.
 *
 * This adapter is intentionally separate from the quick/reference composer:
 * paragraphs and metrics keep their original evidence_ids while only
 * evidence_spans belonging to the current report are turned into footnote
 * references. Unknown IDs remain visible in evidence_links as unresolved and
 * do not get guessed onto another source.
 */

import { buildCitationBundle } from "./citation-normalizer.mjs";

const clean = (value, max = 12000) => String(value ?? "")
  .replace(/[\u0000-\u001f]/gu, " ")
  .replace(/\s+/gu, " ")
  .trim()
  .slice(0, max);

const asArray = value => Array.isArray(value) ? value : [];

function evidenceId(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function evidenceRowId(row) {
  return evidenceId(row?.id ?? row?.evidence_id ?? row?.evidenceId);
}

function evidenceReference(row, id) {
  const section = clean(row?.section_heading ?? row?.sectionHeading, 160);
  const table = clean(row?.table_reference ?? row?.tableReference, 120);
  const locator = clean(row?.locator, 240);
  const labelParts = [`本报告证据片段 #${id}`, section, table].filter(Boolean);
  return {
    code: "C",
    label: labelParts.join(" · "),
    evidence_id: id,
    source_id: row?.report_source_id ?? row?.record_id ?? null,
    report_source_id: row?.report_source_id ?? null,
    page_no: row?.page_number ?? row?.pageNo ?? null,
    section_heading: section || null,
    table_reference: table || null,
    locator: locator || null,
    evidence_type: clean(row?.evidence_type, 80) || null,
    excerpt: clean(row?.excerpt, 1200) || null,
  };
}

function evidenceIds(value) {
  return [...new Set(asArray(value).map(evidenceId).filter(Boolean))];
}

function plainStructuredText(value) {
  return clean(value, 16000)
    .replace(/\{\{\s*cite\s*:[^{}]+\}\}/giu, "")
    .trim();
}

function metricText(metric = {}) {
  const explicit = plainStructuredText(metric.text ?? metric.note);
  if (explicit) return explicit;
  const name = clean(metric.metric_name ?? metric.metricName ?? metric.metric_code ?? metric.metricCode, 180);
  if (!name) return "";
  const value = clean(metric.value, 180);
  const unit = clean(metric.unit, 80);
  const period = clean(metric.period, 120);
  const boundary = clean(metric.boundary, 180);
  const pieces = [];
  if (value) pieces.push(`为${value}${unit ? ` ${unit}` : ""}`);
  if (period) pieces.push(`统计期间为${period}`);
  if (boundary) pieces.push(`组织边界为${boundary}`);
  return `${name}${pieces.length ? pieces.join("，") : "的统计口径待补充"}。`;
}

function taggedBlock(text, ids) {
  const validIds = evidenceIds(ids);
  // A source-only C line is intentionally removed by the normalizer and its
  // citation is attached to the next useful sentence. This keeps structured
  // output prose clean while preserving one-to-many evidence links.
  const sourceLines = validIds.map(() => "[C] 企业资料摘要：").join("\n");
  return [sourceLines, text].filter(Boolean).join("\n");
}

/**
 * Build a citation bundle from deep structured output.
 *
 * The returned evidence_links is the stable audit mapping:
 * paragraphs[i].evidence_ids / metrics[i].evidence_ids -> citation_ids.
 */
export function buildStructuredCitationBundle({ parsed = {}, evidence = [], reviewStatus = "pending_review" } = {}) {
  const output = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const rows = asArray(evidence);
  const byEvidenceId = new Map(rows.map(row => [evidenceRowId(row), row]).filter(([id]) => id));
  const usedReferences = [];
  const evidenceLinks = [];
  const bodyBlocks = [];

  const addNode = ({ path, type, index, text, ids }) => {
    const normalizedText = plainStructuredText(text);
    const normalizedIds = evidenceIds(ids);
    const resolvedIds = normalizedIds.filter(id => byEvidenceId.has(id));
    const unresolvedIds = normalizedIds.filter(id => !byEvidenceId.has(id));
    const references = resolvedIds.map(id => {
      const reference = evidenceReference(byEvidenceId.get(id), id);
      usedReferences.push(reference);
      return reference;
    });
    evidenceLinks.push({
      path,
      type,
      index,
      evidence_ids: normalizedIds,
      resolved_evidence_ids: resolvedIds,
      unresolved_evidence_ids: unresolvedIds,
      citation_ids: resolvedIds.map(id => `evidence:${id}`),
    });
    if (normalizedText) bodyBlocks.push({ text: normalizedText, ids: resolvedIds, references });
  };

  asArray(output.paragraphs).forEach((paragraph, index) => addNode({
    path: `paragraphs[${index}]`,
    type: "paragraph",
    index,
    text: paragraph?.text,
    ids: paragraph?.evidence_ids,
  }));

  // Metrics are not discarded by the old renderStructuredDraft helper. They
  // receive a concise prose sentence so their evidence markers are visible
  // in the report while their original JSON remains unchanged in output_json.
  asArray(output.metrics).forEach((metric, index) => addNode({
    path: `metrics[${index}]`,
    type: "metric",
    index,
    text: metricText(metric),
    ids: metric?.evidence_ids,
  }));

  const rawContent = bodyBlocks.map(block => taggedBlock(block.text, block.ids)).join("\n\n");
  const bundle = buildCitationBundle({
    content: rawContent,
    references: usedReferences,
    sourceCodes: usedReferences.length ? ["C"] : [],
    pendingFields: asArray(output.missing_fields),
    reviewStatus,
  });
  const citationIdByEvidenceId = new Map(bundle.citations
    .map(citation => [evidenceId(citation.evidence_id), citation.id])
    .filter(([id]) => id));
  const links = evidenceLinks.map(link => ({
    ...link,
    citation_ids: link.resolved_evidence_ids.map(id => citationIdByEvidenceId.get(id)).filter(Boolean),
  }));
  return {
    ...bundle,
    bundle_type: "structured_evidence_v1",
    evidence_links: links,
    unresolved_evidence_ids: [...new Set(links.flatMap(link => link.unresolved_evidence_ids))],
  };
}

export default { buildStructuredCitationBundle };

