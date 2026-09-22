import assert from "node:assert/strict";
import test from "node:test";
import {
  TrainingDecisionLedgerError,
  buildTrainingCandidate,
  normalizeTrainingDecision,
  summarizeTrainingLedger,
} from "../src/service/training-decision-ledger.mjs";

const scope = {
  company_key: "jinyan-yuce",
  report_family_id: "family-2026-jinyan-yuce",
};

function decision(overrides = {}) {
  return {
    report_id: "report-compliance-2026",
    ...scope,
    style_code: "compliance_cautious",
    item_id: "E-001",
    item_title: "环境管理机制",
    draft_text: "公司建立环境管理机制。",
    accepted_text: "公司建立环境管理机制。",
    decision: "approved",
    reason: "已核对企业资料。",
    operator: "reviewer-01",
    decided_at: "2026-09-02T09:00:00+08:00",
    source_notes: [
      { type: "company_fact", note: "企业资料第 3 页" },
      { type: "standard_requirement", note: "基本准则" },
    ],
    ...overrides,
  };
}

test("approved 未修改文本生成 accepted_sample，并保留全部台账字段", () => {
  const normalized = normalizeTrainingDecision(decision());
  const candidate = buildTrainingCandidate(normalized, scope);

  assert.deepEqual(normalized, decision());
  assert.equal(candidate.candidate_type, "accepted_sample");
  assert.equal(candidate.is_positive_sft, true);
  assert.equal(candidate.report_id, "report-compliance-2026");
  assert.equal(candidate.report_family_id, scope.report_family_id);
  assert.equal(candidate.company_key, scope.company_key);
  assert.equal(candidate.style_code, "compliance_cautious");
  assert.equal(candidate.item_id, "E-001");
  assert.equal(candidate.item_title, "环境管理机制");
  assert.equal(candidate.draft_text, "公司建立环境管理机制。");
  assert.equal(candidate.accepted_text, "公司建立环境管理机制。");
  assert.equal(candidate.decision, "approved");
  assert.equal(candidate.reason, "已核对企业资料。");
  assert.equal(candidate.operator, "reviewer-01");
  assert.equal(candidate.decided_at, "2026-09-02T09:00:00+08:00");
  assert.deepEqual(candidate.source_notes, decision().source_notes);
});

test("四类决策映射到规定的训练候选类型", () => {
  const candidates = [
    buildTrainingCandidate(decision({ decision: "approved" }), scope),
    buildTrainingCandidate(decision({
      accepted_text: "公司建立环境管理机制，并由责任部门定期复核。",
    }), scope),
    buildTrainingCandidate(decision({
      decision: "rejected",
      accepted_text: "",
      reason: "缺少可核验的企业事实。",
    }), scope),
    buildTrainingCandidate(decision({
      decision: "not_applicable",
      accepted_text: "",
      reason: "本公司不涉及该业务场景。",
    }), scope),
  ];

  assert.deepEqual(
    candidates.map((candidate) => [candidate.decision, candidate.candidate_type, candidate.is_positive_sft]),
    [
      ["approved", "accepted_sample", true],
      ["approved", "preference_positive", true],
      ["rejected", "preference_negative", false],
      ["not_applicable", "applicability_negative", false],
    ],
  );
});

test("rejected 和 not_applicable 缺少理由时抛出带 code 的错误", () => {
  for (const decisionName of ["rejected", "not_applicable"]) {
    assert.throws(
      () => normalizeTrainingDecision(decision({ decision: decisionName, accepted_text: "", reason: "" })),
      (error) => error instanceof TrainingDecisionLedgerError
        && error.code === "REASON_REQUIRED"
        && error.field === "reason",
    );
  }
});

test("台账拒绝跨公司或跨报告族记录，保持同公司同报告族隔离", () => {
  assert.throws(
    () => summarizeTrainingLedger([
      decision(),
      decision({ report_id: "report-strategy-2026", style_code: "strategy_value" }),
      decision({ company_key: "other-company" }),
    ]),
    (error) => error.code === "COMPANY_SCOPE_MISMATCH",
  );

  assert.throws(
    () => summarizeTrainingLedger([
      decision(),
      decision({ report_family_id: "other-family" }),
    ]),
    (error) => error.code === "REPORT_FAMILY_SCOPE_MISMATCH",
  );

  assert.throws(
    () => buildTrainingCandidate(decision(), {
      company_key: "other-company",
      report_family_id: scope.report_family_id,
    }),
    (error) => error.code === "COMPANY_SCOPE_MISMATCH",
  );
});

test("来源备注进入规范化记录并在后续输入变更时保持快照", () => {
  const sourceNotes = [
    { type: "peer_reference", source: "同行报告", page: 12 },
    { type: "company_fact", source: "企业 PDF", page: 5 },
  ];
  const normalized = normalizeTrainingDecision(decision({ source_notes: sourceNotes }));

  sourceNotes[0].page = 999;
  assert.deepEqual(normalized.source_notes, [
    { type: "peer_reference", source: "同行报告", page: 12 },
    { type: "company_fact", source: "企业 PDF", page: 5 },
  ]);
});

test("汇总结果按决策和候选类型计数，并保留隔离范围", () => {
  const result = summarizeTrainingLedger([
    decision(),
    decision({ style_code: "strategy_value", accepted_text: "公司建立环境管理机制，并定期复核。" }),
    decision({ decision: "rejected", accepted_text: "", reason: "来源不足。" }),
    decision({ decision: "not_applicable", accepted_text: "", reason: "不适用。" }),
  ], scope);

  assert.deepEqual(result.scope, scope);
  assert.equal(result.total, 4);
  assert.deepEqual(result.by_decision, { approved: 2, rejected: 1, not_applicable: 1 });
  assert.deepEqual(result.by_candidate_type, {
    accepted_sample: 1,
    preference_positive: 1,
    preference_negative: 1,
    applicability_negative: 1,
  });
  assert.equal(result.positive_sft_count, 2);
  assert.equal(result.negative_candidate_count, 2);
  assert.equal(result.candidates.length, 4);
});
