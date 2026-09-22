import assert from "node:assert/strict";
import { validateSemanticQuality } from "../src/service/semantic-quality.mjs";

const context = {
  reportId: "report-1",
  companyId: "company-1",
  companyName: "甲公司",
  reportYear: "2025",
  reportPeriod: "2025年度",
  facts: [{
    id: 7,
    report_id: "report-1",
    company_id: "company-1",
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
    report_id: "report-1",
    company_id: "company-1",
    company_name: "甲公司",
    report_source_id: "source-1",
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

function codes(result) {
  return result.results.map(check => check.checkCode);
}

function hasFailed(result, code) {
  return result.results.some(check => check.checkCode === code && check.passed === false);
}

{
  const result = validateSemanticQuality(validOutput(), context);
  assert.equal(result.status, "passed");
  assert.equal(result.publishable, true);
  assert.equal(result.trainable, true);
}

{
  const output = validOutput();
  output.metrics[0].unit = "千瓦时";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(result.publishable, false);
  assert.equal(result.trainable, false);
  assert.equal(hasFailed(result, "metric_unit_consistency"), true);
}

{
  const output = validOutput();
  output.metrics[0].value = "12O0";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "metric_numeric_valid"), true);
}

{
  const output = validOutput();
  output.metrics[0].value = "-1200";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "metric_numeric_non_negative"), true);
}

{
  const output = validOutput();
  output.metrics[0].period = "2024年度";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "metric_period_consistency"), true);
}

{
  const output = validOutput();
  output.metrics[0].boundary = "仅华东工厂";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "metric_boundary_consistency"), true);
}

{
  const pendingContext = {
    ...context,
    facts: [{ ...context.facts[0], approval_status: "pending", evidence_status: "to_be_collected" }],
  };
  const result = validateSemanticQuality(validOutput(), pendingContext);
  assert.equal(result.status, "pending");
  assert.equal(result.publishable, false);
  assert.equal(result.trainable, false);
  assert.equal(result.pending, true);
  assert.equal(codes(result).includes("metric_fact_pending"), true);
}

{
  const output = validOutput();
  output.metrics[0].evidence_ids = [999];
  const foreignContext = {
    ...context,
    evidence: [{ ...context.evidence[0], id: 999, report_id: "report-2", company_id: "company-2", company_name: "乙公司" }],
  };
  const result = validateSemanticQuality(output, foreignContext);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "cross_company_evidence"), true);
}

{
  const output = validOutput();
  output.paragraphs[0].text = "乙公司2025年度温室气体排放情况如下。";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "cross_company_text"), true);
}

{
  const output = validOutput();
  output.metrics[0].value = "";
  output.metrics[0].evidence_ids = [];
  output.status = "needs_review";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "pending");
  assert.equal(result.publishable, false);
  assert.equal(result.trainable, false);
  assert.equal(codes(result).includes("metric_value_pending"), true);
}

{
  const result = validateSemanticQuality(validOutput(), {
    ...context,
    reportPeriod: "2025-01-01至2025-12-31",
  });
  assert.equal(result.status, "passed");
}

{
  const output = validOutput();
  output.metrics[0].company_name = "乙公司";
  const result = validateSemanticQuality(output, context);
  assert.equal(result.status, "failed");
  assert.equal(hasFailed(result, "cross_company_output"), true);
}

console.log("[SEMANTIC] 语义质量回归测试通过：12 个场景");
