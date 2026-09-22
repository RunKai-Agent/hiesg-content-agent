import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStructuredQaMock, QA_SCENARIOS, QA_TEST_ENV } from "./fixtures/structured-qa-mock.mjs";
import { validateSemanticQuality } from "../src/service/semantic-quality.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const stagingRoot = path.resolve(here, "..");
const args = new Set(process.argv.slice(2));

const expectedStatus = Object.freeze({
  passed: "passed",
  pending: "pending",
  failed: "failed",
  // 语义层把缺失/无法回链的证据标记为 pending；路由层的结构化契约
  // 会先把非正整数 evidence_ids 判为 failed。这里同时断言两层行为。
  invalid_evidence: "pending",
  cross_company: "failed",
});

function sftGate(row) {
  return row.usable_for_training === true
    && row.review_status === "approved"
    && row.validation_status === "passed"
    && row.publish_status === "approved"
    && String(row.accepted_text || "").trim().length > 0
    && row.input_context?.retrieved_context
    && typeof row.input_context.retrieved_context === "object"
    && !Array.isArray(row.input_context.retrieved_context);
}

async function runOffline() {
  const filingSource = await fs.readFile(path.join(stagingRoot, "src", "routes", "filing.mjs"), "utf8");
  const exporterSource = await fs.readFile(path.join(stagingRoot, "src", "db", "export-training-samples.mjs"), "utf8");
  assert.doesNotMatch(filingSource, /structured-qa-mock|createStructuredQaMock/u, "生产路由不得导入隔离 QA mock");
  assert.match(filingSource, /structuredOutput\s*=\s*generationMode\s*===\s*"deep"[\s\S]{0,180}DEMO_MOCK_AI\s*!==\s*"1"/u, "DEMO_MOCK_AI 不得打开结构化生产输出");
  assert.match(exporterSource, /fp\.usable_for_training\s*=\s*TRUE[\s\S]{0,160}fp\.review_status\s*=\s*'approved'[\s\S]{0,160}gr\.validation_status\s*=\s*'passed'[\s\S]{0,160}gr\.publish_status\s*=\s*'approved'/u, "SFT 四重门槛不得被 QA 测试绕过");

  // 证明默认不带 QA 环境和令牌时，结构化 mock 不能被调用。
  assert.throws(
    () => createStructuredQaMock({ scenario: "passed", presentedToken: "qa-local-token", env: {} }),
    /QA 结构化 mock 已关闭/,
  );
  assert.throws(
    () => createStructuredQaMock({ scenario: "passed", presentedToken: "wrong-token", env: QA_TEST_ENV }),
    /令牌无效/,
  );
  assert.throws(
    () => createStructuredQaMock({ scenario: "passed", presentedToken: QA_TEST_ENV.HIESG_QA_TOKEN, env: { ...QA_TEST_ENV, NODE_ENV: "production" } }),
    /禁止在 NODE_ENV=production/,
  );

  const results = [];
  for (const scenario of QA_SCENARIOS) {
    const fixture = createStructuredQaMock({
      scenario,
      presentedToken: QA_TEST_ENV.HIESG_QA_TOKEN,
      env: QA_TEST_ENV,
    });
    const semantic = validateSemanticQuality(fixture.output, fixture.context);
    assert.equal(semantic.status, expectedStatus[scenario], `${scenario} status`);
    if (scenario === "invalid_evidence") {
      const evidenceIds = fixture.output.metrics[0].evidence_ids;
      assert.equal(
        Array.isArray(evidenceIds) && evidenceIds.some(id => !Number.isInteger(id) || id <= 0),
        true,
        "invalid_evidence 必须覆盖结构化 evidence_ids 契约失败",
      );
    }
    assert.equal(semantic.publishable, scenario === "passed", `${scenario} publishable`);
    assert.equal(semantic.trainable, scenario === "passed", `${scenario} trainable`);

    // 模拟实际闭环的数据库状态迁移：生成先 blocked，采用后才允许管理员批准。
    const generation = {
      validation_status: semantic.status,
      publish_status: "blocked",
    };
    const feedback = {
      accepted_text: semantic.trainable ? "甲公司2025年度温室气体排放情况如下。" : "",
      review_status: "pending",
      usable_for_training: false,
      input_context: fixture.inputContext,
    };
    if (semantic.status === "passed") {
      generation.publish_status = "approved";
      feedback.accepted_text = fixture.output.paragraphs[0].text;
      feedback.review_status = "approved";
      feedback.usable_for_training = true;
    }
    assert.equal(sftGate({ ...generation, ...feedback }), scenario === "passed", `${scenario} SFT gate`);
    results.push({ scenario, status: semantic.status, errors: semantic.errors, pending: semantic.pendingCount, trainable: semantic.trainable });
  }

  console.log(`[QA] 隔离结构化 mock 场景通过：${results.length}/${QA_SCENARIOS.length}`);
  for (const result of results) console.log(`[QA] ${result.scenario}: status=${result.status}, errors=${result.errors}, pending=${result.pending}, trainable=${result.trainable}`);
  console.log("[QA] 四重门槛回归通过：只有 passed 场景可形成 approved + usable_for_training 样本");
}

function requiredLiveEnv() {
  const names = [
    "HIESG_QA_MODE",
    "HIESG_QA_ENV",
    "HIESG_QA_BASE_URL",
    "HIESG_QA_BEARER_TOKEN",
    "HIESG_QA_ADMIN_SECRET",
    "HIESG_QA_REPORT_ID",
    "HIESG_QA_ITEM_ID",
    "HIESG_QA_ITEM_TITLE",
    "HIESG_QA_CONFIRM",
  ];
  const missing = names.filter(name => !String(process.env[name] || "").trim());
  if (missing.length) throw new Error(`真实 QA 闭环缺少环境变量：${missing.join(", ")}`);
  if (process.env.HIESG_QA_MODE !== "1" || !["qa", "staging"].includes(String(process.env.HIESG_QA_ENV).toLowerCase())) {
    throw new Error("真实 QA 闭环仅允许 HIESG_QA_MODE=1 且 HIESG_QA_ENV=qa|staging");
  }
  if (process.env.HIESG_QA_CONFIRM !== "I_UNDERSTAND_REAL_MODEL") throw new Error("真实 QA 闭环需要显式确认 I_UNDERSTAND_REAL_MODEL");
  if (process.env.DEMO_MOCK_AI === "1") throw new Error("真实 QA 闭环禁止 DEMO_MOCK_AI=1；请使用真实模型配置");
}

async function requestLive(baseUrl, route, { token, adminSecret, method = "GET", body } = {}) {
  const response = await fetch(new URL(route, baseUrl), {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(adminSecret ? { "x-admin-secret": adminSecret } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!response.ok || data.ok === false) throw new Error(`${method} ${route} 失败（${response.status}）：${data.error || text.slice(0, 400)}`);
  return data;
}

async function runLive() {
  requiredLiveEnv();
  const baseUrl = process.env.HIESG_QA_BASE_URL.endsWith("/") ? process.env.HIESG_QA_BASE_URL : `${process.env.HIESG_QA_BASE_URL}/`;
  const auth = { token: process.env.HIESG_QA_BEARER_TOKEN, adminSecret: process.env.HIESG_QA_ADMIN_SECRET };
  const reportId = process.env.HIESG_QA_REPORT_ID;
  const itemId = process.env.HIESG_QA_ITEM_ID;
  const generated = await requestLive(baseUrl, "/api/filing/generate", {
    ...auth,
    method: "POST",
    body: {
      reportId,
      itemId,
      itemTitle: process.env.HIESG_QA_ITEM_TITLE,
      mode: "deep",
      outputFormat: "json",
      questions: [],
      instruction: "QA 隔离闭环：仅使用当前 QA 报告事实；缺失事实必须标记待补充。",
    },
  });
  const draft = generated.draft || {};
  console.log(`[QA-LIVE] generate 完成：validationStatus=${draft.validationStatus || "unknown"}`);
  if (draft.validationStatus !== "passed") throw new Error("真实模型生成未通过语义校验，按安全规则停止，不进入采用和训练");

  await requestLive(baseUrl, `/api/filing/${encodeURIComponent(itemId)}/drafts/${encodeURIComponent(draft.id)}/adopt`, {
    ...auth,
    method: "POST",
    body: { reportId, acceptedText: draft.content, editReason: "QA 隔离闭环：无改动采用" },
  });
  const feedbackList = await requestLive(baseUrl, "/admin/training/feedback?limit=200", auth);
  const feedback = (feedbackList.data || []).find(row => String(row.report_id) === String(reportId) && String(row.item_id) === String(itemId));
  if (!feedback) throw new Error("采用后未找到当前 QA 报告的待复核 feedback_pairs 记录");
  const reviewed = await requestLive(baseUrl, `/admin/training/feedback/${encodeURIComponent(feedback.id)}/review`, {
    ...auth,
    method: "POST",
    body: { reviewStatus: "approved", qualityScore: 5, reviewNote: "QA 隔离闭环：事实、口径、证据和格式已复核。" },
  });
  assert.equal(reviewed.data?.review_status, "approved");
  assert.equal(reviewed.data?.usable_for_training, true);
  console.log("[QA-LIVE] generate → semantic validation → adopt → admin review 闭环通过；可执行 SFT dry-run");
}

try {
  if (args.has("--live")) await runLive();
  else await runOffline();
} catch (error) {
  console.error(`[QA] 失败：${error.message}`);
  process.exitCode = 1;
}
