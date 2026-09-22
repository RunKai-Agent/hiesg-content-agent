import test from "node:test";
import assert from "node:assert/strict";
import {
  companyIdForIdentity,
  extractCompanyIdentity,
  isUnconfirmedCompanyName,
  normalizeLegalName,
  sameCompanyIdentity,
} from "../src/service/company-identity.mjs";

test("从企业资料正文识别主体和统一社会信用代码", () => {
  const identity = extractCompanyIdentity(`
    2025年度可持续发展报告
    报告主体：上海示例科技股份有限公司
    统一社会信用代码：91310000MA1A2B3C4D
    本报告覆盖公司总部及分支机构。
  `);
  assert.equal(identity.primary.legal_name, "上海示例科技股份有限公司");
  assert.equal(identity.registration_id, "91310000MA1A2B3C4D");
  assert.equal(identity.status, "pending_confirmation");
});

test("不会从文件名猜测企业，普通参考文本没有主体候选", () => {
  const identity = extractCompanyIdentity("同行业公开报告参考：本报告讨论可持续发展管理实践。");
  assert.equal(identity.detected, false);
  assert.equal(identity.primary, null);
});

test("不会把以集团或股份结尾的普通句子误判为企业名称", () => {
  const identity = extractCompanyIdentity("专项工作组负责通过可持续发展管理体系推动和跟进集团目标落地，并对回购A股股份方案进行审议。");
  assert.equal(identity.detected, false);
  assert.equal(identity.primary, null);
});

test("报告声明和封底名称优先于文中监管机构名称", () => {
  const identity = extractCompanyIdentity(`
    公司严格遵守香港联合交易所有限公司的相关规则。
    使用说明 顺丰控股股份有限公司在2025年1月1日至2025年12月31日期间参照GRI标准编制报告。
    地址：中国广东省深圳市南山区
    顺丰控股股份有限公司
  `);
  assert.equal(identity.primary.legal_name, "顺丰控股股份有限公司");
});

test("企业名称归一化和企业键稳定", () => {
  assert.equal(normalizeLegalName("企业名称：上海示例科技股份有限公司"), "上海示例科技股份有限公司");
  assert.equal(sameCompanyIdentity("上海示例科技股份有限公司", "上海示例科技股份有限公司"), true);
  assert.equal(companyIdForIdentity("上海示例科技股份有限公司", "91310000MA1A2B3C4D"), companyIdForIdentity("上海示例科技股份有限公司", "91310000MA1A2B3C4D"));
  assert.equal(isUnconfirmedCompanyName("未确认企业"), true);
  assert.equal(isUnconfirmedCompanyName("上海示例科技股份有限公司"), false);
});
