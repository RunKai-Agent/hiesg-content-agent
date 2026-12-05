import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import POOL from "./pool.mjs";
import { ensureBillingCostPrecision } from './billing-schema.mjs';
import { ensureOnboardingSchema } from './onboarding-schema.mjs';
import { ensureHarnessSchema } from './harness-schema.mjs';
import { ensureCommercialSchema } from './commercial-schema.mjs';

const SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema.sql");
const TRAINING_SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "training-schema.sql");

async function migrateLegacyFilingData() {
  const existing = await POOL.query("SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'filing_data') AS exists");
  if (!existing.rows[0].exists) return;
  const columns = await POOL.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'filing_data'");
  const names = new Set(columns.rows.map(row => row.column_name));
  if (!names.has("report_id")) {
    await POOL.query("ALTER TABLE filing_data ADD COLUMN report_id UUID");
    const users = await POOL.query("SELECT DISTINCT user_id FROM filing_data WHERE user_id IS NOT NULL");
    for (const user of users.rows) {
      const report = await POOL.query("INSERT INTO reports (id, user_id, name) VALUES ($1,$2,$3) RETURNING id", [crypto.randomUUID(), user.user_id, "已迁移 ESG 报告"]);
      await POOL.query("UPDATE filing_data SET report_id = $1 WHERE user_id = $2", [report.rows[0].id, user.user_id]);
    }
    await POOL.query("ALTER TABLE filing_data ALTER COLUMN report_id SET NOT NULL");
  }
  if (!names.has("guidance")) await POOL.query("ALTER TABLE filing_data ADD COLUMN guidance TEXT NOT NULL DEFAULT ''");
  if (!names.has("review_status")) await POOL.query("ALTER TABLE filing_data ADD COLUMN review_status VARCHAR(24) NOT NULL DEFAULT 'draft'");
  if (!names.has("citation_payload")) await POOL.query("ALTER TABLE filing_data ADD COLUMN citation_payload JSONB NOT NULL DEFAULT '{}'::jsonb");
  await POOL.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_filing_data_report_item_unique ON filing_data(report_id, item_id)");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_filing_report_page ON filing_data(report_id, page_index, id)");
}

async function addColumnIfMissing(table, column, definition) {
  const result = await POOL.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2", [table, column]);
  if (!result.rows[0]) await POOL.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

async function migrateCurrentSchema() {
  await addColumnIfMissing("users", "role", "VARCHAR(16) NOT NULL DEFAULT 'employee'");
  await addColumnIfMissing("users", "account_status", "VARCHAR(16) NOT NULL DEFAULT 'active'");
  await addColumnIfMissing("users", "token_budget", "BIGINT NOT NULL DEFAULT 500000");
  await addColumnIfMissing("users", "billing_enabled", "BOOLEAN NOT NULL DEFAULT TRUE");
  await addColumnIfMissing("users", "billing_limit", "DECIMAL(12,4) NOT NULL DEFAULT 100.0000");
  await addColumnIfMissing("users", "order_label", "VARCHAR(160) NOT NULL DEFAULT ''");
  await addColumnIfMissing("users", "last_login_at", "TIMESTAMP");
  await ensureOnboardingSchema(POOL);
  await addColumnIfMissing("reports", "report_year", "VARCHAR(12) NOT NULL DEFAULT '2026'");
  await addColumnIfMissing("reports", "report_period", "VARCHAR(100) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "company_key", "VARCHAR(160) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "company_id", "VARCHAR(160) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "company_identity_status", "VARCHAR(32) NOT NULL DEFAULT 'unconfirmed'");
  await addColumnIfMissing("reports", "company_identity_source_id", "UUID");
  await addColumnIfMissing("reports", "company_identity_confirmed_at", "TIMESTAMPTZ");
  await addColumnIfMissing("reports", "profile_source_id", "UUID");
  await addColumnIfMissing("reports", "profile_source_hash", "CHAR(64) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "source_version", "VARCHAR(160) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "industry_code", "VARCHAR(80) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "industry_name", "VARCHAR(200) NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "business_activities", "JSONB NOT NULL DEFAULT '[]'::jsonb");
  await addColumnIfMissing("reports", "organizational_boundary", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "reporting_boundary", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("reports", "applicable_frameworks", "JSONB NOT NULL DEFAULT '[]'::jsonb");
  await addColumnIfMissing("reports", "style_code", "VARCHAR(40) NOT NULL DEFAULT 'compliance'");
  await addColumnIfMissing("reports", "template_id", "VARCHAR(80) NOT NULL DEFAULT 'chengjian-esg-general'");
  await addColumnIfMissing("reports", "template_version", "VARCHAR(32) NOT NULL DEFAULT 'v0.1'");
  await addColumnIfMissing("filing_data", "citation_payload", "JSONB NOT NULL DEFAULT '{}'::jsonb");
  await addColumnIfMissing("filing_data", "revision", "INT NOT NULL DEFAULT 1");
  await addColumnIfMissing("draft_versions", "base_filing_revision", "INT NOT NULL DEFAULT 1");
  await addColumnIfMissing("report_sources", "analysis_status", "VARCHAR(24) NOT NULL DEFAULT 'extracted'");
  await addColumnIfMissing("report_sources", "analysis_error", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("usage_logs", "pricing_snapshot", "JSONB NOT NULL DEFAULT '{}'::jsonb");
  await ensureBillingCostPrecision(POOL);
  await addColumnIfMissing("draft_versions", "instruction", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("draft_versions", "rejection_reason", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("draft_versions", "source_type", "VARCHAR(32) NOT NULL DEFAULT 'ai'");
  await addColumnIfMissing("draft_versions", "provider_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await addColumnIfMissing("draft_versions", "model", "VARCHAR(128) NOT NULL DEFAULT ''");
  await addColumnIfMissing("report_assets", "source_type", "VARCHAR(32) NOT NULL DEFAULT 'ai'");
  await addColumnIfMissing("report_assets", "provider_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await addColumnIfMissing("report_assets", "model", "VARCHAR(128) NOT NULL DEFAULT ''");
  await POOL.query("UPDATE reports SET template_id = 'chengjian-esg-general', template_version = 'v0.2' WHERE template_id = 'chengjian-esg-general' AND template_version <> 'v0.2'");
}

async function migrateTrainingSchema() {
  const sql = await fs.readFile(TRAINING_SCHEMA_FILE, "utf8");
  await POOL.query(sql);
  await POOL.query("ALTER TABLE draft_versions ADD COLUMN IF NOT EXISTS generation_run_id UUID REFERENCES generation_runs(id) ON DELETE SET NULL");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_drafts_generation_run ON draft_versions(generation_run_id)");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS input_context JSONB NOT NULL DEFAULT '{}'::jsonb");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS override_reason TEXT NOT NULL DEFAULT ''");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS overridden_by INT REFERENCES users(id) ON DELETE SET NULL");
  await POOL.query("ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS overridden_at TIMESTAMPTZ");
}

async function run() {
  try {
    const sql = await fs.readFile(SCHEMA_FILE, "utf8");
    await POOL.query(sql);
    await migrateLegacyFilingData();
    await migrateCurrentSchema();
    await migrateTrainingSchema();
    await ensureHarnessSchema(POOL);
    await ensureCommercialSchema(POOL);
    console.log("[MIGRATE] 数据库表结构已初始化");

    const result = await POOL.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    console.log("[MIGRATE] 当前表:", result.rows.map(r => r.table_name).join(", "));

    await POOL.end();
  } catch (e) {
    console.error("[MIGRATE] 迁移失败:", e.message);
    process.exit(1);
  }
}

run();
