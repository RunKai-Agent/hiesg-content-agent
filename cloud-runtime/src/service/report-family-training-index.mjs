import { REPORT_TRAINING_INDEX_SCHEMA_VERSION, buildReportTrainingIndex } from "./report-training-index.mjs";

export const REPORT_FAMILY_TRAINING_INDEX_SCHEMA_VERSION = "report-family-training-index-v1";

const text = (value, max = 240) => String(value ?? "").trim().slice(0, max);
const unique = values => [...new Set((Array.isArray(values) ? values : []).map(value => text(value, 120)).filter(Boolean))];

function familyIdentity(index) {
  return {
    company_id: text(index?.report?.company_id, 160),
    company_name: text(index?.report?.company_name, 200),
    industry_code: text(index?.report?.industry_code, 80),
    industry_name: text(index?.report?.industry_name, 160),
    report_year: text(index?.report?.report_year, 12),
    report_period: text(index?.report?.report_period, 100),
    report_family_id: text(index?.report?.report_family_id, 180),
  };
}

function normalizeIndex(raw) {
  if (raw?.schema_version === REPORT_TRAINING_INDEX_SCHEMA_VERSION) return raw;
  return buildReportTrainingIndex(raw || {});
}

function familyBlockers({ reports, expectedStyles, missingStyles, mixedCompanies }) {
  const blockers = [];
  if (mixedCompanies.length > 1) blockers.push("同一报告族包含多个企业，不能合并为一组训练报告");
  if (missingStyles.length) blockers.push(`报告族缺少要求的风格：${missingStyles.join("、")}`);
  for (const report of reports) {
    if (!report.training?.release_allowed) {
      const detail = Array.isArray(report.training?.blockers) && report.training.blockers.length
        ? report.training.blockers.join("；")
        : "单份报告尚未达到训练复核条件";
      blockers.push(`${report.report.company_name || report.report.id || "未命名报告"}：${detail}`);
    }
  }
  if (!expectedStyles.length && !reports.length) blockers.push("报告族没有可汇总的报告");
  return [...new Set(blockers)];
}

/**
 * Aggregate already-built single-report indexes without regenerating content.
 * A family is only a coordination boundary: facts, decisions and style
 * outputs remain owned by their individual report IDs.
 */
export function buildReportFamilyTrainingIndex({ reportFamilyId = "", companyKey = "", expectedStyleCodes = [], reports = [] } = {}) {
  const indexes = (Array.isArray(reports) ? reports : []).map(normalizeIndex);
  const identities = indexes.map(familyIdentity);
  const identity = identities[0] || {};
  const styles = unique(indexes.map(index => index.report?.style_code));
  const expectedStyles = unique(expectedStyleCodes);
  const missingStyles = expectedStyles.filter(style => !styles.includes(style));
  const mixedCompanies = unique(indexes.map(index => index.report?.company_id || index.report?.company_name));
  const blockers = familyBlockers({ reports: indexes, expectedStyles, missingStyles, mixedCompanies });
  const initializedItems = indexes.reduce((sum, index) => sum + Number(index.review?.total_items || 0), 0);
  const eligibleItems = indexes.reduce((sum, index) => sum + Number(index.training?.eligible_item_count || 0), 0);
  const readyReportCount = indexes.filter(index => index.training?.release_allowed === true).length;
  const standardReadyReportCount = indexes.filter(index => index.standard_applicability?.all_records_confirmed === true).length;
  const ready = indexes.length > 0 && !blockers.length;
  const nextActions = [...new Set([
    ...(missingStyles.length ? [`补齐报告族缺少的风格：${missingStyles.join("、")}`] : []),
    ...indexes.flatMap(index => Array.isArray(index.next_actions) ? index.next_actions.map(action => action?.label || "") : []),
  ].map(value => text(value, 300)).filter(Boolean))].map(label => ({ label }));
  return {
    schema_version: REPORT_FAMILY_TRAINING_INDEX_SCHEMA_VERSION,
    family: {
      report_family_id: text(reportFamilyId, 180) || identity.report_family_id || null,
      company_key: text(companyKey, 160) || null,
      company_id: identity.company_id || null,
      company_name: identity.company_name || null,
      industry_code: identity.industry_code || null,
      industry_name: identity.industry_name || null,
      report_year: identity.report_year || null,
      report_period: identity.report_period || null,
      style_codes: styles,
      expected_style_codes: expectedStyles,
    },
    reports: indexes,
    summary: {
      report_count: indexes.length,
      expected_report_count: expectedStyles.length || indexes.length,
      missing_style_codes: missingStyles,
      total_disclosure_items: initializedItems,
      eligible_item_count: eligibleItems,
      ready_report_count: readyReportCount,
      standard_ready_report_count: standardReadyReportCount,
      all_reports_ready: ready,
    },
    training: {
      release_allowed: ready,
      status: ready ? "ready_for_training_admin_review" : "blocked",
      blockers,
      note: "报告族只汇总各单份报告的人工审批结果；它不会重新生成正文，也不会把不同企业的事实合并。",
    },
    next_actions: nextActions,
  };
}

