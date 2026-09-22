import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const files = {
  module: path.join(root, "src", "service", "semantic-quality.mjs"),
  filing: path.join(root, "src", "routes", "filing.mjs"),
  admin: path.join(root, "src", "routes", "admin.mjs"),
  // The source tree keeps tests under tools/; deploy bundles place read-only
  // audit scripts under audit/. Accept both layouts so packaging does not
  // turn a valid semantic test into a false path failure.
  test: [
    path.join(root, "tools", "test-semantic-quality.mjs"),
    path.join(root, "audit", "test-semantic-quality.mjs"),
  ],
};

const failures = [];
const passes = [];
const pass = message => { passes.push(message); console.log(`[PASS] ${message}`); };
const fail = message => { failures.push(message); console.error(`[FAIL] ${message}`); };
const check = (label, text, pattern) => pattern.test(text || "") ? pass(label) : fail(label);

const read = async () => Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, fileOrCandidates]) => {
  const candidates = Array.isArray(fileOrCandidates) ? fileOrCandidates : [fileOrCandidates];
  for (const file of candidates) {
    try { return [key, await fs.readFile(file, "utf8")]; }
    catch (error) {
      if (error?.code !== "ENOENT") {
        fail(`${key} 文件不可读：${file}（${error.code || error.message}）`);
        return [key, ""];
      }
    }
  }
  fail(`${key} 文件不可读：${candidates.join(" 或 ")}（ENOENT）`);
  return [key, ""];
})));

const source = await read();

check("语义模块导出 validateSemanticQuality", source.module, /export\s+function\s+validateSemanticQuality\s*\(/i);
check("语义模块提供单位规范化", source.module, /export\s+function\s+normalizeUnit\s*\(/i);
check("语义模块提供期间解析", source.module, /export\s+function\s+parsePeriod\s*\(/i);
check("语义模块提供数值解析", source.module, /export\s+function\s+parseNumericValue\s*\(/i);
check("/generate 引入语义质量校验", source.filing, /import\s*\{[^}]*validateSemanticQuality[^}]*\}\s*from\s*["']\.\.\/service\/semantic-quality\.mjs["']/i);
check("/generate 调用语义质量校验", source.filing, /validateSemanticQuality\s*\(/i);
check("/generate 将语义校验结果写入 validation_results", source.filing, /semanticValidation\.results|semantic\.results|semanticResults/i);
check("/generate 传播 pending/failed 语义状态", source.filing, /semantic(?:Validation|Results)[\s\S]{0,1200}validation\.status\s*=\s*(?:semantic(?:Validation|Results)\.status|["']failed["']|["']pending["'])/i);
check("采纳接口阻断 pending/failed 候选稿", source.filing, /validationBlocked\s*=\s*structuredValidation\s*&&\s*\[["']failed["']\s*,\s*["']pending["']\][\s\S]{0,300}validationBlocked\s*&&\s*!overrideReason/i);
check("采纳已通过校验的草稿时将发布状态置为 approved", source.filing, /validationPassed\s*=\s*draft\.rows\[0\]\.validation_status\s*===\s*["']passed["'][\s\S]{0,900}UPDATE\s+generation_runs\s+SET\s+publish_status\s*=\s*["']approved["']/i);
check("管理员批准前要求校验状态 passed", source.admin, /validation_status\s*!==\s*["']passed["']/i);
check("草稿列表返回 retrieval_strategy", source.filing, /AS\s+retrieval_strategy/i);
check("草稿列表返回 evidence_ids 和 evidence_count", source.filing, /AS\s+evidence_count[\s\S]{0,260}AS\s+evidence_ids/i);
check("草稿列表返回 validation_checks", source.filing, /AS\s+validation_checks/i);
check("草稿列表返回 review_status 和 usable_for_training", source.filing, /AS\s+review_status[\s\S]{0,260}AS\s+usable_for_training/i);
for (const [label, pattern] of [
  ["测试覆盖单位一致性", /metric_unit_consistency/i],
  ["测试覆盖期间一致性", /metric_period_consistency/i],
  ["测试覆盖边界一致性", /metric_boundary_consistency/i],
  ["测试覆盖数值有效性", /metric_numeric_valid/i],
  ["测试覆盖跨企业证据污染", /cross_company_evidence/i],
]) check(label, source.test, pattern);
check("测试覆盖 pending 只进入待核实", source.test, /result\.status,\s*["']pending["'][\s\S]{0,500}result\.publishable,\s*false[\s\S]{0,300}result\.trainable,\s*false/i);

console.log("");
if (failures.length) {
  console.error(`[SUMMARY] 语义质量集成契约失败：${failures.length} 项；通过 ${passes.length} 项`);
  process.exitCode = 1;
} else {
  console.log(`[SUMMARY] 语义质量集成契约通过：${passes.length} 项`);
  process.exitCode = 0;
}
