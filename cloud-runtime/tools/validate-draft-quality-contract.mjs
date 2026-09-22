import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 本脚本只读取本地前端资源，验证生产检索与训练质量门没有被误删或放宽。
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const stagingDir = path.resolve(scriptDir, "..");
const appFile = path.join(stagingDir, "outputs", "app.js");
const cssFile = path.join(stagingDir, "outputs", "draft-overrides.css");

const [app, css] = await Promise.all([
  fs.readFile(appFile, "utf8"),
  fs.readFile(cssFile, "utf8"),
]);

const requiredAppTokens = [
  "retrieval_strategy",
  "evidence_ids",
  "validation_checks",
  "review_status",
  "usable_for_training",
  "publish_status",
  "draft-quality-details",
];

for (const token of requiredAppTokens) {
  assert.ok(app.includes(token), `app.js 必须兼容字段或质量展示：${token}`);
}

assert.match(
  app,
  /const\s+trainingEligible\s*=\s*usable\s*===\s*true\s*&&\s*validationPassed\s*&&\s*reviewApproved\s*&&\s*publishApproved/,
  "训练资格必须同时满足可用标记、校验、人工复核和发布状态",
);
assert.match(app, /\["approved",\s*"published"\]\s*\.includes\(publishStatus\)/, "发布状态门槛必须是显式白名单");
assert.match(app, /reviewStatus\s*=\s*qualityStatus\(draft\.reviewStatus\s*\?\?\s*draft\.review_status/, "复核状态必须优先读取后端字段");
assert.doesNotMatch(app, /const\s+training\s*=\s*usable\s*===\s*true\s*\?\s*\{\s*label:\s*["“]可进入训练集/, "不能仅凭 usable_for_training 直接显示可训练");
assert.match(app, /const\s+validationBlocked\s*=\s*\["failed",\s*"pending"\]\.includes\(quality\.validation\.tone\)/, "失败或待核实状态都必须允许填写强制采用理由");
assert.match(app, /sandbox="allow-modals"/, "报告预览 iframe 必须保持沙箱");

for (const selector of [".draft-quality", ".draft-quality-details", ".draft-check.failed", ".draft-check.warning"]) {
  assert.ok(css.includes(selector), `draft-overrides.css 必须提供质量状态样式：${selector}`);
}

console.log("[DRAFT-QUALITY] 前端质量门静态契约通过：生产检索、证据、校验、人工复核与训练资格均有保守展示和白名单门槛");
