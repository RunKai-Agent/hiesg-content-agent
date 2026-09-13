import assert from "node:assert/strict";
import test from "node:test";

import {
  assessGeneratedDraft,
  buildFastGenerationPlan,
  buildRepairInstruction,
  sanitizeIndustryReferenceContext,
} from "../src/service/fast-generation-policy.mjs";

test("送审正文把保守缺省句式判为需要重写", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司突发重大环境事件相关信息。",
    guidance: "披露重大环境事件识别、报告、处置和整改情况。",
  });
  const draft = `${"公司建立环境事件管理流程，明确责任部门和报告路径。".repeat(8)}本报告期暂未单独列示该项数据，相关统计口径正在完善。`;
  const quality = assessGeneratedDraft(draft, plan);

  assert.equal(quality.shouldRepair, true);
  assert.ok(quality.issues.some(issue => issue.code === "conservative_void_language"));
});

test("缺少企业数值时仍要求写出完整管理事实链", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司突发重大环境事件相关信息。",
    guidance: "披露重大环境事件识别、报告、处置和整改情况。",
  });
  const instruction = buildRepairInstruction({
    content: "本报告期暂未单独列示该项数据。",
    assessment: {
      issues: [{ code: "conservative_void_language", severity: "error", message: "正文以缺少资料代替实质披露。" }],
    },
    plan,
    companyName: "测试企业",
    itemTitle: "公司突发重大环境事件相关信息。",
  });

  assert.match(instruction, /业务场景/);
  assert.match(instruction, /责任主体/);
  assert.match(instruction, /流程/);
  assert.match(instruction, /控制动作/);
  assert.match(instruction, /记录与复核/);
  assert.match(instruction, /结果用途/);
  assert.match(instruction, /不得使用“暂未、尚未、待补充、待核实、正在完善”/);
  assert.match(instruction, /不得把同行数值改写为本企业实绩/);
});

test("具体且不冒充结果的管理披露不触发保守语言缺陷", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司突发重大环境事件相关信息。",
    guidance: "披露重大环境事件识别、报告、处置和整改情况。",
  });
  const draft = [
    "公司将办公场所、差旅活动、信息设备运行以及受托项目现场纳入环境事件识别范围，由项目负责人或办公管理人员发现异常后登记事件时间、地点、影响对象和初步影响，并向经营管理负责人报告。",
    "事件按影响范围和持续时间分级处理：一般异常由责任人员当日处置并留存记录，可能影响人员安全、客户交付或公共环境的事项立即升级，由管理层协调现场控制、外部联络和业务连续性安排。",
    "处置结束后，责任人员复核原因、影响范围和控制效果，将整改任务、完成时限和验证结果写入事件台账；复盘结果用于修订办公检查清单、供应商要求和项目现场作业提示。",
  ].join("");
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(!quality.issues.some(issue => issue.code === "conservative_void_language"));
});

test("管理咨询企业正文出现成套制造业场景时要求重写", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司环境合规管理目标及相关指标。",
    guidance: "披露环境合规目标、管理措施和进展。",
    industry: "管理咨询与ESG专业服务",
    businessActivities: ["ESG战略咨询", "可持续发展报告编制", "政策与标准研究"],
  });
  const draft = [
    "公司围绕生产车间、生产设备和工艺流程开展环境管理，建立排污许可台账。",
    "责任部门核对废水和废气排放，并凭危险废物转移联单确认处置结果。",
    "管理层根据污染防治设施运行记录安排整改，形成年度目标评价。",
  ].join("");
  const quality = assessGeneratedDraft(draft.repeat(3), plan);

  assert.equal(plan.serviceIndustry, true);
  assert.ok(quality.issues.some(issue => issue.code === "industry_scenario_mismatch"));
  assert.equal(quality.shouldRepair, true);
});

test("管理咨询企业出现单个制造业专属场景也必须拦截", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司环境合规管理流程和措施。",
    guidance: "披露环境合规管理流程和执行措施。",
    industry: "管理咨询与专业服务",
    businessActivities: ["ESG战略咨询", "可持续发展报告编制"],
  });
  const draft = "公司将办公场所、员工差旅和咨询项目交付纳入环境管理，项目人员进入客户现场时遵守现场要求；同时公司负责生产车间的排污许可管理。".repeat(4);
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(quality.issues.some(issue => issue.code === "industry_scenario_mismatch"));
  assert.equal(quality.shouldRepair, true);
});

test("管理咨询企业拦截案例中的制造加工和门窗场景", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司议题重要性分析结果。",
    guidance: "披露重要性议题与业务活动的关系。",
    industry: "管理咨询与专业服务",
    businessActivities: ["ESG战略咨询", "可持续发展报告编制"],
  });
  const draft = "环境议题与模具及零部件加工、门窗制造加工、建筑用金属配件制造等生产环节直接相关。".repeat(8);
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(quality.issues.some(issue => issue.code === "industry_scenario_mismatch"));
});

test("行业字段缺失时仍可从企业画像识别专业服务企业", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司环境合规管理流程和措施。",
    guidance: "披露环境合规管理流程和执行措施。",
    companyProfile: "公司是一家专业化管理咨询机构，提供ESG战略咨询和报告编制服务。",
  });

  assert.equal(plan.serviceIndustry, true);
});

test("服务企业明确排除自身制造业边界时不误报行业错配", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司信息。",
    guidance: "披露公司基本情况和业务边界。",
    industry: "管理咨询与专业服务",
    businessActivities: ["ESG战略咨询"],
  });
  const draft = "公司提供ESG战略咨询，日常运营以北京办公场所和咨询项目交付为主，不拥有生产车间、生产线或排污设施。".repeat(4);
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(!quality.issues.some(issue => issue.code === "industry_scenario_mismatch"));
});

test("企业画像被逐字重复时要求修订", () => {
  const profile = "公司提供ESG战略咨询、可持续发展报告编制和政策与标准研究，日常运营以北京办公场所、员工活动、商务差旅和咨询项目交付为主。";
  const plan = buildFastGenerationPlan({
    itemTitle: "公司信息。",
    guidance: "披露公司基本情况。",
    industry: "管理咨询与专业服务",
    businessActivities: ["ESG战略咨询"],
    companyProfile: profile,
  });
  const quality = assessGeneratedDraft(`${profile}\n公司基本情况与报告范围保持一致。\n${profile}`, plan);

  assert.ok(quality.issues.some(issue => issue.code === "repeated_enterprise_profile"));
  assert.equal(quality.shouldRepair, true);
});

test("专业服务企业的外部参考资料过滤制造业场景但保留服务业事实", () => {
  const source = "- 制造业案例：生产车间每月开展设备点检\n- 专业服务案例：办公区每季度检查用电和纸张使用\n- 客户生产经营活动不纳入本公司统计边界";
  const sanitized = sanitizeIndustryReferenceContext(source, { serviceIndustry: true, limit: 2000 });

  assert.doesNotMatch(sanitized, /生产车间/u);
  assert.match(sanitized, /办公区每季度检查/u);
  assert.match(sanitized, /客户生产经营活动不纳入/u);
});

test("修订指令携带企业业务画像并要求替换错配场景", () => {
  const plan = buildFastGenerationPlan({
    itemTitle: "公司环境合规管理目标及相关指标。",
    industry: "管理咨询与ESG专业服务",
    businessActivities: ["ESG战略咨询", "可持续发展报告编制"],
  });
  const instruction = buildRepairInstruction({
    content: "公司管理生产车间、排污许可和危险废物转移联单。".repeat(15),
    assessment: { issues: [{ code: "industry_scenario_mismatch", severity: "error", message: "业务场景与企业行业不匹配。" }] },
    plan,
    companyName: "测试企业",
    itemTitle: "公司环境合规管理目标及相关指标。",
  });

  assert.match(instruction, /管理咨询与ESG专业服务/);
  assert.match(instruction, /ESG战略咨询/);
  assert.match(instruction, /办公运营/);
});
