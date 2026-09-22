import test from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_STATUSES,
  REVIEW_BLOCKER_CATEGORIES,
  ReviewWorkflowError,
  createReviewState,
  transitionReviewState,
  getReviewBlockers,
  filterReviewItems,
  summarizeReviewQueue,
} from "../src/service/review-workflow.mjs";

const referenceTime = "2026-09-01T12:00:00.000Z";

test("审核状态机按白名单流转，并在每次流转记录操作者、原因和时间", () => {
  const initial = createReviewState({ itemId: "env-01" });
  const pending = transitionReviewState(initial, {
    to: "pending_review",
    operator: "owner-7",
    reason: "参考稿已生成，提交企业确认",
    changedAt: "2026-09-01T10:00:00+00:00",
  }, { referenceTime });
  const verified = transitionReviewState(pending, {
    to: "verified",
    operator: "company-reviewer-2",
    reason: "已核对企业资料与报告期口径",
    changedAt: "2026-09-01T11:00:00Z",
  }, { referenceTime });

  assert.deepEqual(REVIEW_STATUSES, ["draft", "pending_review", "verified", "approved", "not_applicable"]);
  assert.equal(initial.status, "draft");
  assert.equal(initial.history.length, 0);
  assert.equal(verified.status, "verified");
  assert.equal(verified.updated_at, "2026-09-01T11:00:00.000Z");
  assert.equal(verified.updated_by, "company-reviewer-2");
  assert.equal(verified.change_reason, "已核对企业资料与报告期口径");
  assert.deepEqual(verified.history, [
    {
      from_status: "draft",
      to_status: "pending_review",
      operator: "owner-7",
      reason: "参考稿已生成，提交企业确认",
      changed_at: "2026-09-01T10:00:00.000Z",
    },
    {
      from_status: "pending_review",
      to_status: "verified",
      operator: "company-reviewer-2",
      reason: "已核对企业资料与报告期口径",
      changed_at: "2026-09-01T11:00:00.000Z",
    },
  ]);
});

test("审核状态机拒绝非法跳转、重复状态和不完整审计命令", () => {
  const draft = createReviewState({ itemId: "gov-01" });
  assert.throws(
    () => transitionReviewState(draft, {
      to: "verified",
      operator: "owner-7",
      reason: "跳过企业确认",
      changedAt: "2026-09-01T10:00:00Z",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "ILLEGAL_TRANSITION",
  );
  assert.throws(
    () => transitionReviewState(draft, {
      to: "pending_review",
      operator: "",
      reason: "提交审核",
      changedAt: "2026-09-01T10:00:00Z",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "INVALID_OPERATOR",
  );
  assert.throws(
    () => transitionReviewState(draft, {
      to: "pending_review",
      operator: "owner-7",
      reason: "",
      changedAt: "2026-09-01T10:00:00Z",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "INVALID_REASON",
  );
  assert.throws(
    () => transitionReviewState(draft, {
      to: "pending_review",
      operator: "owner-7",
      reason: "提交审核",
      changedAt: "2026-09-01T18:00:00+08:00",
    }, { referenceTime: "2026-09-01T09:59:00Z" }),
    error => error instanceof ReviewWorkflowError && error.code === "FUTURE_TIMESTAMP",
  );
  assert.throws(
    () => transitionReviewState(draft, {
      to: "pending_review",
      operator: "owner-7",
      reason: "提交审核",
      changedAt: "not-a-date",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "INVALID_TIMESTAMP",
  );
});

test("审核时间不可早于上一次记录，not_applicable 为显式终止状态", () => {
  const pending = transitionReviewState(createReviewState({ itemId: "social-01" }), {
    to: "pending_review",
    operator: "owner-7",
    reason: "进入审核队列",
    changedAt: "2026-09-01T10:00:00Z",
  }, { referenceTime });
  const notApplicable = transitionReviewState(pending, {
    to: "not_applicable",
    operator: "company-reviewer-2",
    reason: "经适用性确认，本企业不适用该披露项",
    changedAt: "2026-09-01T10:30:00Z",
  }, { referenceTime });

  assert.equal(notApplicable.status, "not_applicable");
  assert.throws(
    () => transitionReviewState(notApplicable, {
      to: "draft",
      operator: "owner-7",
      reason: "重新打开",
      changedAt: "2026-09-01T11:00:00Z",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "ILLEGAL_TRANSITION",
  );
  assert.throws(
    () => transitionReviewState(pending, {
      to: "draft",
      operator: "owner-7",
      reason: "时间倒退",
      changedAt: "2026-09-01T09:15:00Z",
    }, { referenceTime }),
    error => error instanceof ReviewWorkflowError && error.code === "NON_MONOTONIC_TIMESTAMP",
  );
});

test("从审核输入中确定性归类监管、数据、证据和质量 blocker", () => {
  const item = {
    item_id: "climate-01",
    review_status: "pending_review",
    standards: [{ id: "ifrs-s2", status: "pending_clause_review" }],
    fact_status: "missing",
    fact_count: 0,
    metrics: [{ code: "scope1", review_status: "pending_enterprise_confirmation" }],
    evidence_status: "missing",
    evidence_count: 0,
    quality: {
      total_score: 62,
      threshold: 80,
      meets_threshold: false,
      critical_blocked: true,
      key_errors: ["value_not_in_evidence"],
    },
  };
  const first = getReviewBlockers(item);
  const second = getReviewBlockers(structuredClone(item));

  assert.deepEqual(REVIEW_BLOCKER_CATEGORIES, ["regulatory", "data", "evidence", "quality"]);
  assert.deepEqual(first, second);
  assert.deepEqual([...new Set(first.map(blocker => blocker.category))], REVIEW_BLOCKER_CATEGORIES);
  assert.ok(first.every(blocker => blocker.code && blocker.label && blocker.source));
  assert.equal(first.find(blocker => blocker.category === "data").code, "missing_fact");
  assert.equal(first.find(blocker => blocker.category === "evidence").code, "missing_evidence");
  assert.ok(first.some(blocker => blocker.category === "quality" && blocker.code === "critical_quality_error"));
});

test("批量筛选按状态和 blocker 类别返回可供工作台展示的清晰结构", () => {
  const items = [
    { item_id: "data-01", review_status: "pending_review", fact_status: "missing", evidence_status: "present" },
    { item_id: "reg-01", review_status: "verified", standards: [] },
    { item_id: "quality-01", review_status: "approved", quality: { total_score: 70, threshold: 80 } },
    { item_id: "clean-01", review_status: "approved", standards: [{ id: "gri", status: "approved" }], fact_status: "verified", fact_count: 1, evidence_status: "present", evidence_count: 1, quality: { total_score: 92, threshold: 80, meets_threshold: true } },
  ];

  const dataQueue = filterReviewItems(items, { blockerCategories: ["data"] });
  const approvedQuality = filterReviewItems(items, { statuses: ["approved"], blockerCategories: ["quality"] });
  const summary = summarizeReviewQueue(items);

  assert.equal(dataQueue.length, 1);
  assert.equal(dataQueue[0].item_id, "data-01");
  assert.deepEqual(dataQueue[0].blocker_categories, ["data"]);
  assert.equal(approvedQuality.length, 1);
  assert.equal(approvedQuality[0].item_id, "quality-01");
  assert.equal(summary.total, 4);
  assert.deepEqual(summary.by_status, { draft: 0, pending_review: 1, verified: 1, approved: 2, not_applicable: 0 });
  assert.deepEqual(summary.by_blocker_category, { regulatory: 1, data: 1, evidence: 0, quality: 1 });
  assert.equal(summary.blocked_count, 3);
});
