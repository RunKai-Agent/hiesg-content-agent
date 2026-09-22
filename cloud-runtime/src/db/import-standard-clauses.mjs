import fs from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const inputArgIndex = args.findIndex(arg => arg === "--input");
const inputPath = inputArgIndex >= 0 ? args[inputArgIndex + 1] : "";

if (!inputPath) {
  console.error("用法：node import-standard-clauses.mjs --input <standard-clause-seed.jsonl> [--apply]");
  process.exit(2);
}

const raw = await fs.readFile(path.resolve(inputPath), "utf8");
const records = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map((line, index) => {
  try { return JSON.parse(line); }
  catch (error) { throw new Error(`第 ${index + 1} 行 JSON 无法解析：${error.message}`); }
});

const text = value => String(value ?? "").trim();
const nullableText = value => text(value) || null;
const objectValue = (value, fallback) => value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
const arrayValue = value => Array.isArray(value) ? value : [];
const dateValue = value => /^\d{4}-\d{2}-\d{2}$/u.test(text(value)) ? text(value) : null;

const rows = records.map((record, index) => {
  const row = {
    standard_id: text(record.standard_id),
    clause_id: text(record.clause_id),
    title: text(record.title),
    clause_text: text(record.clause_text),
    legal_force: text(record.legal_force) || "unclassified",
    applicability: objectValue(record.applicability, {}),
    required_fields: arrayValue(record.required_fields),
    metric_schema: objectValue(record.metric_schema, {}),
    report_structure: objectValue(record.report_structure, {}),
    missing_policy: objectValue(record.missing_policy, {}),
    evidence_requirement: objectValue(record.evidence_requirement, {}),
    source_record_id: nullableText(record.source_record_id),
    version_label: text(record.version_label),
    effective_date: dateValue(record.effective_date),
    expiry_date: dateValue(record.expiry_date),
    is_current: record.is_current !== false,
  };
  if (!row.standard_id || !row.clause_id || !row.title || !row.clause_text || !row.version_label) {
    throw new Error(`第 ${index + 1} 条缺少 standard_id/clause_id/title/clause_text/version_label`);
  }
  return row;
});

const uniqueKeys = new Set(rows.map(row => `${row.standard_id}\u0000${row.clause_id}\u0000${row.version_label}`));
if (uniqueKeys.size !== rows.length) throw new Error("条款种子中存在重复的 standard_id/clause_id/version_label");
const counts = Object.fromEntries([...new Set(rows.map(row => row.standard_id))].sort().map(id => [id, rows.filter(row => row.standard_id === id).length]));
console.log(`[STANDARD_CLAUSE] 已读取 ${rows.length} 条；标准分布 ${JSON.stringify(counts)}`);
console.log(`[STANDARD_CLAUSE] 模式：${apply ? "写入数据库" : "仅校验（默认，不写入）"}`);
if (!apply) process.exit(0);

const { default: POOL } = await import("./pool.mjs");
const columns = [
  "standard_id", "clause_id", "title", "clause_text", "legal_force", "applicability", "required_fields", "metric_schema", "report_structure", "missing_policy", "evidence_requirement", "source_record_id", "version_label", "effective_date", "expiry_date", "is_current",
];
const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
const updateColumns = columns.filter(column => !["standard_id", "clause_id", "version_label"].includes(column)).map(column => `${column} = EXCLUDED.${column}`).join(", ");
const statement = `INSERT INTO standard_clauses (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT (standard_id, clause_id, version_label) DO UPDATE SET ${updateColumns}`;
const client = await POOL.connect();
try {
  await client.query("BEGIN");
  for (const row of rows) {
    const values = columns.map(column => ["applicability", "required_fields", "metric_schema", "report_structure", "missing_policy", "evidence_requirement"].includes(column) ? JSON.stringify(row[column]) : row[column]);
    await client.query(statement, values);
  }
  await client.query("COMMIT");
  console.log(`[STANDARD_CLAUSE] 已写入或更新 ${rows.length} 条标准条款；未删除既有记录`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`[STANDARD_CLAUSE] 写入失败：${error.message}`);
  process.exitCode = 1;
} finally {
  client.release();
  await POOL.end();
}
