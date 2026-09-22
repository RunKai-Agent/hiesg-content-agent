export const TRAINING_PREFLIGHT_VERSION = "training-preflight-v1";

const count = value => Number.isFinite(Number(value)) ? Number(value) : 0;

const check = ({ id, label, passed, value, target, blocker }) => ({
  id,
  label,
  passed: Boolean(passed),
  value,
  target,
  detail: `${value}/${target}`,
  ...(passed ? {} : { blocker }),
});

/**
 * Report-level readiness only. This is deliberately weaker than the
 * training export/admin gate: it helps an operator see what remains before
 * submitting the three reports to the training administrator.
 */
export function buildTrainingPreflight({
  scopeStatus = "pending",
  reports = [],
  variantCount = 3,
  itemCount = 192,
} = {}) {
  const list = Array.isArray(reports) ? reports : [];
  const initializedReports = list.filter(report => Boolean(report?.report_id));
  const initializedComplete = list.length === variantCount
    && initializedReports.length === variantCount;
  const itemsInitialized = initializedComplete
    && list.every(report => count(report.initialized_items) === itemCount);
  const reviewComplete = initializedComplete
    && itemsInitialized
    && list.every(report => report.all_final_ready === true);
  const standardsComplete = initializedComplete
    && itemsInitialized
    && list.every(report => report.all_standard_items_confirmed === true);
  const totalItems = variantCount * itemCount;
  const initializedItemCount = list.reduce((sum, report) => sum + Math.min(count(report.initialized_items), itemCount), 0);
  const finalReadyItemCount = list.reduce((sum, report) => sum + Math.min(count(report.final_ready_items), itemCount), 0);
  const confirmedStandardCount = list.reduce((sum, report) => sum + Math.min(count(report.standard_confirmed_items), itemCount), 0);
  const checks = [
    check({
      id: "scope_confirmed",
      label: "企业范围与采用框架已确认",
      passed: scopeStatus === "confirmed",
      value: scopeStatus === "confirmed" ? 1 : 0,
      target: 1,
      blocker: "企业范围与采用框架尚未确认",
    }),
    check({
      id: "reports_initialized",
      label: "三份独立报告已建立",
      passed: initializedComplete,
      value: initializedReports.length,
      target: variantCount,
      blocker: "三份独立报告尚未全部建立",
    }),
    check({
      id: "disclosure_items_initialized",
      label: `每份报告已初始化 ${itemCount} 个披露项`,
      passed: itemsInitialized,
      value: initializedItemCount,
      target: totalItems,
      blocker: `每份报告尚未完成 ${itemCount} 项披露项初始化`,
    }),
    check({
      id: "human_review_complete",
      label: "三份报告逐项人工审批已完成",
      passed: reviewComplete,
      value: finalReadyItemCount,
      target: totalItems,
      blocker: "逐项人工审批尚未全部完成",
    }),
    check({
      id: "standard_applicability_confirmed",
      label: "逐项标准适用性已确认",
      passed: standardsComplete,
      value: confirmedStandardCount,
      target: totalItems,
      blocker: "标准适用性尚未全部确认",
    }),
  ];
  const blockers = checks.filter(item => !item.passed).map(item => item.blocker);
  const ready = blockers.length === 0;
  return {
    schema_version: TRAINING_PREFLIGHT_VERSION,
    status: ready ? "ready_for_admin_review" : "blocked",
    status_label: ready ? "可以提交训练管理员复核" : "暂不能提交训练管理员复核",
    ready,
    blockers,
    checks,
    note: "这是报告层预检，不等于自动进入训练集；训练样本仍需训练管理员逐条复核。",
  };
}
