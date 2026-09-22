import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveGovernance, deriveRegistryGovernance } from "../src/db/document-registry-governance.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const registryFiles = [
  path.resolve(here, "..", "runtime-fixtures/document-registry-screened.jsonl"),
  path.resolve(here, "..", "ESG_DeepResearch_Package_2026-08-29/13_数据库预处理/document_registry_screened.jsonl"),
  path.resolve(here, "../..", "ESG_DeepResearch_Package_2026-08-29/13_数据库预处理/document_registry_screened.jsonl"),
];
let input;
for (const candidate of registryFiles) {
  try {
    await fs.access(candidate);
    input = candidate;
    break;
  } catch {}
}
if (!input) throw new Error("找不到 document_registry_screened.jsonl：请提供工作区资产或发布包内置副本");
const records = (await fs.readFile(input, "utf8"))
  .split(/\r?\n/u)
  .map(line => line.trim())
  .filter(Boolean)
  .map(line => JSON.parse(line));
const governance = deriveRegistryGovernance(records, { asOfDate: "2026-08-30" });

assert.equal(records.length, 88, "筛选后的基线注册表应有 88 条记录");
assert.equal(governance.length, records.length, "治理推导不得丢失记录");

const byId = id => governance.find(row => row.record_id === id);
assert.equal(byId("global_esrs_2023_2772").content_layer, "normative");
assert.equal(byId("global_esrs_2023_2772").retrieval_policy, "blocked_license_review");
assert.equal(byId("global_esrs_2023_2772").training_policy, "blocked_license_review");
assert.equal(byId("china_csrc_annual_report_format_2017_historical_mirror").retrieval_policy, "blocked_historical");
assert.equal(byId("company_unilever_2024").content_layer, "metadata");
assert.equal(byId("company_unilever_2024").training_policy, "index_only");
assert.equal(byId("sector_gresb_docs").content_layer, "methodology");
assert.deepEqual(byId("sector_gresb_docs").industry_codes, ["gresb"]);
assert.equal(byId("gri_14_mining_2024_v1_1").industry_mapping_status, "mapped");
assert.deepEqual(byId("gri_14_mining_2024_v1_1").industry_codes, ["gri_14"]);
assert.equal(byId("china_sse_guide_no3_2026").parser_status, "manual_conversion_required");

const duplicateA = byId("company_cninfo_sample");
const duplicateB = byId("company_bse_sample");
assert.equal(duplicateA.duplicate_basis, "declared_group");
assert.equal(duplicateB.duplicate_basis, "declared_group");
assert.equal(duplicateA.canonical_record_id, duplicateB.canonical_record_id);
assert.equal(duplicateA.retrieval_policy, "blocked_duplicate_review");
assert.equal(duplicateB.retrieval_policy, "blocked_duplicate_review");
assert.equal(duplicateA.training_policy, "blocked_duplicate_review");

const safe = deriveGovernance({
  record_id: "internal-test",
  source_status: "downloaded",
  is_current: true,
  license_status: "approved",
  recommended_use: "rag_authoritative",
  asset_role: "global_disclosure_standard",
  risk_flags: "none",
  file_kind: "pdf",
}, { asOfDate: "2026-08-30" });
assert.equal(safe.retrieval_policy, "authoritative_current");
assert.equal(safe.training_policy, "retrieval_only");

console.log(`[PASS] 文档治理推导测试通过：${governance.length} 条记录，许可/版本/重复/行业路由均符合默认阻断规则`);
