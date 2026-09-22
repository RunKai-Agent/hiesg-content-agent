import assert from "node:assert/strict";
import test from "node:test";

import {
  scoreDeepQuality,
  scoreDeepQualityBatch,
} from "../src/service/deep-quality-score.mjs";

const evidence = [{
  id: 101,
  report_id: "report-1",
  company_id: "company-1",
  company_name: "甲公司",
  report_source_id: "source-1",
  page_number: 7,
  section_heading: "能源管理",
  excerpt: "甲公司2025年度范围1排放为120吨二氧化碳当量。",
}];

const cleanItem = (itemId = "env-01") => ({
  item_id: itemId,
  output: {
    item_id: itemId,
    status: "ready",
    paragraphs: [{ text: "甲公司2025年度范围1排放为120吨二氧化碳当量。", evidence_ids: [101] }],
    metrics: [{
      metric_code: "scope1",
      value: "120",
      unit: "tCO2e",
      period: "2025年度",
      boundary: "合并口径",
      evidence_ids: [101],
    }],
    missing_fields: [],
    conflicts: [],
    warnings: [],
  },
  coverage: {
    standards: [{ id: "csrc-esg/E-01", clause_id: "E-01", name: "温室气体排放" }],
    key_metrics: [{ code: "scope1", name: "范围1排放", unit: "tCO2e" }],
    evidence,
  },
  semantic_quality: {
    status: "passed",
    results: [],
  },
  citation_bundle: {
    evidence_links: [{
      path: "metrics[0]",
      type: "metric",
      evidence_ids: [101],
      resolved_evidence_ids: [101],
      unresolved_evidence_ids: [],
      citation_ids: ["CIT-01"],
    }],
    unresolved_evidence_ids: [],
    citations: [{ evidence_id: 101, source_id: "source-1", page: 7 }],
  },
  export_quality_gate: {
    blockers: [],
    placeholderCount: 0,
    pendingCount: 0,
    yearMismatchCount: 0,
  },
  language_quality: { status: "passed", issues: [] },
});

const context = {
  reportId: "report-1",
  companyId: "company-1",
  companyName: "甲公司",
  requiredStandards: [{ id: "csrc-esg/E-01" }],
  requiredMetrics: [{ code: "scope1" }],
  evidence,
};

test("单项完整重点项按五维各20分计为100分并达到80分", () => {
  const result = scoreDeepQuality(cleanItem(), context);

  assert.equal(result.total_score, 100);
  assert.equal(result.max_score, 100);
  assert.deepEqual(result.dimension_scores, {
    standard_coverage: 20,
    factual_accuracy: 20,
    data_completeness: 20,
    evidence_traceability: 20,
    language_professionalism: 20,
  });
  assert.equal(result.meets_threshold, true);
  assert.equal(result.critical_blocked, false);
  assert.deepEqual(result.key_errors, []);
  assert.deepEqual(result.low_score_revisions, []);
});

test("没有企业证据的事实只能是pending并生成建议，不得进入已确认事实", () => {
  const item = cleanItem("env-pending");
  item.output.paragraphs[0].evidence_ids = [];
  item.output.metrics[0].evidence_ids = [];
  item.coverage.evidence = [];
  item.semantic_quality = {
    status: "pending",
    results: [{
      checkCode: "metric_fact_pending",
      state: "pending",
      severity: "warning",
      passed: false,
      fieldPath: "metrics[0].metric_code",
      message: "企业事实尚未完成证据收集，只能标记待核实",
      evidenceIds: [],
    }],
  };
  item.citation_bundle = {
    evidence_links: [{
      path: "metrics[0]",
      type: "metric",
      evidence_ids: [],
      resolved_evidence_ids: [],
      unresolved_evidence_ids: [],
      citation_ids: [],
    }],
    unresolved_evidence_ids: [],
    citations: [],
  };

  const result = scoreDeepQuality(item, { ...context, evidence: [] });

  assert.equal(result.fact_assessment.status, "pending");
  assert.deepEqual(result.confirmed_facts, []);
  assert.ok(result.pending_facts.length >= 1);
  assert.ok(result.low_score_revisions.some(revision => revision.code === "missing_enterprise_evidence"));
  assert.equal(result.key_errors.some(error => error.code === "missing_enterprise_evidence"), false);
  assert.ok(result.dimension_scores.factual_accuracy < 20);
  assert.ok(result.dimension_scores.evidence_traceability < 20);
});

test("跨企业和虚构数值被列为关键错误并阻断80分通过", () => {
  const item = cleanItem("env-critical");
  item.output.paragraphs[0].text = "乙公司2025年度范围1排放为999吨二氧化碳当量。";
  item.output.metrics[0].value = "999";
  item.semantic_quality = {
    status: "failed",
    results: [
      {
        checkCode: "cross_company_text",
        state: "failed",
        severity: "error",
        passed: false,
        fieldPath: "paragraphs[0].text",
        message: "正文包含其他企业名称，阻断发布和训练",
        evidenceIds: [],
      },
      {
        checkCode: "metric_numeric_consistency",
        state: "failed",
        severity: "error",
        passed: false,
        fieldPath: "metrics[0].value",
        message: "生成数值999与企业事实120不一致",
        evidenceIds: [101],
      },
    ],
  };
  item.export_quality_gate = {
    blockers: [{ code: "year_mismatch", label: "年度表述疑似不一致" }],
    placeholderCount: 0,
    pendingCount: 0,
    yearMismatchCount: 1,
  };

  const result = scoreDeepQuality(item, context);

  assert.equal(result.critical_blocked, true);
  assert.equal(result.meets_threshold, false);
  assert.ok(result.key_errors.some(error => error.code === "cross_company_text" && error.severity === "critical"));
  assert.ok(result.key_errors.some(error => error.code === "metric_numeric_consistency" && error.severity === "critical"));
  assert.ok(result.key_errors.some(error => error.code === "year_mismatch" && error.severity === "critical"));
  assert.ok(result.dimension_scores.factual_accuracy <= 10);
});

test("五维分数始终被限制在0至20，汇总总分始终被限制在0至100", () => {
  const worst = cleanItem("env-worst");
  worst.output.status = "needs_review";
  worst.output.paragraphs = [];
  worst.output.metrics = [{ metric_code: "scope1", value: "not-a-number", evidence_ids: [999] }];
  worst.output.missing_fields = ["单位", "统计期间", "组织边界"];
  worst.output.conflicts = ["事实冲突"];
  worst.coverage = { standards: [], key_metrics: [], evidence: [] };
  worst.semantic_quality = {
    status: "failed",
    results: [{ checkCode: "metric_numeric_valid", state: "failed", severity: "error", passed: false, message: "数值无效" }],
  };
  worst.citation_bundle = { evidence_links: [], unresolved_evidence_ids: [999], citations: [] };
  worst.export_quality_gate = {
    blockers: [
      { code: "empty_report", label: "没有可导出的披露项" },
      { code: "placeholders", label: "占位符" },
      { code: "pending_review", label: "未完成复核" },
      { code: "sources", label: "未登记来源文档" },
      { code: "coverage_matrix", label: "未登记标准映射" },
    ],
    placeholderCount: 3,
    pendingCount: 1,
  };
  worst.language_quality = { status: "failed", issues: ["正文为空", "存在占位表达"] };

  const result = scoreDeepQuality(worst, { ...context, evidence: [] });

  for (const dimension of Object.values(result.dimensions)) {
    assert.ok(dimension.score >= 0 && dimension.score <= 20);
  }
  assert.ok(result.total_score >= 0 && result.total_score <= 100);
  assert.equal(result.meets_threshold, false);
});

test("批量20项输出稳定排序、五维均值和80分汇总", () => {
  const items = Array.from({ length: 20 }, (_, index) => cleanItem(`item-${String(19 - index).padStart(2, "0")}`));
  items[3].semantic_quality = {
    status: "failed",
    results: [{ checkCode: "cross_company_output", state: "failed", severity: "error", passed: false, message: "跨企业事实" }],
  };
  items[11].output.missing_fields = ["统计期间"];
  items[11].semantic_quality = { status: "pending", results: [{ checkCode: "metric_period_present", state: "pending", severity: "warning", passed: false, message: "待补充" }] };

  const summary = scoreDeepQualityBatch({ items, context });

  assert.equal(summary.item_count, 20);
  assert.equal(summary.max_score, 2000);
  assert.equal(summary.items.length, 20);
  assert.equal(summary.items[0].critical_blocked, true);
  assert.equal(summary.items.at(-1).total_score, 100);
  assert.equal(summary.threshold, 80);
  assert.equal(summary.passed_count, summary.items.filter(item => item.meets_threshold).length);
  assert.equal(summary.failed_count, 20 - summary.passed_count);
  assert.equal(summary.key_error_count, summary.items.reduce((total, item) => total + item.key_errors.length, 0));
  assert.equal(summary.dimension_averages.factual_accuracy <= 20, true);
  assert.equal(summary.dimension_averages.evidence_traceability <= 20, true);
  assert.equal(summary.total_score, summary.items.reduce((total, item) => total + item.total_score, 0));
});

test("低分修改清单按优先级、扣分和路径稳定排序", () => {
  const item = cleanItem("env-revisions");
  item.output.paragraphs[0].evidence_ids = [];
  item.output.metrics[0].evidence_ids = [];
  item.output.missing_fields = ["统计期间", "组织边界"];
  item.semantic_quality = {
    status: "pending",
    results: [{ checkCode: "metric_period_present", state: "pending", severity: "warning", passed: false, message: "缺少统计期间" }],
  };
  item.citation_bundle = { evidence_links: [], unresolved_evidence_ids: [], citations: [] };
  item.export_quality_gate = {
    blockers: [{ code: "placeholders", label: "占位符1处" }],
    placeholderCount: 1,
    pendingCount: 0,
  };
  item.language_quality = { status: "failed", issues: ["表达不完整"] };

  const first = scoreDeepQuality(item, { ...context, evidence: [] });
  const second = scoreDeepQuality(item, { ...context, evidence: [] });

  assert.deepEqual(first.low_score_revisions, second.low_score_revisions);
  assert.ok(first.low_score_revisions.length >= 3);
  assert.equal(first.low_score_revisions[0].priority, "high");
  assert.deepEqual(
    first.low_score_revisions.map(revision => `${revision.priority}:${revision.code}:${revision.path || ""}`),
    [...first.low_score_revisions]
      .sort((left, right) => (
        ({ critical: 0, high: 1, medium: 2, low: 3 }[left.priority] - { critical: 0, high: 1, medium: 2, low: 3 }[right.priority])
        || (right.points - left.points)
        || String(left.path || "").localeCompare(String(right.path || ""), "zh-CN")
        || String(left.code).localeCompare(String(right.code), "en")
      ))
      .map(revision => `${revision.priority}:${revision.code}:${revision.path || ""}`),
  );
});

console.log("[PASS] 深度质量五维评分、批量汇总、关键错误阻断、低分修改清单与稳定排序测试通过");
