const MAX_TABLES = 8;
const MAX_COLUMNS = 8;
const MAX_ROWS = 80;

const compact = (value, limit = 500) => String(value ?? "")
  .replace(/<br\s*\/?\s*>/giu, " / ")
  .replace(/^[`*_~\s]+|[`*_~\s]+$/gu, "")
  .replace(/\s+/gu, " ")
  .trim()
  .slice(0, limit);

function splitMarkdownRow(line) {
  let source = String(line ?? "").trim();
  if (source.startsWith("|")) source = source.slice(1);
  if (source.endsWith("|")) source = source.slice(0, -1);
  const cells = [];
  let cell = "";
  let escaped = false;
  for (const char of source) {
    if (char === "|" && !escaped) {
      cells.push(compact(cell));
      cell = "";
      continue;
    }
    if (char === "\\" && !escaped) {
      escaped = true;
      cell += char;
      continue;
    }
    escaped = false;
    cell += char;
  }
  cells.push(compact(cell));
  return cells.map(value => value.replace(/\\\|/gu, "|"));
}

function isMarkdownRow(line) {
  const source = String(line ?? "").trim();
  return source.includes("|") && !source.startsWith("###");
}

function isSeparatorRow(line) {
  const cells = splitMarkdownRow(line);
  return cells.length > 1 && cells.every(cell => /^:?-{3,}:?$/u.test(cell.replace(/\s/gu, "")));
}

function canonicalColumnKey(label, index, used) {
  const source = compact(label, 120).toLowerCase();
  const mappings = [
    ["metric", /指标|披露项|项目|事项|类别|类型|对象|环节|污染物|能源品种/u],
    ["value", /数值|数据|数量|总量|金额|比例|比率|覆盖率|频次|次数|结果|报告期值/u],
    ["unit", /单位|计量/u],
    ["series", /期间|年度|年份|时间|分组|范围|边界/u],
    ["note", /口径|备注|说明|来源|频率|责任|用途/u],
  ];
  const canonical = mappings.find(([, pattern]) => pattern.test(source))?.[0];
  const ascii = source.replace(/[^a-z0-9]+/gu, "_").replace(/^_+|_+$/gu, "");
  const base = canonical || ascii || `column_${index + 1}`;
  let key = base;
  let suffix = 2;
  while (used.has(key)) key = `${base}_${suffix++}`;
  used.add(key);
  return key;
}

function captionFromLine(line) {
  const source = compact(String(line ?? "").replace(/^#{1,6}\s*/u, ""), 200);
  if (!source || source.length > 100) return "";
  const title = source.replace(/[：:]$/u, "").trim();
  return /(?:统计表|数据表|指标表|明细表|情况表|一览表|表\s*\d+|表)$/u.test(title)
    ? title
    : "";
}

function parseTable(lines, start, itemId, itemTitle, tableIndex) {
  if (!isMarkdownRow(lines[start]) || !isSeparatorRow(lines[start + 1])) return null;
  const group = [lines[start], lines[start + 1]];
  let end = start + 2;
  while (end < lines.length && isMarkdownRow(lines[end])) {
    group.push(lines[end]);
    end += 1;
  }
  const headers = splitMarkdownRow(group[0]).slice(0, MAX_COLUMNS);
  if (headers.length < 2) return null;
  const used = new Set();
  const columns = headers.map((label, index) => ({
    key: canonicalColumnKey(label, index, used),
    label: compact(label, 80) || `字段 ${index + 1}`,
  }));
  const rows = group.slice(2, MAX_ROWS + 2).map(line => {
    const cells = splitMarkdownRow(line);
    return Object.fromEntries(columns.map((column, index) => [column.key, compact(cells[index], 500)]));
  }).filter(row => Object.values(row).some(Boolean));
  const caption = captionFromLine(lines[start - 1]);
  const safeItemId = String(itemId || "item").replace(/[^a-zA-Z0-9_.-]/gu, "_");
  const fallbackName = compact(itemTitle, 80).replace(/[。；;：:]+$/u, "");
  return {
    start: caption ? start - 1 : start,
    end,
    table: {
      id: `${safeItemId || "item"}-generated-${tableIndex + 1}`,
      name: caption || `${fallbackName || "本项"}数据表${tableIndex ? `（${tableIndex + 1}）` : ""}`,
      columns,
      rows,
    },
  };
}

/**
 * Separates Markdown tables emitted by the text model from report prose.
 * The prose remains suitable for the main editor, while every valid table is
 * returned in the same structured shape used by report_tables.
 */
export function splitGeneratedDraftStructure(value, { itemId = "item", itemTitle = "" } = {}) {
  const lines = String(value ?? "").replace(/\r\n?/gu, "\n").split("\n");
  const tables = [];
  const removed = new Set();
  for (let index = 0; index < lines.length && tables.length < MAX_TABLES; index += 1) {
    const parsed = parseTable(lines, index, itemId, itemTitle, tables.length);
    if (!parsed) continue;
    tables.push(parsed.table);
    for (let lineIndex = parsed.start; lineIndex < parsed.end; lineIndex += 1) removed.add(lineIndex);
    index = parsed.end - 1;
  }
  const content = lines
    .filter((_, index) => !removed.has(index))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  const tableData = tables.length
    ? { tables, columns: tables[0].columns, rows: tables[0].rows }
    : null;
  return { content, tableData, tableCount: tables.length };
}
