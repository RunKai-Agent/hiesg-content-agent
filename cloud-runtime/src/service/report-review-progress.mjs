/**
 * 汇总一份报告的当前审批状态。
 *
 * `items` 是 filing_data 当前快照，`decisions` 是 feedback_pairs 的历史决定。
 * 同一披露项只取最新决定；如果正文在决定之后被修改，旧决定自动失效，
 * 防止“拒绝→修改”或“通过→修改”仍被统计为当前完成。
 */

export const REPORT_REVIEW_PROGRESS_SCHEMA_VERSION = "report-review-progress-v1";

const DECISIONS = new Set(["approved", "rejected", "not_applicable"]);
const APPROVED_STATUSES = new Set(["approved", "verified", "confirmed", "published", "reviewed", "quality_approved"]);
const FINAL_STATUSES = new Set(["approved", "not_applicable"]);
const text = value => String(value ?? "").trim();
const timestamp = value => {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? parsed : null;
};

function latestDecisions(decisions) {
  const latest = new Map();
  for (const raw of Array.isArray(decisions) ? decisions : []) {
    const itemId = text(raw?.item_id ?? raw?.itemId);
    const decision = text(raw?.decision).toLowerCase();
    if (!itemId || !DECISIONS.has(decision)) continue;
    const decidedAt = timestamp(raw?.decided_at ?? raw?.decidedAt ?? raw?.created_at ?? raw?.createdAt);
    const previous = latest.get(itemId);
    const previousAt = timestamp(previous?.decided_at);
    if (!previous || (decidedAt !== null && (previousAt === null || decidedAt >= previousAt))) {
      latest.set(itemId, { decision, decided_at: decidedAt === null ? "" : new Date(decidedAt).toISOString() });
    }
  }
  return latest;
}

function normalizeItems(items) {
  const byId = new Map();
  for (const raw of Array.isArray(items) ? items : []) {
    const itemId = text(raw?.item_id ?? raw?.itemId);
    if (!itemId || byId.has(itemId)) continue;
    byId.set(itemId, {
      item_id: itemId,
      review_status: text(raw?.review_status ?? raw?.reviewStatus ?? "draft").toLowerCase(),
      updated_at: text(raw?.updated_at ?? raw?.updatedAt),
    });
  }
  return [...byId.values()];
}

export function summarizeReportReviewProgress({ items = [], decisions = [] } = {}) {
  const normalizedItems = normalizeItems(items);
  const decisionByItem = latestDecisions(decisions);
  const counts = {
    total_items: normalizedItems.length,
    initialized_items: normalizedItems.length,
    human_decided_items: 0,
    final_ready_items: 0,
    pending_review_items: 0,
    approved_items: 0,
    rejected_items: 0,
    not_applicable_items: 0,
    needs_revision_items: 0,
  };

  for (const item of normalizedItems) {
    const status = item.review_status;
    const decision = decisionByItem.get(item.item_id);
    const decisionAt = timestamp(decision?.decided_at);
    const itemUpdatedAt = timestamp(item.updated_at);
    const decisionIsCurrent = Boolean(decision) && (decisionAt === null || itemUpdatedAt === null || decisionAt >= itemUpdatedAt);
    const currentDecision = decisionIsCurrent
      ? decision.decision
      : APPROVED_STATUSES.has(status) ? "approved" : status === "not_applicable" ? "not_applicable" : null;
    const finalReady = FINAL_STATUSES.has(status) && (!decision || decisionIsCurrent);

    if (currentDecision) counts.human_decided_items += 1;
    if (finalReady) counts.final_ready_items += 1;
    if (status === "pending_review") counts.pending_review_items += 1;
    if (status === "approved") counts.approved_items += 1;
    if (status === "not_applicable") counts.not_applicable_items += 1;
    if (currentDecision === "rejected") {
      counts.rejected_items += 1;
      counts.needs_revision_items += 1;
    }
  }

  return {
    schema_version: REPORT_REVIEW_PROGRESS_SCHEMA_VERSION,
    ...counts,
    review_decided_items: counts.human_decided_items,
    pending_items: counts.total_items - counts.human_decided_items,
    all_human_decided: counts.total_items > 0 && counts.human_decided_items === counts.total_items,
    all_final_ready: counts.total_items > 0 && counts.final_ready_items === counts.total_items,
  };
}
