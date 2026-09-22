import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const staging = path.resolve(here, '..');
const route = await fs.readFile(path.join(staging, 'src', 'routes', 'filing.mjs'), 'utf8');
const policy = await fs.readFile(path.join(staging, 'src', 'service', 'retrieval-policy.mjs'), 'utf8');
const checks = [
  ['许可策略版本固定', /retrievalPolicyVersion\s*=\s*["']license-current-governance-v1["']/],
  ['未知许可证状态默认不通过', /allowedStatuses\.has\(String\(source\.license_status\s*\|\|\s*["']{2}[)]/],
  ['重复候选默认不通过', /source\.duplicate_role\s*&&\s*source\.duplicate_role\s*!==\s*["']unique["']/],
  ['治理阻断策略默认不通过', /blockedGovernancePolicies\.has\(String\(source\.retrieval_policy/],
  ['标准条款检索过滤现行下载资料', /dr\.source_status\s*=\s*["']downloaded["'][\s\S]*?dr\.is_current\s*=\s*TRUE/],
  ['标准条款检索过滤许可状态', /LOWER\(COALESCE\(dr\.license_status[\s\S]*?ANY\(\$1::text\[\]\)/],
  ['标准条款检索使用治理策略', /LEFT JOIN document_governance dg[\s\S]*?dg\.retrieval_policy\s+IN\s*\(['"']authoritative_current/],
  ['行业写法检索过滤许可状态', /LOWER\(COALESCE\(license_status[\s\S]*?ANY\(\$2::text\[\]\)/],
  ['生成上下文记录检索策略版本', /retrieval_policy_version:\s*knowledge\.policyVersion/],
];
const failures = [];
for (const [label, pattern] of checks) {
  if (pattern.test(policy) || pattern.test(route)) console.log(`[PASS] ${label}`);
  else { failures.push(label); console.error(`[FAIL] ${label}`); }
}
console.log(`[SUMMARY] 检索许可策略检查：${checks.length - failures.length} passed, ${failures.length} failed`);
process.exitCode = failures.length ? 1 : 0;
