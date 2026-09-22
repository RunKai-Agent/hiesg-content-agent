import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const inputArgIndex = args.findIndex(arg => arg === "--input");
const inputPath = inputArgIndex >= 0 ? args[inputArgIndex + 1] : "";

if (!inputPath) {
  console.error("用法：node import-document-registry.mjs --input <document_registry_screened.jsonl> [--apply]");
  process.exit(2);
}

const raw = await fs.readFile(path.resolve(inputPath), "utf8");
const records = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map((line, index) => {
  try { return JSON.parse(line); }
  catch (error) { throw new Error(`第 ${index + 1} 行 JSON 无法解析：${error.message}`); }
});

const text = value => String(value ?? "").trim();
const nullableText = value => text(value) || null;
const booleanValue = value => {
  const normalized = text(value).toLowerCase();
  if (["yes", "true", "1", "是"].includes(normalized)) return true;
  if (["no", "false", "0", "否"].includes(normalized)) return false;
  return null;
};
const numberValue = value => {
  const normalized = text(value);
  return normalized && /^-?\d+(?:\.\d+)?$/u.test(normalized) ? Number(normalized) : null;
};
const dateValue = value => {
  const normalized = text(value);
  return /^\d{4}-\d{2}-\d{2}$/u.test(normalized) ? normalized : null;
};
const flagsValue = value => text(value).split(/[;,|]/u).map(flag => flag.trim()).filter(Boolean);

const rows = records.map((record, index) => {
  const row = {
    record_id: text(record.record_id),
    source_category: text(record.source_category),
    filename: text(record.filename),
    relative_path: nullableText(record.relative_path),
    source_url: nullableText(record.source_url),
    file_kind: nullableText(record.file_kind),
    source_scope: nullableText(record.source_scope),
    source_status: text(record.source_status),
    asset_role: text(record.asset_role),
    evidence_tier: text(record.evidence_tier),
    recommended_use: text(record.recommended_use),
    legal_force: nullableText(record.legal_force),
    priority: nullableText(record.priority),
    risk_flags: flagsValue(record.risk_flags),
    screening_reason: nullableText(record.screening_reason),
    exists_on_disk: booleanValue(record.exists_on_disk) ?? false,
    manifest_bytes: numberValue(record.manifest_bytes),
    actual_bytes: numberValue(record.actual_bytes),
    size_match: booleanValue(record.size_match),
    sha256: nullableText(record.sha256),
    duplicate_group: nullableText(record.duplicate_group),
    retrieved_at: dateValue(record.retrieved_at),
    follow_up: nullableText(record.follow_up),
    version_label: nullableText(record.version_label),
    effective_date: dateValue(record.effective_date),
    expiry_date: dateValue(record.expiry_date),
    // 历史/版本敏感资料默认不作为现行规则；若未来确认替代关系，可在索引中显式覆盖。
    is_current: booleanValue(record.is_current) ?? !flagsValue(record.risk_flags).includes("historical_or_version_sensitive"),
    license_status: nullableText(record.license_status) || "unreviewed",
  };
  if (!row.record_id || !row.filename || !row.source_status || !row.asset_role || !row.evidence_tier || !row.recommended_use) {
    throw new Error(`第 ${index + 1} 条缺少必填字段 record_id/filename/source_status/asset_role/evidence_tier/recommended_use`);
  }
  return row;
});

console.log(`[REGISTRY] 已读取 ${rows.length} 条资料记录`);
console.log(`[REGISTRY] 下载完成 ${rows.filter(row => row.source_status === "downloaded").length} 条，metadata_only ${rows.filter(row => row.source_status === "metadata_only").length} 条`);
console.log(`[REGISTRY] 历史/版本敏感 ${rows.filter(row => row.is_current === false).length} 条，许可证未复核 ${rows.filter(row => row.license_status === "unreviewed").length} 条`);
console.log(`[REGISTRY] 模式：${apply ? "写入数据库" : "仅校验（默认，不写入）"}`);
if (!apply) process.exit(0);

const { default: POOL } = await import("./pool.mjs");
const columns = [
  "record_id", "source_category", "filename", "relative_path", "source_url", "file_kind", "source_scope", "source_status", "asset_role", "evidence_tier", "recommended_use", "legal_force", "priority", "risk_flags", "screening_reason", "exists_on_disk", "manifest_bytes", "actual_bytes", "size_match", "sha256", "duplicate_group", "retrieved_at", "follow_up", "version_label", "effective_date", "expiry_date", "is_current", "license_status",
];
const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
const updateColumns = columns.filter(column => column !== "record_id").map(column => `${column} = EXCLUDED.${column}`).join(", ");
const statement = `INSERT INTO document_registry (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT (record_id) DO UPDATE SET ${updateColumns}, updated_at = NOW()`;
const client = await POOL.connect();
try {
  await client.query("BEGIN");
  for (const row of rows) await client.query(statement, columns.map(column => row[column]));
  await client.query("COMMIT");
  console.log(`[REGISTRY] 已写入或更新 ${rows.length} 条记录`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`[REGISTRY] 写入失败：${error.message}`);
  process.exitCode = 1;
} finally {
  client.release();
  await POOL.end();
}
