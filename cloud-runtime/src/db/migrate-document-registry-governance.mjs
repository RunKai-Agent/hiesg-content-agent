// 文档注册表治理补齐：默认 dry-run，只有显式 --apply 才连接数据库写入。
// 迁移仅创建一对一治理表并 upsert 推导字段，不删除、不覆盖 document_registry 原始元数据。

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveRegistryGovernance } from "./document-registry-governance.mjs";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const inputIndex = args.findIndex(arg => arg === "--input");
const inputPath = inputIndex >= 0 ? args[inputIndex + 1] : "";
const asOfIndex = args.findIndex(arg => arg === "--as-of");
const asOfDate = asOfIndex >= 0 ? args[asOfIndex + 1] : undefined;

const schemaSql = `
CREATE TABLE IF NOT EXISTS document_governance (
  record_id VARCHAR(200) PRIMARY KEY REFERENCES document_registry(record_id) ON DELETE CASCADE,
  content_layer VARCHAR(32) NOT NULL DEFAULT 'unclassified',
  retrieval_policy VARCHAR(64) NOT NULL DEFAULT 'blocked_unreviewed',
  training_policy VARCHAR(64) NOT NULL DEFAULT 'blocked_unreviewed',
  version_status VARCHAR(32) NOT NULL DEFAULT 'unknown',
  version_notes TEXT NOT NULL DEFAULT '',
  rights_holder TEXT,
  permitted_use VARCHAR(64) NOT NULL DEFAULT 'review_required',
  attribution_text TEXT,
  license_review_date DATE,
  license_basis VARCHAR(80) NOT NULL DEFAULT 'unreviewed',
  canonical_record_id VARCHAR(200) REFERENCES document_registry(record_id),
  duplicate_role VARCHAR(32) NOT NULL DEFAULT 'unique',
  duplicate_basis VARCHAR(32) NOT NULL DEFAULT 'none',
  industry_codes TEXT[] NOT NULL DEFAULT '{}',
  industry_names TEXT[] NOT NULL DEFAULT '{}',
  industry_mapping_status VARCHAR(32) NOT NULL DEFAULT 'unmapped',
  jurisdiction VARCHAR(120),
  regulator VARCHAR(200),
  listing_board VARCHAR(80),
  parser_status VARCHAR(32) NOT NULL DEFAULT 'not_run',
  parser_quality VARCHAR(32) NOT NULL DEFAULT 'unassessed',
  manual_override BOOLEAN NOT NULL DEFAULT FALSE,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_document_governance_retrieval ON document_governance (retrieval_policy, content_layer);
CREATE INDEX IF NOT EXISTS idx_document_governance_training ON document_governance (training_policy, content_layer);
CREATE INDEX IF NOT EXISTS idx_document_governance_version ON document_governance (version_status, license_basis);
CREATE INDEX IF NOT EXISTS idx_document_governance_duplicate ON document_governance (duplicate_role, canonical_record_id);
CREATE INDEX IF NOT EXISTS idx_document_governance_industry ON document_governance USING GIN (industry_codes);
`;

const selectColumns = [
  "record_id", "source_category", "filename", "source_scope", "source_status", "asset_role", "recommended_use",
  "risk_flags", "sha256", "duplicate_group", "version_label", "effective_date", "expiry_date", "is_current", "license_status", "file_kind",
];
const governanceColumns = [
  "record_id", "content_layer", "retrieval_policy", "training_policy", "version_status", "version_notes", "permitted_use", "license_basis",
  "canonical_record_id", "duplicate_role", "duplicate_basis", "industry_codes", "industry_names", "industry_mapping_status",
  "jurisdiction", "regulator", "listing_board", "parser_status", "parser_quality",
];

function parseJsonl(raw) {
  return raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); }
    catch (error) { throw new Error(`第 ${index + 1} 行 JSON 无法解析：${error.message}`); }
  });
}

async function readRowsFromInput() {
  if (!inputPath) return null;
  const raw = await fs.readFile(path.resolve(inputPath), "utf8");
  return parseJsonl(raw);
}

function summarize(rows, governance) {
  const count = values => values.reduce((result, value) => {
    const key = String(value || "");
    result[key] = (result[key] || 0) + 1;
    return result;
  }, {});
  const duplicateGroups = new Set(governance.filter(row => row.duplicate_basis !== "none").map(row => row.canonical_record_id));
  console.log(`[GOVERNANCE] 记录数：${rows.length}`);
  console.log(`[GOVERNANCE] 内容层：${JSON.stringify(count(governance.map(row => row.content_layer)))}`);
  console.log(`[GOVERNANCE] 检索策略：${JSON.stringify(count(governance.map(row => row.retrieval_policy)))}`);
  console.log(`[GOVERNANCE] 训练策略：${JSON.stringify(count(governance.map(row => row.training_policy)))}`);
  console.log(`[GOVERNANCE] 版本状态：${JSON.stringify(count(governance.map(row => row.version_status)))}`);
  console.log(`[GOVERNANCE] 行业映射：${JSON.stringify(count(governance.map(row => row.industry_mapping_status)))}`);
  console.log(`[GOVERNANCE] 重复候选组：${duplicateGroups.size}`);
  console.log(`[GOVERNANCE] 模式：${apply ? "写入数据库" : "仅推导与校验（默认，不写入）"}`);
}

async function loadRowsFromDatabase(client) {
  const result = await client.query(`SELECT ${selectColumns.join(", ")} FROM document_registry ORDER BY record_id`);
  return result.rows;
}

async function upsertGovernance(client, rows) {
  await client.query(schemaSql);
  const placeholders = governanceColumns.map((_, index) => `$${index + 1}`).join(", ");
  const updateColumns = governanceColumns.filter(column => column !== "record_id").map(column => {
    if (["content_layer", "retrieval_policy", "training_policy", "version_status", "permitted_use", "license_basis", "duplicate_role", "duplicate_basis", "industry_mapping_status", "parser_status", "parser_quality"].includes(column)) {
      return `${column} = CASE WHEN NOT document_governance.manual_override THEN EXCLUDED.${column} ELSE document_governance.${column} END`;
    }
    return `${column} = CASE WHEN NOT document_governance.manual_override THEN EXCLUDED.${column} ELSE document_governance.${column} END`;
  }).join(", ");
  const statement = `INSERT INTO document_governance (${governanceColumns.join(", ")}) VALUES (${placeholders}) ON CONFLICT (record_id) DO UPDATE SET ${updateColumns}, updated_at = NOW()`;
  for (const row of rows) {
    await client.query(statement, governanceColumns.map(column => row[column] ?? null));
  }
}

const inputRows = await readRowsFromInput();
let client;
let sourceRows = inputRows;
try {
  if (!sourceRows) {
    const { default: POOL } = await import("./pool.mjs");
    client = await POOL.connect();
    sourceRows = await loadRowsFromDatabase(client);
  }
  const governanceRows = deriveRegistryGovernance(sourceRows, { asOfDate });
  summarize(sourceRows, governanceRows);
  if (!apply) process.exit(0);
  if (!client) {
    const { default: POOL } = await import("./pool.mjs");
    client = await POOL.connect();
  }
  await client.query("BEGIN");
  await upsertGovernance(client, governanceRows);
  await client.query("COMMIT");
  console.log(`[GOVERNANCE] 已写入或更新 ${governanceRows.length} 条治理记录`);
} catch (error) {
  if (client) await client.query("ROLLBACK").catch(() => {});
  console.error(`[GOVERNANCE] 迁移失败：${error.message}`);
  process.exitCode = 1;
} finally {
  if (client) {
    const pool = client.release?.();
    void pool;
    const { default: POOL } = await import("./pool.mjs").catch(() => ({ default: null }));
    if (POOL) await POOL.end();
  }
}

