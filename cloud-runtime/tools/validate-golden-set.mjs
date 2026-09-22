import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "golden-set");
const catalog = JSON.parse(await fs.readFile(path.join(root, "item-catalog.json"), "utf8"));
const goldenPath = path.join(root, "golden-set.jsonl");
const lines = (await fs.readFile(goldenPath, "utf8")).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const ids = new Set((catalog.items || []).map(item => String(item.item_id)));
const seen = new Set();
const failures = [];
for (const [index, line] of lines.entries()) {
  let row;
  try { row = JSON.parse(line); } catch { failures.push(`第 ${index + 1} 行不是合法 JSON`); continue; }
  for (const key of ["query_id", "query", "item_id", "company_id", "allowed_company_ids", "expected_hits", "forbidden_hits"]) {
    if (row[key] === undefined) failures.push(`${row.query_id || `第 ${index + 1} 行`} 缺少 ${key}`);
  }
  if (seen.has(row.query_id)) failures.push(`重复 query_id：${row.query_id}`); else seen.add(row.query_id);
  if (!ids.has(String(row.item_id))) failures.push(`${row.query_id} 使用了不存在的 item_id=${row.item_id}`);
  if (!Array.isArray(row.allowed_company_ids) || !row.allowed_company_ids.includes(row.company_id)) failures.push(`${row.query_id} allowed_company_ids 必须包含 company_id`);
  if (!Array.isArray(row.expected_hits) || row.expected_hits.some(value => typeof value !== "string" || !value.trim())) failures.push(`${row.query_id} expected_hits 格式错误`);
  if (!Array.isArray(row.forbidden_hits) || row.forbidden_hits.some(value => !value || typeof value.doc_key !== "string" || typeof value.reason !== "string")) failures.push(`${row.query_id} forbidden_hits 格式错误`);
}
const negative = lines.map(line => JSON.parse(line)).filter(row => row.expected_hits.length === 0);
const positive = lines.map(line => JSON.parse(line)).filter(row => row.expected_hits.length > 0);
const checks = [
  ["完整 192 项目录", catalog.item_count === 192 && catalog.items?.length === 192],
  ["Golden Set 至少 12 条", lines.length >= 12],
  ["覆盖正向和负向样例", positive.length > 0 && negative.length > 0],
  ["query_id 唯一且字段合法", failures.length === 0],
];
for (const [label, passed] of checks) console.log(`[${passed ? "PASS" : "FAIL"}] ${label}`);
for (const failure of failures) console.error(`[FAIL] ${failure}`);
console.log(`[SUMMARY] Golden Set 校验：${checks.filter(([, passed]) => passed).length}/${checks.length} checks passed；${lines.length} queries；正向 ${positive.length}；负向 ${negative.length}`);
process.exitCode = checks.every(([, passed]) => passed) ? 0 : 1;
