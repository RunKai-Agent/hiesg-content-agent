import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = file => fs.readFile(new URL(file, root), "utf8");

test("正式填报首页不加载训练索引和审批工作台", async () => {
  const server = await read("src/server/server.mjs");
  assert.match(server, /INTERNAL_ONLY_ASSETS/u);
  assert.match(server, /"report-training-index\.js"/u);
  assert.match(server, /"review-workbench\.js"/u);
  assert.doesNotMatch(server, /<script src="\/report-training-index\.js/u);
  assert.doesNotMatch(server, /<script src="\/review-workbench\.js/u);
  assert.match(server, /formal-filing-ui\.css/u);
});

test("训练索引读取当前账号报告，不再绑定固定演示企业", async () => {
  const script = await read("outputs/report-training-index.js");
  assert.doesNotMatch(script, /北京市金言玉策管理咨询有限公司/u);
  assert.match(script, /当前企业报告审批进度/u);
  assert.match(script, /当前账号/u);
  assert.match(script, /workspace-index/u);
  assert.doesNotMatch(script, /companyName: COMPANY_NAME/u);
  assert.match(script, /open-review-workbench/);
  assert.doesNotMatch(script, /\.innerHTML\s*=/u);
});

test("新版 PDF 使用独立报告族，避免旧正文被重新贴上新版指纹", async () => {
  const routes = await read("src/routes/filing.mjs");
  assert.match(routes, /const reportFamilyIdFor\s*=\s*\(year, context = null\)\s*=>/u);
  assert.match(routes, /const familyId = reportFamilyIdFor\(reportYear\)/u);
  assert.match(routes, /source_pdf_sha256\s*=\s*EXCLUDED\.source_pdf_sha256/u);
  assert.match(routes, /profile\.source_pdf_sha256/u);
});

test("新版企业资料进入生成上下文并保留结构化来源", async () => {
  const routes = await read("src/routes/filing.mjs");
  assert.match(routes, /formatEnterpriseProfileContext/u);
  assert.match(routes, /enterpriseProfileItemSourceNote/u);
  assert.match(routes, /enterprise_profile: enterpriseProfileItemSourceNote/u);
  assert.match(routes, /enterprise_profile_source_notes/u);
  assert.match(routes, /untrusted_enterprise_profile/u);
});

test("共享资料库按来源角色和当前 SHA 过滤旧版企业简介", async () => {
  const routes = await read("src/routes/filing.mjs");
  const schema = await read("src/db/schema.sql");
  const runtimeSchema = await read("src/db/runtime-schema.mjs");
  assert.match(routes, /source_role/u);
  assert.match(routes, /source_sha256/u);
  assert.match(routes, /is_current/u);
  assert.match(routes, /(?:COALESCE\(source_role, 'reference'\)|source_role)[^\n]*<>\s*'enterprise_profile'/u);
  assert.match(routes, /source_pdf_sha256/u);
  assert.match(schema, /source_sha256/u);
  assert.match(runtimeSchema, /ADD COLUMN IF NOT EXISTS source_sha256/u);
});

test("审批工作台提供来源展示、理由约束和快捷键", async () => {
  const script = await read("outputs/review-workbench.js");
  const style = await read("outputs/review-workbench.css");
  assert.match(script, /本项依据/u);
  assert.match(script, /标准适用性/u);
  assert.match(script, /统计表（审批用）/u);
  assert.match(script, /企业资料中已有的相关事实/u);
  assert.match(script, /企业资料/u);
  assert.match(script, /确认拒绝并退回修改/u);
  assert.match(script, /请填写拒绝理由/u);
  assert.match(script, /key === "a"/u);
  assert.match(script, /key === "r"/u);
  assert.match(script, /key === "n"/u);
  assert.match(script, /review-status/);
  assert.match(style, /@media/);
  assert.doesNotMatch(script, /\.innerHTML\s*=/u);
});

test("快速填报保存草稿，正式填报不显示提交审批按钮", async () => {
  const app = await read("outputs/app.js");
  const routes = await read("src/routes/filing.mjs");
  assert.doesNotMatch(app, /id="completeButton"|id="saveButton"|editor-foot/u);
  assert.match(routes, /const saveAsDraft = draft\.rows\[0\]\.input_context\?\.generation_profile === "formal_quick_fill"/u);
  assert.match(routes, /reviewStatus: saveAsDraft \? "draft" : "pending_review"/u);
  assert.match(routes, /if \(!saveAsDraft\) await client\.query\(/u);
  assert.match(routes, /人工审批必须通过审批工作台完成/u);
  assert.match(routes, /reviewStatus: \["draft", "pending_review"\]/u);
});

test("生成前锁定企业主体确认，保存和采用候选稿保留逐项来源", async () => {
  const routes = await read("src/routes/filing.mjs");
  const runtimeSchema = await read("src/db/runtime-schema.mjs");
  const schema = await read("src/db/schema.sql");
  assert.match(routes, /REPORT_COMPANY_IDENTITY_REQUIRED/u);
  assert.match(routes, /REPORT_COMPANY_CHANGE_REQUIRES_NEW_REPORT/u);
  assert.match(routes, /confirm-identity/u);
  assert.match(routes, /SELECT item_id, l1, l2, item_title, content, citation_payload, review_status FROM filing_data WHERE report_id = \$1 AND item_id = \$2 FOR UPDATE/u);
  assert.match(routes, /citation_payload = CASE WHEN \$10::jsonb IS NULL/u);
  assert.match(routes, /standard_name:/u);
  assert.match(routes, /clause_or_item:/u);
  assert.match(routes, /pending_confirmation/u);
  assert.match(routes, /company_identity_source_id/u);
  assert.match(runtimeSchema, /report_profile_confirmations/u);
  assert.match(schema, /report_profile_confirmations/u);
  const index = await read("outputs/report-training-index.js");
  assert.match(index, /async function requestJSON\(url, options = \{\}\)/u);
  assert.match(index, /workspace-index/u);
  assert.match(index, /open-review-workbench/u);
  assert.doesNotMatch(index, /北京市金言玉策管理咨询有限公司/u);
});

test("训练管理员工作台展示待复核样本并保留通过/拒绝理由", async () => {
  const ops = await read("outputs/ops.js");
  assert.match(ops, /\/admin\/training\/feedback/u);
  assert.match(ops, /training\/feedback\/\$\{[^}]*feedbackId/u);
  assert.match(ops, /reviewStatus/u);
  assert.match(ops, /qualityScore/u);
  assert.match(ops, /reviewNote/u);
  assert.match(ops, /训练样本复核/u);
  assert.match(ops, /拒绝样本/u);
  assert.match(ops, /通过并进入训练集/u);
  assert.match(ops, /review_note/u);
  assert.match(ops, /renderTrainingFeedback/u);
  assert.match(ops, /textContent/u);
});

test("人工审批无模型运行记录时仍保留可训练上下文且操作者由服务端确定", async () => {
  const routes = await read("src/routes/filing.mjs");
  assert.match(routes, /REVIEW_DECISION_STATUS_MISMATCH/u);
  assert.match(routes, /const operator = `user:\$\{req\.userId\}`/u);
  assert.match(routes, /review_origin: "human_review"/u);
  assert.match(routes, /retrieved_context: \{/u);
  assert.match(routes, /INSERT INTO generation_runs/u);
  assert.match(routes, /human-approved/u);
});
