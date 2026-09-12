import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = file => fs.readFile(new URL(file, root), "utf8");

test("三风格训练索引与审批工作台已由首页注入", async () => {
  const server = await read("src/server/server.mjs");
  assert.match(server, /report-training-index\.css/);
  assert.match(server, /report-training-index\.js/);
  assert.match(server, /review-workbench\.css/);
  assert.match(server, /review-workbench\.js/);
});

test("训练索引提供三份独立报告、192 项和初始化入口", async () => {
  const script = await read("outputs/report-training-index.js");
  assert.match(script, /北京市金言玉策管理咨询有限公司/u);
  assert.match(script, /建立三份报告/u);
  assert.match(script, /正文名称/u);
  assert.match(script, /来源文件/u);
  assert.match(script, /待确认/u);
  assert.match(script, /legal_name_status/u);
  assert.match(script, /source_pdf_sha256/u);
  assert.match(script, /192/);
  assert.match(script, /training-index/);
  assert.match(script, /open-review-workbench/);
  assert.doesNotMatch(script, /\.innerHTML\s*=/u);
});

test("新版 PDF 使用独立报告族，避免旧正文被重新贴上新版指纹", async () => {
  const routes = await read("src/routes/filing.mjs");
  assert.match(routes, /reportFamilyIdFor\s*=\s*year\s*=>[^\n]*source_pdf_sha256/u);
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
  assert.match(routes, /source_role\s*<>\s*'enterprise_profile'/u);
  assert.match(routes, /source_pdf_sha256/u);
  assert.match(schema, /source_sha256/u);
  assert.match(runtimeSchema, /ADD COLUMN IF NOT EXISTS source_sha256/u);
});

test("审批工作台提供来源展示、理由约束和快捷键", async () => {
  const script = await read("outputs/review-workbench.js");
  const style = await read("outputs/review-workbench.css");
  assert.match(script, /标准、事实与证据/u);
  assert.match(script, /企业资料底稿/u);
  assert.match(script, /enterprise_profile/u);
  assert.match(script, /确认拒绝并退回修改/u);
  assert.match(script, /请填写拒绝理由/u);
  assert.match(script, /key === "a"/u);
  assert.match(script, /key === "r"/u);
  assert.match(script, /key === "n"/u);
  assert.match(script, /review-status/);
  assert.match(style, /@media/);
  assert.doesNotMatch(script, /\.innerHTML\s*=/u);
});

test("填报完成只进入待人工审批，不能绕过审批链路", async () => {
  const app = await read("outputs/app.js");
  const routes = await read("src/routes/filing.mjs");
  assert.match(app, /const status = markComplete \? "pending_review"/u);
  assert.match(app, /提交人工审批/u);
  assert.match(routes, /人工审批必须通过审批工作台完成/u);
  assert.match(routes, /reviewStatus: \["draft", "pending_review"\]/u);
});

test("人工审批前锁定主体名称确认，保存和采用候选稿保留逐项来源", async () => {
  const routes = await read("src/routes/filing.mjs");
  const runtimeSchema = await read("src/db/runtime-schema.mjs");
  const schema = await read("src/db/schema.sql");
  assert.match(routes, /LEGAL_NAME_CONFIRMATION_REQUIRED/u);
  assert.match(routes, /targetStatus === "approved" && variantProfile && variantProfile\.legal_name_status !== "verified"/u);
  assert.match(routes, /citation_payload FROM filing_data WHERE report_id = \$1 AND item_id = \$2 FOR UPDATE/u);
  assert.match(routes, /citation_payload = CASE WHEN \$10::jsonb IS NULL/u);
  assert.match(routes, /standard_name: "适用标准集合（待确认）"/u);
  assert.match(routes, /clause_or_item:/u);
  assert.match(routes, /legal_name_pending_confirmation/u);
  assert.match(routes, /confirm-company-name/u);
  assert.match(runtimeSchema, /report_profile_confirmations/u);
  assert.match(schema, /report_profile_confirmations/u);
  const index = await read("outputs/report-training-index.js");
  assert.match(index, /async function requestJSON\(url, options = \{\}\)/u);
  assert.match(index, /confirmCompanyName/u);
  assert.match(index, /confirm-company-name/u);
  assert.match(index, /我已确认名称一致/u);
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
