import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import POOL from "./pool.mjs";

const SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema.sql");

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
  await POOL.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_filing_data_report_item_unique ON filing_data(report_id, item_id)");
  await POOL.query("CREATE INDEX IF NOT EXISTS idx_filing_report_page ON filing_data(report_id, page_index, id)");
}

async function run() {
  try {
    const sql = await fs.readFile(SCHEMA_FILE, "utf8");
    await POOL.query(sql);
    await migrateLegacyFilingData();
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
