import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HARNESS_SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "harness-schema.sql");

export async function readHarnessSchemaSql() {
  return fs.readFile(HARNESS_SCHEMA_FILE, "utf8");
}

export async function ensureHarnessSchema(pool) {
  const sql = await readHarnessSchemaSql();
  await pool.query(sql);
}
