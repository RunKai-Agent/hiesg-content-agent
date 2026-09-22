import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  assessEnterpriseDataAvailability,
  assessGeneratedDraft,
  buildFastGenerationPlan,
  buildRepairInstruction,
  countProseCharacters,
  remainingRepairTokenBudget,
  sanitizeIndustryReferenceContext,
} from "../src/service/fast-generation-policy.mjs";

test("三类披露项不设正文硬字数上限但保留后台单项预算控制", () => {
  const factual = buildFastGenerationPlan({ itemTitle: "公司治理架构", guidance: "披露治理职责。" });
  const table = buildFastGenerationPlan({ itemTitle: "能源消耗数据表", guidance: "披露总量、强度和单位。", tableRows: [{ metric: "用电量" }] });
  const complex = buildFastGenerationPlan({ itemTitle: "气候情景分析", guidance: "披露风险、机遇和韧性。" });

  for (const plan of [factual, table, complex]) {
    assert.match(plan.targetLength, /不设正文硬字数上限/);
    assert.equal(plan.maximumLength, null);
    assert.ok(plan.outputTokenBudget >= plan.maxTokens);
    assert.ok(plan.outputTokenBudget <= 2400);
  }
});

test("正文超过原有650字目标不再被判为错误", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "公司治理架构", guidance: "披露治理职责。" });
  const quality = assessGeneratedDraft("经营管理负责人根据项目台账审阅执行记录并跟踪整改闭环。".repeat(35), plan);

  assert.ok(quality.proseLength > 650);
  assert.ok(!quality.issues.some(issue => issue.code === "content_too_long"));
});

test("统计表行不计入300至600字正文篇幅", () => {
  const prose = "项目负责人按月汇总用电、差旅和采购记录，经营管理负责人复核统计边界、凭证来源和异常波动，结果用于安排节能措施与年度目标。".repeat(3);
  const table = Array.from({ length: 30 }, (_, index) => `| 指标${index + 1} | ${index + 1} | 项 |`).join("\n");

  assert.equal(countProseCharacters(`${prose}\n${table}`), countProseCharacters(prose));
});

test("修订指令不设字符上限且不向模型展示预算控制", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "公司治理架构", guidance: "披露治理职责。" });
  const instruction = buildRepairInstruction({
    content: "经营管理负责人复核项目记录。".repeat(60),
    assessment: { issues: [{ code: "content_too_long", severity: "error", message: "正文过长。" }] },
    plan,
    companyName: "测试企业",
    itemTitle: "公司治理架构",
  });

  assert.match(instruction, /不设置字符数上限/);
  assert.doesNotMatch(instruction, /令牌预算|token budget/iu);
});

test("生成与修订共享后台单项预算控制", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "公司治理架构", outputTokenBudget: 1000 });
  assert.equal(plan.outputTokenBudget, 1000);
  assert.equal(remainingRepairTokenBudget(plan, { outputTokens: 720 }), 280);
  assert.equal(remainingRepairTokenBudget(plan, {}), 220);
});

test("必须依赖数据的披露项只接受企业输入中的数值和单位", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "能源利用数据表", tableRows: [{ metric: "综合能源消耗量", unit: "吨标煤" }] });
  assert.equal(plan.requiresEnterpriseData, true);
  assert.equal(assessEnterpriseDataAvailability({ tableRows: [{ metric: "综合能源消耗量", value: "", unit: "吨标煤" }] }).available, false);
  assert.equal(assessEnterpriseDataAvailability({ tableRows: [{ metric: "综合能源消耗量", value: "128.6", unit: "吨标煤" }] }).available, true);
  assert.equal(assessEnterpriseDataAvailability({ itemTitle: "能源利用数据表", reportSources: "2025年度综合能源消耗量为128.6吨标煤。" }).available, true);
  assert.equal(assessEnterpriseDataAvailability({ itemTitle: "能源利用数据表", reportSources: "2025年度员工总数为1286人。" }).available, false);
  assert.equal(assessEnterpriseDataAvailability({ reportSources: "行业案例建议披露综合能源消耗量。" }).available, false);
});

test("只有空表结构时仍判定缺少企业数据", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "能源利用数据表", tableRows: [{ metric: "综合能源消耗量", unit: "吨标煤" }] });
  const quality = assessGeneratedDraft("公司按月归集能源记录并形成统计表。\n| 指标 | 数值 | 单位 |\n|---|---:|---|\n| 综合能源消耗量 | | 吨标煤 |".repeat(5), plan);
  assert.ok(quality.issues.some(issue => issue.code === "quantitative_content_missing"));
});

test("单项和批量入口都能识别缺数据跳过结果", async () => {
  const [route, app, quickFill] = await Promise.all([
    readFile(new URL("../src/routes/filing.mjs", import.meta.url), "utf8"),
    readFile(new URL("../outputs/app.js", import.meta.url), "utf8"),
    readFile(new URL("../outputs/ux-v5.js", import.meta.url), "utf8"),
  ]);
  assert.match(route, /code:\s*"enterprise_data_required"/u);
  assert.match(route, /GENERATION_REQUIRED_DATA_NOT_RENDERED/u);
  assert.match(route, /\[GENERATION_TOKEN_WALL\]/u);
  assert.match(route, /single_item_output_token_wall/u);
  assert.match(app, /result\.skipped/u);
  assert.doesNotMatch(app, /令牌预算|outputTokenBudget/iu);
  assert.match(quickFill, /generated\.skipped/u);
  assert.match(quickFill, /counts\.skipped \+= 1/u);
  assert.doesNotMatch(quickFill, /令牌预算|outputTokenBudget/iu);
});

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

test("不同行业经验不是同行案例泄露", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "公司治理", guidance: "披露董事会组成和监督职责。" });
  const draft = "董事会成员具有经济、法律、会计和工商管理背景，并具备不同行业经验和专业资格。董事会依照议事规则审议战略目标、风险事项及整改进展，经营管理层负责把决议转化为年度任务，责任部门按月汇总执行记录，内部审计通过抽样检查和问题台账验证落实情况。对检查发现的偏差，责任部门明确整改负责人和完成时限，复核人员依据会议纪要、业务记录和整改凭证确认闭环结果，相关结论用于下一年度风险评估和资源配置。";
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(!quality.issues.some(issue => issue.code === "internal_reference_visible"));
});

test("普通用词表达不再作为质量错误或自动修订依据", () => {
  const plan = buildFastGenerationPlan({ itemTitle: "能源利用管理流程", guidance: "披露能源识别、控制与复核流程。" });
  const draft = "能源主管按月汇总电力和燃料记录，复核人员核对计量口径与异常波动。".repeat(8)
    + "在能源采购方面，公司核对采购凭证；在能源使用方面，公司跟踪设备运行记录。";
  const quality = assessGeneratedDraft(draft, plan);

  assert.ok(!quality.issues.some(issue => issue.code === "repeated_aspect_phrase"));
  assert.equal(quality.shouldRepair, false);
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
