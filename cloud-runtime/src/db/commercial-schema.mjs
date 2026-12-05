import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMERCIAL_SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "commercial-schema.sql");

export async function loadCommercialSchemaSql() {
  return fs.readFile(COMMERCIAL_SCHEMA_FILE, "utf8");
}

export async function ensureCommercialSchema(pool) {
  const sql = await loadCommercialSchemaSql();
  await pool.query(sql);
}
