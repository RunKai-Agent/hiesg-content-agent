import { summarizeReportReviewProgress } from "./report-review-progress.mjs";

export const REPORT_TRAINING_INDEX_SCHEMA_VERSION = "report-training-index-v1";

const text = (value, max = 240) => String(value ?? "").trim().slice(0, max);
const DECISIONS = new Set(["approved", "rejected", "not_applicable"]);
const FINAL_STATUSES = new Set(["approved", "not_applicable"]);
const timestamp = value => {
  const parsed = Date.parse(text(value, 80));
  return Number.isFinite(parsed) ? parsed : null;
};
const first = (value, keys) => {
  for (const key of keys) {
    if (value && value[key] !== undefined && value[key] !== null) return value[key];
  }
  return "";
};

function normalizeItem(raw) {
  return {
    item_id: text(first(raw, ["item_id", "itemId"]), 120),
    review_status: text(first(raw, ["review_status", "reviewStatus", "status"]) || "draft", 80).toLowerCase(),
    updated_at: text(first(raw, ["updated_at", "updatedAt"]), 80),
  };
}

function statusCounts(items) {
  const counts = {};
  for (const item of items) {
    const status = item.review_status || "draft";
    counts[status] = (counts[status] || 0) + 1;
  }
  return counts;
}

function latestDecisions(decisions) {
  const latest = new Map();
  for (const raw of Array.isArray(decisions) ? decisions : []) {
    const itemId = text(first(raw, ["item_id", "itemId"]), 120);
    const decision = text(first(raw, ["decision"]), 40).toLowerCase();
    if (!itemId || !DECISIONS.has(decision)) continue;
    const decidedAt = timestamp(first(raw, ["decided_at", "decidedAt", "reviewed_at", "reviewedAt", "created_at", "createdAt"]));
    const previous = latest.get(itemId);
    const previousAt = timestamp(previous?.decided_at);
    if (!previous || (decidedAt !== null && (previousAt === null || decidedAt >= previousAt))) {
      latest.set(itemId, { decision, decided_at: decidedAt });
    }
  }
  return latest;
}

function currentDecision(item, decisions) {
  const decision = decisions.get(item.item_id);
  if (!decision) return null;
  const decidedAt = decision.decided_at;
  const updatedAt = timestamp(item.updated_at);
  if (decidedAt !== null && updatedAt !== null && decidedAt < updatedAt) return null;
  return decision.decision;
}

function manuallyFinalized(item, decisions) {
  return FINAL_STATUSES.has(item.review_status) && FINAL_STATUSES.has(currentDecision(item, decisions));
}

function standardSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const confirmed = list.filter(row => text(row?.decision_status, 40).toLowerCase() === "confirmed").length;
  return {
    total_records: list.length,
    confirmed_records: confirmed,
    pending_records: Math.max(0, list.length - confirmed),
    all_records_confirmed: list.length > 0 && confirmed === list.length,
  };
}

function nextActions({ items, progress, standard }) {
  if (!items.length) return [{ code: "INITIALIZE_REPORT", label: "先初始化这份报告的披露项" }];
  const actions = [];
  if (!standard?.all_records_confirmed) actions.push({ code: "CONFIRM_STANDARD_APPLICABILITY", label: "先确认本报告适用的标准和披露范围" });
  if (progress.pending_review_items > 0) actions.push({ code: "REVIEW_PENDING", label: `审批 ${progress.pending_review_items} 个待审披露项` });
  if (progress.needs_revision_items > 0) actions.push({ code: "REVISE_REJECTED", label: `修改 ${progress.needs_revision_items} 个被退回披露项后重新送审` });
  if (progress.pending_items > 0 && !progress.pending_review_items) actions.push({ code: "PREPARE_REVIEW", label: `检查 ${progress.pending_items} 个尚未形成当前审批结论的披露项` });
  if (!actions.length && progress.all_final_ready) actions.push({ code: "SUBMIT_TRAINING_REVIEW", label: "可提交训练管理员复核" });
  return actions;
}

/**
 * Build a report-level training index for any enterprise.
 *
 * This is intentionally database-free. The route supplies the report's current
 * filing snapshot and decision history, so the same contract can be replayed
 * against a second enterprise without inheriting the legacy demo company.
 */
export function buildReportTrainingIndex({ report = {}, context = {}, profile = {}, filingItems = [], decisions = [], standardApplicability = [] } = {}) {
  const items = (Array.isArray(filingItems) ? filingItems : [])
    .map(normalizeItem)
    .filter(item => item.item_id);
  const progress = summarizeReportReviewProgress({ items, decisions });
  const decisionByItem = latestDecisions(decisions);
  const manuallyDecidedCount = items.filter(item => Boolean(currentDecision(item, decisionByItem))).length;
  const manuallyFinalizedCount = items.filter(item => manuallyFinalized(item, decisionByItem)).length;
  const strictProgress = {
    ...progress,
    human_decided_items: manuallyDecidedCount,
    review_decided_items: manuallyDecidedCount,
    pending_items: Math.max(0, progress.total_items - manuallyDecidedCount),
    final_ready_items: manuallyFinalizedCount,
    all_human_decided: progress.total_items > 0 && manuallyDecidedCount === progress.total_items,
    all_final_ready: progress.total_items > 0 && manuallyFinalizedCount === progress.total_items,
  };
  const standard = standardSummary(standardApplicability);
  const companyId = text(first(context, ["company_id", "companyId"]) || first(context.enterprise || {}, ["enterprise_id", "enterpriseId"]), 160)
    || text(first(report, ["company_id", "companyId", "enterprise_key", "enterpriseKey"]), 160);
  const companyName = text(first(context, ["company_name", "companyName"]) || first(context.enterprise || {}, ["legal_name", "legalName"]), 200)
    || text(first(report, ["company_name", "companyName"]), 200);
  const industryCode = text(first(context, ["industry_code", "industryCode"]) || first(context.enterprise || {}, ["industry_code", "industryCode"]), 80)
    || text(first(report, ["industry_code", "industryCode"]), 80);
  const industryName = text(first(context, ["industry", "industry_name", "industryName"]) || first(context.enterprise || {}, ["industry_name", "industryName"]), 160)
    || text(first(report, ["industry_name", "industryName"]), 160);
  const reportId = text(first(report, ["id", "report_id", "reportId"]), 160);
  const familyId = text(first(profile, ["report_family_id", "reportFamilyId"]) || first(context, ["report_family_id", "reportFamilyId"]) || first(report, ["report_family_id", "reportFamilyId"]), 180);
  const styleCode = text(first(profile, ["variant_code", "style_code", "styleCode"]) || first(context, ["style_code", "styleCode"]) || first(report, ["style_code", "styleCode"]), 40).toLowerCase();
  const manualReviewReady = items.length > 0 && manuallyFinalizedCount === items.length;
  const ready = manualReviewReady && standard.all_records_confirmed;
  return {
    schema_version: REPORT_TRAINING_INDEX_SCHEMA_VERSION,
    report: {
      id: reportId,
      name: text(first(report, ["name"]), 240),
      status: text(first(report, ["status"]), 60),
      company_id: companyId,
      company_name: companyName,
      industry_code: industryCode,
      industry_name: industryName,
      report_year: text(first(report, ["report_year", "reportYear"]) || first(context, ["report_year", "reportYear"]), 12),
      report_period: text(first(report, ["report_period", "reportPeriod"]) || first(context, ["report_period", "reportPeriod", "reporting_period"]), 100),
      report_family_id: familyId || null,
      style_code: styleCode || null,
    },
    review: {
      ...strictProgress,
      status_counts: statusCounts(items),
    },
    standard_applicability: standard,
    training: {
      eligible_item_count: manuallyFinalizedCount,
      excluded_item_count: Math.max(0, progress.total_items - manuallyFinalizedCount),
      manual_review_ready: manualReviewReady,
      release_allowed: ready,
      status: ready ? "ready_for_training_admin_review" : "blocked",
      blockers: ready ? [] : [
        ...(items.length ? [] : ["这份报告还没有初始化披露项"]),
        ...(strictProgress.all_human_decided ? [] : ["逐项人工审批尚未全部形成最终结论"]),
        ...(strictProgress.all_final_ready ? [] : ["仍有披露项未处于最终审批状态"]),
        ...(standard.all_records_confirmed ? [] : ["标准适用性尚未全部确认"]),
      ],
      note: "这里只表示这份报告的逐项审批状态，不代表系统自动把未审批内容加入训练集。",
    },
    next_actions: nextActions({ items, progress: strictProgress, standard }),
  };
}
