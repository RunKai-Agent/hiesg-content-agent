import crypto from "node:crypto";

/**
 * 仅供隔离 QA 使用的结构化输出夹具。
 *
 * 重要：生产路由不会导入本文件。调用必须同时具备：
 * 1. HIESG_QA_MODE=1；
 * 2. HIESG_QA_ENV 为 test/qa/staging；
 * 3. 调用方显式提供 presentedToken，且与 HIESG_QA_TOKEN 一致；
 * 4. NODE_ENV 不能为 production。
 *
 * 这样可以用确定性数据覆盖语义校验的边界，而不会把 DEMO_MOCK_AI
 * 或测试夹具混入生产模型路径。
 */

export const QA_SCENARIOS = Object.freeze([
  "passed",
  "pending",
  "failed",
  "invalid_evidence",
  "cross_company",
]);

export const QA_TEST_ENV = Object.freeze({
  HIESG_QA_MODE: "1",
  HIESG_QA_ENV: "test",
  HIESG_QA_TOKEN: "qa-local-token",
  NODE_ENV: "test",
});

const baseContext = {
  reportId: "report-qa-1",
  companyId: "company-qa-1",
  companyName: "甲公司",
  reportYear: "2025",
  reportPeriod: "2025年度",
  facts: [{
    id: 7,
    report_id: "report-qa-1",
    company_id: "company-qa-1",
    company_name: "甲公司",
    metric_code: "scope1",
    value_numeric: 1200,
    unit: "吨CO2e",
    boundary: "合并口径",
    period_start: "2025-01-01",
    period_end: "2025-12-31",
    evidence_status: "provided",
    approval_status: "approved",
  }],
  evidence: [{
    id: 101,
    report_id: "report-qa-1",
    company_id: "company-qa-1",
    company_name: "甲公司",
    report_source_id: "source-qa-1",
  }],
  foreignCompanyNames: ["乙公司"],
};

const validOutput = () => ({
  item_id: "E1",
  status: "ready",
  paragraphs: [{ text: "甲公司2025年度温室气体排放情况如下。", evidence_ids: [101] }],
  metrics: [{
    metric_code: "scope1",
    value: "1200",
    unit: "吨CO2e",
    period: "2025年度",
    boundary: "合并口径",
    evidence_ids: [101],
  }],
  missing_fields: [],
  conflicts: [],
  warnings: [],
});

function fixtureFor(scenario) {
  const context = structuredClone(baseContext);
  const output = validOutput();

  if (scenario === "pending") {
    context.facts[0].approval_status = "pending";
    context.facts[0].evidence_status = "to_be_collected";
    output.status = "needs_review";
    output.metrics[0].value = "";
    output.metrics[0].evidence_ids = [];
  } else if (scenario === "failed") {
    output.metrics[0].value = "12O0";
  } else if (scenario === "invalid_evidence") {
    output.metrics[0].evidence_ids = ["not-a-number"];
  } else if (scenario === "cross_company") {
    context.evidence[0] = {
      ...context.evidence[0],
      report_id: "report-foreign-2",
      company_id: "company-foreign-2",
      company_name: "乙公司",
    };
    output.paragraphs[0].text = "乙公司2025年度温室气体排放情况如下。";
  }

  return {
    scenario,
    output,
    context,
    inputContext: {
      item_id: "E1",
      item_title: "温室气体排放",
      output_format: "json",
      retrieval_snapshot_version: "v1",
      retrieved_context: {
        clauses: [{ id: "clause-qa-1", title: "排放披露要求", text: "披露排放量与边界。" }],
        patterns: [],
        facts: context.facts,
        evidence: context.evidence,
      },
    },
  };
}

function timingSafeEqual(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function assertQaMockAccess({ presentedToken, env = process.env } = {}) {
  const qaEnv = String(env.HIESG_QA_ENV || "").trim().toLowerCase();
  if (env.HIESG_QA_MODE !== "1" || !["test", "qa", "staging"].includes(qaEnv)) {
    throw new Error("QA 结构化 mock 已关闭：需要 HIESG_QA_MODE=1 且 HIESG_QA_ENV=test|qa|staging");
  }
  if (String(env.NODE_ENV || "").trim().toLowerCase() === "production") {
    throw new Error("QA 结构化 mock 禁止在 NODE_ENV=production 下运行");
  }
  if (!timingSafeEqual(presentedToken, env.HIESG_QA_TOKEN)) {
    throw new Error("QA 结构化 mock 令牌无效；请使用独立 QA 令牌");
  }
  return true;
}

export function createStructuredQaMock({ scenario = "passed", presentedToken, env = process.env } = {}) {
  assertQaMockAccess({ presentedToken, env });
  if (!QA_SCENARIOS.includes(scenario)) throw new Error(`未知 QA 场景：${scenario}`);
  return structuredClone(fixtureFor(scenario));
}

