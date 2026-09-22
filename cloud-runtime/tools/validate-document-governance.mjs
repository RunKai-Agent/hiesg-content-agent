import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 本检查只读取源码和 SQL，不导入数据库连接池、不执行迁移。
const staging = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = {
  schema: path.join(staging, "src", "db", "training-schema.sql"),
  migration: path.join(staging, "src", "db", "migrate-document-registry-governance.mjs"),
  derivation: path.join(staging, "src", "db", "document-registry-governance.mjs"),
  route: path.join(staging, "src", "routes", "filing.mjs"),
};
const failures = [];
const checks = [
  ["治理表使用 document_registry 外键", "schema", /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_governance[\s\S]*?record_id\s+VARCHAR\(200\)\s+PRIMARY\s+KEY\s+REFERENCES\s+document_registry/i],
  ["治理表包含内容层字段", "schema", /content_layer\s+VARCHAR\(32\)\s+NOT\s+NULL\s+DEFAULT\s+'unclassified'/i],
  ["治理表默认阻断未复核检索", "schema", /retrieval_policy\s+VARCHAR\(64\)\s+NOT\s+NULL\s+DEFAULT\s+'blocked_unreviewed'/i],
  ["治理表默认阻断未复核训练", "schema", /training_policy\s+VARCHAR\(64\)\s+NOT\s+NULL\s+DEFAULT\s+'blocked_unreviewed'/i],
  ["治理表包含版本许可重复行业字段", "schema", /version_status[\s\S]*?license_basis[\s\S]*?canonical_record_id[\s\S]*?industry_codes[\s\S]*?industry_mapping_status/i],
  ["治理表保留人工覆盖开关", "schema", /manual_override\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i],
  ["推导函数覆盖注册表", "derivation", /export\s+function\s+deriveRegistryGovernance\s*\(/],
  ["未下载资料进入阻断策略", "derivation", /status\s*!==\s*["']downloaded["'][\s\S]*?blocked_not_downloaded/],
  ["未复核许可进入阻断策略", "derivation", /!ALLOWED_LICENSE_STATUSES\.has\(licenseStatus\)[\s\S]*?blocked_license_review/],
  ["重复资料进入阻断策略", "derivation", /if\s*\(duplicate\)[\s\S]*?blocked_duplicate_review/],
  ["迁移默认不执行写入", "migration", /const\s+apply\s*=\s*args\.includes\(["']--apply["']\)/],
  ["迁移仅创建幂等治理表", "migration", /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+document_governance/],
  ["迁移保护人工治理覆盖", "migration", /NOT\s+document_governance\.manual_override/],
  ["检索路由关联治理表", "route", /LEFT\s+JOIN\s+document_governance\s+dg\s+ON\s+dg\.record_id\s*=\s*sc\.source_record_id/i],
  ["检索路由仅接受已放行治理策略", "route", /dg\.retrieval_policy\s+IN\s*\(['"]authoritative_current/],
];

const sources = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, file]) => [key, await fs.readFile(file, "utf8")])));
for (const [label, source, pattern] of checks) {
  if (pattern.test(sources[source])) console.log(`[PASS] ${label}`);
  else { failures.push(label); console.error(`[FAIL] ${label}`); }
}
console.log(`[SUMMARY] 文档治理静态检查：${checks.length - failures.length} passed, ${failures.length} failed`);
process.exitCode = failures.length ? 1 : 0;

