import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

async function jsonl(file) {
  const raw = await fs.readFile(path.resolve(root, file), "utf8");
  return raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => JSON.parse(line));
}

test("条款库只导入有正文或受控摘要的标准", async () => {
  const rows = await jsonl("runtime-fixtures/standard-clause-seed.jsonl");
  const standards = new Set(rows.map(row => row.standard_id));
  assert.ok(rows.length >= 370);
  for (const id of [
    "china_mof_basic_standard_trial_2024",
    "china_mof_climate_standard_no1_trial_2025",
    "csrc_governance_code_2025",
    "sse_guideline_14",
    "szse_guideline_17",
    "bse_guideline_11",
    "tcfd_2017_recommendations",
  ]) assert.ok(standards.has(id), `缺少条款来源 ${id}`);
  for (const id of ["sasac_social_responsibility_guide_trial", "ifrs_s1", "ifrs_s2", "gri_standards", "sasb_sics"]) {
    assert.equal(standards.has(id), false, `${id} 只有元数据或许可待核验，不得冒充条款正文`);
  }
});

test("每条标准记录可追溯且没有空正文", async () => {
  const rows = await jsonl("runtime-fixtures/standard-clause-seed.jsonl");
  const keys = new Set();
  for (const row of rows) {
    const key = `${row.standard_id}/${row.clause_id}/${row.version_label}`;
    assert.equal(keys.has(key), false, `重复条款 ${key}`);
    keys.add(key);
    assert.ok(String(row.clause_text || "").length >= 8, `${key} 正文过短`);
    assert.ok(row.applicability?.source_file);
    assert.ok(row.applicability?.source_locator);
    assert.ok(row.source_record_id || row.applicability?.source_record_id);
  }
});

test("TCFD仅保存中文框架摘要，不伪装成现行监管条款", async () => {
  const rows = (await jsonl("runtime-fixtures/standard-clause-seed.jsonl")).filter(row => row.standard_id === "tcfd_2017_recommendations");
  assert.equal(rows.length, 11);
  assert.ok(rows.every(row => row.legal_force === "historical_framework_summary"));
  assert.ok(rows.every(row => row.applicability?.extraction_method === "curated_chinese_paraphrase"));
  assert.ok(rows.every(row => row.source_record_id === null));
});

test("运行时按已选标准检索，最多向模型提供4条条款并记录日志", async () => {
  const [routeSrc, harnessSrc] = await Promise.all([
    fs.readFile(path.resolve(root, "src/routes/filing.mjs"), "utf8"),
    fs.readFile(path.resolve(root, "src/harness/filing-harness-service.mjs"), "utf8"),
  ]);
  const source = `${routeSrc}\n${harnessSrc}`;
  assert.match(source, /sc\.standard_id = ANY\(\$2::text\[\]\)/u);
  assert.match(source, /rankStandardClauses\(clausesResult\.rows, terms, standardReferences, 4\)/u);
  assert.match(source, /\[STANDARD_RETRIEVAL\]/u);
  assert.match(source, /selected_standard_ids:/u);
  assert.match(source, /retrieved_clause_keys:/u);
});
