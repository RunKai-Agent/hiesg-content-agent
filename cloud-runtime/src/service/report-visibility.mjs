const PLACEHOLDER = /【(?:待补充|待确认|待核验|请填写)[^】]*】/u;

const text = value => String(value ?? "").trim();

export function reportItemText(row = {}) {
  const paragraphs = text(row.content).split(/\n+/u).map(value => value.trim()).filter(value => value && !PLACEHOLDER.test(value));
  if (paragraphs.length) return paragraphs.join("\n");
  const inputs = Array.isArray(row.inputs) ? row.inputs : [];
  return inputs.map(input => {
    const answer = text(input.answer);
    if (!answer || PLACEHOLDER.test(answer)) return "";
    const label = text(input.question_label || input.questionLabel);
    return label ? `${label}：${answer}` : answer;
  }).filter(Boolean).join("\n");
}

export function visibleTableRows(table = {}, baseline = {}) {
  return (Array.isArray(table.rows) ? table.rows : []).filter((row, index) => {
    if (!row || typeof row !== "object") return false;
    const original = (Array.isArray(baseline.rows) ? baseline.rows : [])[index] || {};
    return Object.entries(row).some(([key, value]) => {
      if (/^(metric|indicator|item|name|unit|label)$/iu.test(key)) return false;
      return text(value) !== "" && text(value) !== text(original[key]) && !PLACEHOLDER.test(text(value));
    });
  });
}

export function visibleTables(table = {}, baseline = {}) {
  const tables = Array.isArray(table?.tables) && table.tables.length ? table.tables : (table?.columns ? [table] : []);
  const originals = Array.isArray(baseline?.tables) && baseline.tables.length ? baseline.tables : (baseline?.columns ? [baseline] : []);
  return tables.map((item, index) => ({ ...item, rows: visibleTableRows(item, originals[index] || {}) })).filter(item => item.rows.length);
}

export function finalizeReportRow(row = {}) {
  const content = reportItemText(row);
  const tables = visibleTables(row.table_data || row.table || {}, row.template_table || {});
  if (!content && !tables.length) return null;
  const assets = Array.isArray(row.assets) ? row.assets.filter(asset => text(asset?.data_url || asset?.dataUrl)) : [];
  return {
    ...row,
    content,
    table_data: { tables, columns: tables[0]?.columns || [], rows: tables[0]?.rows || [] },
    assets,
  };
}

export const hasReportData = (row, table = row?.table_data, assets = row?.assets) => Boolean(finalizeReportRow({ ...row, table_data: table, assets }));
