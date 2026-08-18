import fs from "node:fs/promises";
import path from "node:path";
import POOL from "./pool.mjs";

const SCHEMA_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), "schema.sql");

async function run() {
  try {
    const sql = await fs.readFile(SCHEMA_FILE, "utf8");
    await POOL.query(sql);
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
