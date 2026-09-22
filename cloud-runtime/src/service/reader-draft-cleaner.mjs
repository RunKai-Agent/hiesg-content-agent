const CITATION_MARKER_PATTERN = /\{\{\s*cite\s*:\s*[^{}]+\s*\}\}/giu;
const DRAFT_HEADER_LINE_PATTERN = /^\s*【.*(?:快速参考底稿|参考稿).*】\s*$/u;
const REPORT_YEAR_LINE_PATTERN = /^(?:报告年度|填报年度|披露年度|报告年份)\s*[：:]\s*(?:19|20)\d{2}(?:\s*(?:年度|年))?(?:\s*(?:报告期间|期间)\s*[：:]\s*[^。；;]*)?$/u;

/**
 * Normalizes text shown to a reader or written into the report body.
 * Source metadata may remain in the generation record, but visible citation
 * tokens, draft headers and repeated report-year metadata do not belong in
 * each disclosure.
 */
export function cleanReaderDraftContent(value) {
  const source = String(value ?? "")
    .replace(CITATION_MARKER_PATTERN, "")
    .replace(/\r\n?/gu, "\n");
  const lines = source.split("\n").filter(rawLine => {
    const line = rawLine.trim();
    return !DRAFT_HEADER_LINE_PATTERN.test(line) && !REPORT_YEAR_LINE_PATTERN.test(line);
  });
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines
    .join("\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
