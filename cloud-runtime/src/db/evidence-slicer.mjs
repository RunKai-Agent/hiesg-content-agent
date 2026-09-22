import crypto from "node:crypto";

// 证据切片只负责确定性文本处理，不调用模型、不访问网络、不读写数据库。
// 数据库落库由 slice-report-sources.mjs 在显式 --apply 时完成。
export const SUPPORTED_EXTENSIONS = new Set(["txt", "md", "html", "htm", "json", "csv"]);
export const EXTENSION_POINTS = new Set(["pdf", "docx", "xlsx"]);
export const DEFAULT_MAX_SEGMENT_CHARS = 1800;
export const DEFAULT_MIN_SEGMENT_CHARS = 4;
export const DEFAULT_MAX_SOURCE_CHARS = 2_000_000;
export const DEFAULT_MAX_BINARY_BYTES = 50 * 1024 * 1024;

const normalizeExtension = value => String(value || "").toLowerCase().replace(/^\./u, "");
const extensionFromSource = source => normalizeExtension(source?.file_type || source?.fileType || String(source?.file_name || source?.fileName || "").split(".").pop());
const sourceIdFrom = source => String(source?.id || source?.source_id || source?.sourceId || source?.report_source_id || "").trim();
const reportIdFrom = source => String(source?.report_id || source?.reportId || "").trim();
const userIdFrom = source => source?.user_id ?? source?.userId ?? null;
const companyIdFrom = source => String(source?.company_id || source?.companyId || "").trim();
const sourceHashFrom = source => String(source?.source_sha256 || source?.sourceSha256 || source?.source_hash || source?.sourceHash || "").trim().toLowerCase();

export class UnsupportedEvidenceSourceError extends Error {
  constructor(extension) {
    super(`暂不支持 ${extension || "未知"} 文件切片；PDF/Word 请接入带页码定位的解析器后再入库。`);
    this.name = "UnsupportedEvidenceSourceError";
    this.code = "UNSUPPORTED_SOURCE_TYPE";
    this.extension = extension;
  }
}

export class InvalidEvidenceSourceError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidEvidenceSourceError";
    this.code = "INVALID_SOURCE";
  }
}

export function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function normalizeNewlines(value) {
  return String(value ?? "").replace(/\r\n?/gu, "\n").replace(/\u0000/gu, "");
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&#(x[0-9a-f]+|\d+);/giu, (_match, code) => {
      const parsed = String(code).toLowerCase().startsWith("x")
        ? Number.parseInt(String(code).slice(1), 16)
        : Number.parseInt(String(code), 10);
      return Number.isSafeInteger(parsed) ? String.fromCodePoint(parsed) : "";
    });
}

function cleanExcerpt(value) {
  return String(value || "").replace(/[ \t\f\v]+/gu, " ").trim();
}

function headingFromMarkdown(line) {
  const match = String(line || "").match(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/u);
  return match ? cleanExcerpt(match[1]) : "";
}

function splitLines(value) {
  const text = normalizeNewlines(value);
  const lines = [];
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    lines.push({ text: line, start, end });
    start = end + 1;
  }
  return { text, lines };
}

function parsePlainParagraphs(value, markdown = false) {
  const { text, lines } = splitLines(value);
  const paragraphs = [];
  let current = [];
  let lineNumber = 0;
  let sectionHeading = "";

  const flush = () => {
    if (!current.length) return;
    const raw = current.map(line => line.text).join("\n").trim();
    if (raw) {
      const leading = current[0].text.length - current[0].text.trimStart().length;
      paragraphs.push({
        text: raw,
        sectionHeading,
        start: current[0].start + leading,
        end: current.at(-1).end,
        locator: { source_coordinate: "normalized_extracted_text", line_start: current[0].lineNumber, line_end: current.at(-1).lineNumber },
      });
    }
    current = [];
  };

  for (const line of lines) {
    lineNumber += 1;
    const heading = markdown ? headingFromMarkdown(line.text) : "";
    if (heading) {
      flush();
      sectionHeading = heading;
      continue;
    }
    if (!line.text.trim()) {
      flush();
      continue;
    }
    current.push({ ...line, lineNumber });
  }
  flush();
  return { text, paragraphs };
}

function htmlToText(value) {
  const tokens = String(value || "").match(/<!--[\s\S]*?-->|<[^>]*>|[^<]+/gu) || [];
  const output = [];
  let buffer = "";
  let headingBuffer = "";
  let sectionHeading = "";
  let inHeading = false;
  let skipDepth = 0;
  let renderedOffset = 0;
  let tokenIndex = 0;

  const append = text => {
    const decoded = decodeHtmlEntities(text);
    if (!decoded || skipDepth > 0) return;
    if (inHeading) headingBuffer += decoded;
    else buffer += decoded;
  };
  const flush = () => {
    const excerpt = cleanExcerpt(buffer);
    if (excerpt) {
      const start = renderedOffset + buffer.search(/\S/u);
      output.push({ text: excerpt, sectionHeading, start: Math.max(0, start), end: renderedOffset + buffer.length, locator: { source_coordinate: "normalized_html_text", html_token_index: tokenIndex } });
      renderedOffset += buffer.length;
    }
    buffer = "";
  };

  for (const token of tokens) {
    tokenIndex += 1;
    if (token.startsWith("<!--")) continue;
    if (!token.startsWith("<")) { append(token); continue; }
    const tag = token.match(/^<\s*(\/?)\s*([a-z0-9]+)/iu);
    if (!tag) continue;
    const closing = Boolean(tag[1]);
    const name = String(tag[2]).toLowerCase();
    if (["script", "style", "noscript", "template"].includes(name)) {
      // 忽略脚本、样式和模板内容，避免把其中的伪证据或提示文本带入切片。
      if (closing) skipDepth = Math.max(0, skipDepth - 1);
      else if (!token.endsWith("/>") && !["meta", "link", "input"].includes(name)) skipDepth += 1;
      continue;
    }
    if (skipDepth > 0) continue;
    if (name.match(/^h[1-6]$/u)) {
      if (closing) {
        sectionHeading = cleanExcerpt(headingBuffer);
        headingBuffer = "";
        inHeading = false;
      } else {
        flush();
        inHeading = true;
      }
      continue;
    }
    if (inHeading && closing && name.match(/^h[1-6]$/u)) continue;
    if (["br", "hr"].includes(name)) { buffer += "\n"; flush(); continue; }
    if (["p", "div", "li", "tr", "blockquote", "pre", "section", "article", "header", "footer", "table"].includes(name)) {
      if (closing) flush();
      else if (buffer.trim()) flush();
      continue;
    }
    if (name === "td" || name === "th") {
      if (closing) buffer += "；";
      continue;
    }
  }
  flush();
  const paragraphs = output.filter(row => !row.__skipStart);
  return { text: paragraphs.map(row => row.text).join("\n\n"), paragraphs };
}

function parseCsv(value) {
  const text = normalizeNewlines(value);
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let rowStart = 0;
  let index = 0;
  const pushCell = () => { row.push(cell); cell = ""; };
  const pushRow = () => {
    pushCell();
    if (row.some(value => String(value).trim())) rows.push({ values: row, start: rowStart, end: index });
    row = [];
    rowStart = index + 1;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 2; continue; }
      quoted = !quoted; index += 1; continue;
    }
    if (!quoted && char === ",") { pushCell(); index += 1; continue; }
    if (!quoted && char === "\n") { pushRow(); index += 1; continue; }
    cell += char;
    index += 1;
  }
  if (cell || row.length) pushRow();
  if (!rows.length) return { text, paragraphs: [] };
  const headers = rows[0].values.map((value, index) => cleanExcerpt(value) || `字段 ${index + 1}`);
  const paragraphs = rows.slice(1).map((row, index) => {
    const values = row.values.map(value => cleanExcerpt(value));
    const parts = values.map((value, column) => value ? `${headers[column] || `字段 ${column + 1}`}：${value}` : "").filter(Boolean);
    return {
      text: parts.join("；"),
      sectionHeading: "CSV 数据",
      start: row.start,
      end: row.end,
      locator: { source_coordinate: "csv", row_number: index + 2, columns: headers },
    };
  }).filter(row => row.text);
  return { text, paragraphs };
}

function flattenJson(value, path = "$", output = [], depth = 0) {
  if (output.length >= 10_000 || depth > 24) return output;
  if (value === null || typeof value !== "object") {
    const rendered = typeof value === "string" ? value : JSON.stringify(value);
    if (cleanExcerpt(rendered)) output.push({ path, value: cleanExcerpt(rendered) });
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => flattenJson(entry, `${path}[${index}]`, output, depth + 1));
    return output;
  }
  Object.entries(value).forEach(([key, entry]) => flattenJson(entry, `${path}.${key}`, output, depth + 1));
  return output;
}

function parseJson(value) {
  let parsed;
  try { parsed = JSON.parse(normalizeNewlines(value)); }
  catch (error) { throw new InvalidEvidenceSourceError(`JSON 文件解析失败：${error.message}`); }
  const leaves = flattenJson(parsed);
  const paragraphs = leaves.map((leaf, index) => ({
    text: `${leaf.path}：${leaf.value}`,
    sectionHeading: "JSON 数据",
    start: index,
    end: index + 1,
    locator: { source_coordinate: "json_path", json_path: leaf.path },
  }));
  return { text: normalizeNewlines(value), paragraphs };
}

function splitLongParagraph(paragraph, maxChars) {
  const text = String(paragraph.text || "");
  if (text.length <= maxChars) return [{ ...paragraph, text }];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const boundary = text.slice(start, end).search(/[。！？；.!?;]\s*(?=[^。！？；.!?;]*$)/u);
      if (boundary >= Math.floor(maxChars * 0.45)) end = start + boundary + 1;
    }
    const chunk = text.slice(start, end).trim();
    const leading = text.slice(start, end).length - text.slice(start, end).trimStart().length;
    if (chunk) chunks.push({ ...paragraph, text: chunk, start: paragraph.start + start + leading, end: paragraph.start + end, part_index: chunks.length });
    start = end;
  }
  return chunks;
}

function parseByExtension(value, extension) {
  if (extension === "txt") return parsePlainParagraphs(value, false);
  if (extension === "md") return parsePlainParagraphs(value, true);
  if (extension === "html" || extension === "htm") return htmlToText(value);
  if (extension === "csv") return parseCsv(value);
  if (extension === "json") return parseJson(value);
  throw new UnsupportedEvidenceSourceError(extension);
}

function sourceContext(source, options = {}) {
  const sourceId = sourceIdFrom(source);
  const reportId = reportIdFrom(source);
  const extension = extensionFromSource(source);
  if (!sourceId) throw new InvalidEvidenceSourceError("缺少 report_sources.id/source_id");
  if (!reportId) throw new InvalidEvidenceSourceError(`资料 ${sourceId} 缺少 report_id，拒绝生成无归属证据`);
  if (!SUPPORTED_EXTENSIONS.has(extension) && !EXTENSION_POINTS.has(extension)) throw new UnsupportedEvidenceSourceError(extension);
  const sourceLimit = Number(options.maxSourceChars || DEFAULT_MAX_SOURCE_CHARS);
  const segmentLimit = Number(options.maxSegmentChars || DEFAULT_MAX_SEGMENT_CHARS);
  const minimum = Number(options.minSegmentChars || DEFAULT_MIN_SEGMENT_CHARS);
  const maxSourceChars = Number.isFinite(sourceLimit) && sourceLimit > 0 ? sourceLimit : DEFAULT_MAX_SOURCE_CHARS;
  const maxSegmentChars = Number.isFinite(segmentLimit) && segmentLimit >= 100 ? segmentLimit : DEFAULT_MAX_SEGMENT_CHARS;
  const minSegmentChars = Number.isFinite(minimum) && minimum >= 1 ? minimum : DEFAULT_MIN_SEGMENT_CHARS;
  return { sourceId, reportId, extension, maxSourceChars, maxSegmentChars, minSegmentChars };
}

/**
 * Build evidence_spans rows from normalized paragraph units.
 * Binary parsers use the same builder as text parsers so hashes, ownership,
 * and segment numbering remain consistent across file types.
 */
export function sliceParsedParagraphs(source, paragraphs, extensionOverride = null, options = {}) {
  const context = sourceContext(source, options);
  const extension = normalizeExtension(extensionOverride || context.extension);
  if (!SUPPORTED_EXTENSIONS.has(extension) && !EXTENSION_POINTS.has(extension)) throw new UnsupportedEvidenceSourceError(extension);
  const spans = [];
  for (const paragraph of Array.isArray(paragraphs) ? paragraphs : []) {
    for (const chunk of splitLongParagraph(paragraph, context.maxSegmentChars)) {
      const excerpt = cleanExcerpt(chunk.text);
      const canonical = excerpt.replace(/\s+/gu, " ").trim();
      if (canonical.length < context.minSegmentChars) continue;
      const segmentIndex = spans.length;
      const locator = {
        ...(chunk.locator || {}),
        source_id: context.sourceId,
        report_id: context.reportId,
        company_id: companyIdFrom(source) || null,
        source_hash: sourceHashFrom(source) || null,
        source_file_name: String(source?.file_name || source?.fileName || ""),
        source_file_type: extension,
        segment_index: segmentIndex,
        char_start: Number.isFinite(chunk.start) ? chunk.start : null,
        char_end: Number.isFinite(chunk.end) ? chunk.end : null,
        part_index: chunk.part_index ?? 0,
      };
      spans.push({
        record_id: null,
        report_source_id: context.sourceId,
        user_id: userIdFrom(source),
        report_id: context.reportId,
        segment_index: segmentIndex,
        page_number: Number.isInteger(chunk.pageNumber ?? chunk.page_number) && (chunk.pageNumber ?? chunk.page_number) > 0 ? (chunk.pageNumber ?? chunk.page_number) : null,
        table_reference: (chunk.tableReference ?? chunk.table_reference) ? String(chunk.tableReference ?? chunk.table_reference) : null,
        section_heading: cleanExcerpt(chunk.sectionHeading ?? chunk.section_heading),
        evidence_type: chunk.evidenceType ?? chunk.evidence_type ?? (extension === "csv" || extension === "xlsx" || extension === "docx" && (chunk.tableReference ?? chunk.table_reference) ? "report_source_table_row" : "report_source_text"),
        excerpt,
        locator,
        content_hash: sha256(canonical),
      });
    }
  }
  return spans;
}

export function sliceReportSource(source, options = {}) {
  const context = sourceContext(source, options);
  if (!SUPPORTED_EXTENSIONS.has(context.extension)) throw new UnsupportedEvidenceSourceError(context.extension);
  const raw = normalizeNewlines(source.extracted_text ?? source.extractedText ?? "");
  if (!raw.trim()) return [];
  if (raw.length > context.maxSourceChars) throw new InvalidEvidenceSourceError(`资料 ${context.sourceId} 提取文本超过 ${context.maxSourceChars} 字符上限`);
  const parsed = parseByExtension(raw, context.extension);
  return sliceParsedParagraphs(source, parsed.paragraphs, context.extension, options);
}

export function sliceReportSources(sources, options = {}) {
  const all = [];
  for (const source of Array.isArray(sources) ? sources : []) all.push(...sliceReportSource(source, options));
  return all.sort((a, b) => String(a.report_source_id).localeCompare(String(b.report_source_id)) || a.segment_index - b.segment_index);
}

export function sourceIdentity(source) {
  return { sourceId: sourceIdFrom(source), reportId: reportIdFrom(source), extension: extensionFromSource(source) };
}

const fatalWarning = warning => /(?:no_extractable_text|encrypted|open_failed|dependency_unavailable|parser_failed|invalid|size_limit)/iu.test(String(warning || ""));

/**
 * Decide whether parsed evidence is safe to expose to the generation layer.
 * PDF must retain page coordinates. DOCX has no stable pagination, so a
 * paragraph/table coordinate plus source hash is the auditable locator.
 */
export function assessEvidenceParseQuality({ source = {}, spans = [], warnings = [], error = null } = {}) {
  const extension = extensionFromSource(source);
  const normalizedSpans = Array.isArray(spans) ? spans : [];
  const normalizedWarnings = (Array.isArray(warnings) ? warnings : [warnings]).map(value => String(value || "")).filter(Boolean);
  const sourceHash = sourceHashFrom(source);
  const riskReasons = [];
  if (error) riskReasons.push("parser_error");
  if (!normalizedSpans.length) riskReasons.push("no_extractable_evidence");
  if (!/^[a-f0-9]{64}$/u.test(sourceHash)) riskReasons.push("source_hash_missing_or_invalid");

  if (extension === "pdf" && normalizedSpans.some(span => !Number.isInteger(span?.page_number) || span.page_number < 1)) {
    riskReasons.push("pdf_page_coordinates_missing");
  }
  if (extension === "docx" && normalizedSpans.some(span => {
    const coordinate = String(span?.locator?.source_coordinate || "");
    if (coordinate === "docx_paragraph") return !Number.isInteger(span?.locator?.paragraph_index);
    if (coordinate === "docx_table") return !Number.isInteger(span?.locator?.table_index) || !Number.isInteger(span?.locator?.row_index);
    return true;
  })) riskReasons.push("docx_structure_coordinates_missing");
  if (extension === "xlsx" && normalizedSpans.some(span => {
    const locator = span?.locator || {};
    return locator.source_coordinate !== "xlsx_cell"
      || !textCoordinate(locator.worksheet)
      || !Number.isInteger(locator.row_number)
      || !Array.isArray(locator.cells)
      || !Array.isArray(locator.cell_values);
  })) riskReasons.push("xlsx_cell_coordinates_missing");
  if (normalizedWarnings.some(fatalWarning) && !normalizedSpans.length) riskReasons.push("parser_warning_requires_review");

  const uniqueReasons = [...new Set(riskReasons)];
  const eligible = uniqueReasons.length === 0;
  const warningPenalty = normalizedWarnings.some(warning => warning !== "docx_page_number_unavailable");
  const parserQuality = eligible
    ? (extension === "pdf" && !warningPenalty ? "high" : "medium")
    : "low";
  return {
    parser_status: eligible ? "completed" : "needs_review",
    parser_quality: parserQuality,
    eligible_for_generation: eligible,
    risk_queue: !eligible,
    risk_reasons: uniqueReasons,
    span_count: normalizedSpans.length,
    located_span_count: normalizedSpans.filter(span => span?.locator?.source_coordinate).length,
    warnings: normalizedWarnings,
  };
}

function textCoordinate(value) {
  return Boolean(String(value ?? "").trim());
}
