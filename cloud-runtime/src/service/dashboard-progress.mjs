import { completeReportItems, finalizeReportRow } from './report-visibility.mjs';

// Count only known disclosure items; content, answers and populated tables
// represent one completed item even when more than one is present.
export function calculateDashboardProgress({ templates = [], rows = [], inputs = [], tables = [] } = {}) {
  const known = new Set(templates.map(item => String(item.id)));
  const inputById = new Map(), tableById = new Map();
  for (const input of inputs) {
    const key = String(input.item_id);
    if (!inputById.has(key)) inputById.set(key, []);
    inputById.get(key).push(input);
  }
  for (const table of tables) {
    const value = table.table_data || table.table || {};
    tableById.set(String(table.item_id), Array.isArray(value) ? { columns: ['metric', 'value'], rows: value } : value);
  }
  const entries = completeReportItems(rows, inputs, tables, templates);
  let filled = 0;
  for (const row of entries) {
    const key = String(row.item_id);
    if (known.has(key) && finalizeReportRow({ ...row, inputs: inputById.get(key) || [], table_data: tableById.get(key) || row.table_data || {} })) filled++;
  }
  const total = known.size;
  return { filled, total, percent: total ? Math.round(filled * 100 / total) : 0 };
}
