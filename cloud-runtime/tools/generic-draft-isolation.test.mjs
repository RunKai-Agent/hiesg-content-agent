import test from "node:test";
import assert from "node:assert/strict";
import { buildPreparedDisclosureDraft } from "../src/service/prepared-disclosure-draft.mjs";

const item = {
  id: "1",
  l1: "公司信息",
  l2: "主体信息",
  item: "公司信息。",
  guidance: "描述公司的主营业务、经营边界和报告期间。",
};

function context(companyId, business, value) {
  return {
    company_id: companyId,
    company_name: companyId === "company-alpha" ? "甲方新能源有限公司" : "乙方物流服务有限公司",
    industry_name: companyId === "company-alpha" ? "新能源制造" : "物流服务",
    business_activities: [business],
    organizational_boundary: "境内自有办公及生产/服务场所，报告期内纳入统一管理的员工和设备",
    report_year: "2025",
    report_period: "年度",
  };
}

function fact(companyId, value) {
  return [{
    item_id: "1",
    company_id: companyId,
    metric_name: "员工人数",
    value_text: String(value),
    unit: "人",
    period: "2025年度",
    boundary: "报告主体自身员工",
    source_scope: "enterprise",
  }];
}

test("不同企业上下文生成的回退稿不串用业务活动和事实数值", () => {
  const alpha = buildPreparedDisclosureDraft({ item, reportContext: context("company-alpha", "锂电池材料研发、生产和销售", 42), facts: fact("company-alpha", 42) });
  const beta = buildPreparedDisclosureDraft({ item, reportContext: context("company-beta", "仓储、运输组织和供应链服务", 17), facts: fact("company-beta", 17) });

  assert.match(alpha, /锂电池材料研发、生产和销售/u);
  assert.match(alpha, /员工人数为42人/u);
  assert.doesNotMatch(alpha, /仓储、运输组织和供应链服务|员工人数为17人/u);
  assert.match(beta, /仓储、运输组织和供应链服务/u);
  assert.match(beta, /员工人数为17人/u);
  assert.doesNotMatch(beta, /锂电池材料研发、生产和销售|员工人数为42人/u);
  assert.doesNotMatch(`${alpha}\n${beta}`, /金言玉策|北京金言/u);
});

test("非服务业企业的回退稿不套用专业服务场景", () => {
  const manufacturing = buildPreparedDisclosureDraft({
    item: {
      id: "ESG.BASE.008",
      l1: "环境维度议题",
      l2: "环境合规管理",
      item: "【影响、风险和机遇管理】公司在环境合规管理方面的管理流程和措施。",
      guidance: "披露环境合规责任、管理流程、适用要求和异常处置。",
    },
    reportContext: {
      company_id: "company-manufacturing",
      company_name: "丙制造有限公司",
      industry_name: "装备制造业",
      business_activities: ["工业设备制造", "生产基地运营"],
      organizational_boundary: "总部及两座生产基地",
      report_year: "2025",
      report_period: "年度",
    },
  });
  assert.match(manufacturing, /工业设备制造、生产基地运营/u);
  assert.match(manufacturing, /生产或服务环节/u);
  assert.doesNotMatch(manufacturing, /轻资产专业服务|办公、差旅、设备、资料交付/u);
});
