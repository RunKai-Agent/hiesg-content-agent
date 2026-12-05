import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "../src/harness/tools/registry.mjs";
import { createRetrievalTools } from "../src/harness/tools/retrieval-tools.mjs";
import { createAnalysisTools } from "../src/harness/tools/analysis-tools.mjs";
import { createDeterministicVerifier } from "../src/harness/tools/verifier-tools.mjs";
import { buildInitialContext, compactMessages } from "../src/harness/context-engine.mjs";
import { createHarnessControlPlane } from "../src/harness/control-plane.mjs";
import { buildFastGenerationPlan } from "../src/service/fast-generation-policy.mjs";

test("Tool Registry 执行 JSON Schema 校验、超时控制与超长输出 Artifact 卸载", async () => {
  const registry = createToolRegistry({ maxOutputChars: 600, defaultTimeoutMs: 500 });
  registry.register({
    name: "echo_search",
    description: "测试检索",
    tier: "read",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", maxLength: 50 },
        topK: { type: "integer", minimum: 1, maximum: 5 },
      },
    },
    async handler({ query }) {
      if (query === "huge") return { text: "A".repeat(2000) };
      if (query === "slow") {
        await new Promise(r => setTimeout(r, 800));
        return { text: "late" };
      }
      return { query, ok: true };
    },
  });

  // 1. 缺少必填参数 -> TOOL_ARGS_SCHEMA_ERROR
  await assert.rejects(
    () => registry.execute("echo_search", {}),
    err => err.code === "TOOL_ARGS_SCHEMA_ERROR",
  );
  // 2. 非法附加参数 -> TOOL_ARGS_SCHEMA_ERROR
  await assert.rejects(
    () => registry.execute("echo_search", { query: "ok", evil: 1 }),
    err => err.code === "TOOL_ARGS_SCHEMA_ERROR",
  );
  // 3. 超出范围 -> TOOL_ARGS_SCHEMA_ERROR
  await assert.rejects(
    () => registry.execute("echo_search", { query: "ok", topK: 99 }),
    err => err.code === "TOOL_ARGS_SCHEMA_ERROR",
  );
  // 4. 超长输出自动卸载为 artifactRef
  const offloaded = await registry.execute("echo_search", { query: "huge" });
  assert.equal(offloaded.truncated, true);
  assert.match(offloaded.artifactRef, /^artifact:\/\/tool\/echo_search\//);
  const full = registry.getArtifact(offloaded.artifactRef);
  assert.equal(full.payload.text.length, 2000);

  // 5. 单工具超时 -> TOOL_TIMEOUT
  await assert.rejects(
    () => registry.execute("echo_search", { query: "slow" }),
    err => err.code === "TOOL_TIMEOUT",
  );
});

test("检索与分析工具：证据排序、服务业场景净化与多源数值冲突检测", async () => {
  const registry = createToolRegistry();
  registry.registerAll(createRetrievalTools({
    evidenceSpans: [
      { id: 101, file_name: "能源台账.pdf", page_number: 4, excerpt: "2025年公司总用电量12000千瓦时，范围二排放6.8吨二氧化碳当量。" },
      { id: 102, file_name: "员工手册.pdf", page_number: 2, excerpt: "公司建立年度合规培训制度。" },
    ],
    standardClauses: [
      { standard_id: "SSE_14", clause_id: "3.2", title: "温室气体排放", clause_text: "应当披露范围一和范围二温室气体排放量及核算口径。" },
    ],
    companyFacts: [
      { id: 1, item_id: "ghg-1", metric_code: "scope2_emissions", metric_name: "范围二排放", value_numeric: 6.8, unit: "吨二氧化碳当量", period_start: "2025-01-01", period_end: "2025-12-31", boundary: "公司总部" },
    ],
    tableRows: [
      { item_id: "ghg-1", metric_code: "scope2_emissions", metric: "范围二排放", value: "9.5", unit: "吨二氧化碳当量", period_start: "2025-01-01", period_end: "2025-12-31", boundary: "公司总部" },
    ],
    industryPatterns: [
      { industry_code: "S01", industry_name: "专业服务", expression_pattern: "生产车间锅炉废气排放达标。\n办公场所推行绿色照明与无纸化办公。" },
    ],
    serviceIndustry: true,
  }));
  registry.registerAll(createAnalysisTools({
    item: { itemId: "ghg-1", itemTitle: "温室气体排放量统计表", guidance: "披露排放量" },
    existingFacts: [
      { id: 1, item_id: "ghg-1", metric_code: "scope2_emissions", metric_name: "范围二排放", value_numeric: 6.8, unit: "吨二氧化碳当量", period_start: "2025-01-01", period_end: "2025-12-31", boundary: "公司总部" },
    ],
    tableRows: [
      { item_id: "ghg-1", metric_code: "scope2_emissions", metric: "范围二排放", value: "9.5", unit: "吨二氧化碳当量", period_start: "2025-01-01", period_end: "2025-12-31", boundary: "公司总部" },
    ],
  }));

  const spans = await registry.execute("search_evidence_spans", { query: "范围二排放", topK: 3 });
  assert.equal(spans.hits[0].evidenceSpanId, 101);

  const clauses = await registry.execute("get_standard_clauses", { query: "温室气体" });
  assert.equal(clauses.clauses.length, 1);
  assert.equal(clauses.clauses[0].standardId, "SSE_14");

  const patterns = await registry.execute("get_industry_patterns", {});
  assert.doesNotMatch(patterns.patterns[0].expressionPattern, /生产车间|锅炉/);
  assert.match(patterns.patterns[0].expressionPattern, /办公场所/);

  const conflicts = await registry.execute("check_fact_conflicts", {});
  assert.equal(conflicts.hasConflicts, true);
  assert.equal(conflicts.conflictCount, 1);
});

test("Context Engine 保持 Prefix Hash 100% 恒定、支持 Mandatory Bootstrap 与前缀不变量 Compaction", () => {
  const toolDefs = [{ name: "search_evidence_spans", description: "检索", parameters: { type: "object", properties: {} } }];
  const tablePlan = buildFastGenerationPlan({ itemTitle: "能源消耗统计表", guidance: "披露耗电量", tableRows: [{ metric: "用电量", value: "1000", unit: "千瓦时" }] });

  const ctx1 = buildInitialContext({
    item: { itemId: "e1", itemTitle: "能源消耗统计表", guidance: "披露耗电量" },
    plan: tablePlan,
    companyProfile: "企业名称：示例咨询公司\n行业定位：管理咨询",
    tableRows: [{ metric: "用电量", value: "1000", unit: "千瓦时" }],
    toolDefinitions: toolDefs,
  });
  const ctx2 = buildInitialContext({
    item: { itemId: "e2", itemTitle: "另一项", guidance: "其他指引" },
    plan: tablePlan,
    companyProfile: "企业名称：示例咨询公司",
    toolDefinitions: toolDefs,
  });

  // 相同策略与工具定义，系统前缀哈希 100% 恒定（最大化 DeepSeek Prefix Cache 命中）
  assert.equal(ctx1.prefixHash, ctx2.prefixHash);
  assert.equal(ctx1.bootstrapped, true);
  assert.match(ctx1.messages[1].content, /用电量：1000 千瓦时/);

  // 构造超长中间工具历史并触发 Compaction：Message 0 与 Message 1 必须逐字节保持不变
  const longMessages = [
    ...ctx1.messages,
    { role: "assistant", content: null, toolCalls: [{ id: "1", name: "search_evidence_spans", arguments: { query: "a" } }] },
    { role: "tool", toolCallId: "1", content: "X".repeat(3000) },
    { role: "assistant", content: null, toolCalls: [{ id: "2", name: "get_company_facts", arguments: {} }] },
    { role: "tool", toolCallId: "2", content: "Y".repeat(3000) },
    { role: "assistant", content: "草稿1" },
    { role: "user", content: "请修订" },
    { role: "assistant", content: "草稿2" },
    { role: "user", content: "最新反馈" },
  ];
  const compacted = compactMessages(longMessages, { maxChars: 4000, keepTailCount: 4 });
  assert.equal(compacted.compacted, true);
  assert.equal(compacted.removedCount, 4);
  assert.deepEqual(compacted.messages[0], ctx1.messages[0]);
  assert.deepEqual(compacted.messages[1], ctx1.messages[1]);
  assert.match(compacted.messages[2].content, /\[COMPACTED_TOOL_SUMMARY\]/);
  assert.equal(compacted.messages.length, 2 + 1 + 4);
});

test("Deterministic Verifier 严格执行三态判定（skipped / auto_adopted / conflict_preserved）并可与 Unit 2 Control Plane 贯通", async () => {
  // 1. 缺数据定量项 -> skipped
  const skipVerifier = createDeterministicVerifier({
    item: { itemId: "t-skip", itemTitle: "废弃物排放总量统计表", guidance: "披露产生总量" },
    tableRows: [],
    existingFacts: [],
    inputs: [],
    evidenceSpans: [],
    reportSources: [],
  });
  const skipOut = await skipVerifier({ content: "任何文本" });
  assert.equal(skipOut.outcome, "skipped");
  assert.equal(skipOut.skip.code, "enterprise_data_required");

  // 2. 存在多源数值冲突 -> conflict_preserved（即使正文长度和格式合格，也禁止 auto_adopted）
  const conflictVerifier = createDeterministicVerifier({
    item: { itemId: "t-conf", itemTitle: "范围二温室气体排放量", guidance: "披露范围二排放量" },
    existingFacts: [
      { id: 1, item_id: "t-conf", metric_code: "scope2", metric_name: "范围二排放", value_numeric: 100, unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" },
    ],
    tableRows: [
      { item_id: "t-conf", metric_code: "scope2", metric: "范围二排放", value: "150", unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" },
    ],
  });
  const longProse = "2025年度，公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部及各业务单元的用电台账、月度核对机制与管理层复核流程。依据公司2025年度能源消费统计记录，报告期内公司外购电力对应的范围二温室气体排放量为100吨二氧化碳当量，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗目标落实、绿色办公设备更新及员工低碳差旅倡议。同时，公司将用电效率与低碳运营纳入日常办公巡检和采购评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、减少非必要商务差旅等具体措施持续降低单位办公面积能耗，并定期向经营管理层汇报执行成效与改进计划，确保气候相关管理措施落到实处。";
  const conflictOut = await conflictVerifier({ content: longProse });
  assert.equal(conflictOut.passed, false);
  assert.equal(conflictOut.outcome, "conflict_preserved");
  assert.ok(conflictOut.issues.some(i => i.code === "unresolved_fact_conflict"));

  // 3. 无冲突、数据齐全、含 Markdown 表格 -> 分离表格并返回 auto_adopted，完整贯通 Control Plane
  const tableRows = [{ item_id: "t-ok", metric_code: "elec", metric: "办公用电量", value: "12000", unit: "千瓦时", period_start: "2025", boundary: "总部" }];
  const plan = buildFastGenerationPlan({
    itemTitle: "办公能源消耗统计表",
    guidance: "披露办公用电量与节能措施",
    tableRows,
    industry: "管理咨询",
    companyProfile: "企业名称：示例咨询公司\n行业定位：管理咨询",
  });
  const registry = createToolRegistry();
  registry.registerAll(createRetrievalTools({ tableRows, serviceIndustry: plan.serviceIndustry }));
  const initial = buildInitialContext({
    item: { itemId: "t-ok", itemTitle: "办公能源消耗统计表", guidance: "披露办公用电量与节能措施" },
    plan,
    companyProfile: "企业名称：示例咨询公司\n行业定位：管理咨询",
    tableRows,
    toolDefinitions: registry.getToolDefinitions(),
  });
  const okVerifier = createDeterministicVerifier({
    item: { itemId: "t-ok", itemTitle: "办公能源消耗统计表", guidance: "披露办公用电量与节能措施" },
    plan,
    tableRows,
    existingFacts: [],
  });

  const cp = createHarnessControlPlane();
  const runResult = await cp.executeRun({
    userId: 1,
    reportId: "rep-u3",
    itemId: "t-ok",
    initialMessages: initial.messages,
    prefixHash: initial.prefixHash,
    toolDefinitions: registry.getToolDefinitions(),
    allowedTools: registry.getAllowedToolsMap(),
    toolExecutor: (name, args, ctx) => registry.execute(name, args, ctx),
    verifier: okVerifier,
    modelClient: {
      async generateWithTools() {
        return {
          content: `${longProse.replace("100吨二氧化碳当量", "12000千瓦时")}\n\n办公能源消耗统计表\n| 指标 | 数值 | 单位 |\n| --- | --- | --- |\n| 办公用电量 | 12000 | 千瓦时 |`,
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 800, outputTokens: 260, cachedInputTokens: 500 },
        };
      },
    },
  });

  assert.equal(runResult.status, "completed");
  assert.equal(runResult.outcome, "auto_adopted");
  assert.equal(runResult.autoAdoptAllowed, true);
  assert.equal(runResult.verdict.tableCount, 1);
  assert.equal(runResult.verdict.tableData.rows[0].value, "12000");
  assert.doesNotMatch(runResult.content, /\| --- \|/);
});

test("回归：纯文本正文错误数字(999吨 vs 100吨)被硬拦截，且无资料定性项自动跳过", async () => {
  const longBase = "2025年度，公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部及各业务单元的用电台账、月度核对机制与管理层复核流程。依据公司2025年度能源消费统计记录，报告期内公司外购电力对应的范围二温室气体排放量为999吨，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗目标落实、绿色办公设备更新及员工低碳差旅倡议。同时，公司将用电效率与低碳运营纳入日常办公巡检和采购评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、减少非必要商务差旅等具体措施持续降低单位办公面积能耗，并定期向经营管理层汇报执行成效与改进计划，确保气候相关管理措施落到实处。";

  // 1. 企业事实为范围二排放 100 吨，候选正文写成 999 吨 -> 必须拦截（conflict_preserved）
  const mismatchVerifier = createDeterministicVerifier({
    item: { itemId: "ghg-2", itemTitle: "范围二温室气体排放量", guidance: "披露范围二排放量" },
    existingFacts: [
      { id: 1, item_id: "ghg-2", metric_code: "scope2", metric_name: "范围二温室气体排放量", value_numeric: 100, unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" },
    ],
    tableRows: [],
  });
  const mismatchOut = await mismatchVerifier({ content: longBase });
  assert.equal(mismatchOut.passed, false);
  assert.equal(mismatchOut.outcome, "conflict_preserved");
  assert.ok(mismatchOut.issues.some(i => i.code === "prose_fact_value_mismatch"));

  // 2. 定性项（公司治理架构）没有任何企业资料 -> 必须跳过（skipped）
  const qualSkipVerifier = createDeterministicVerifier({
    item: { itemId: "gov-1", itemTitle: "公司ESG治理架构与职责分工", guidance: "说明董事会与管理层职责" },
    inputs: [],
    tableRows: [],
    existingFacts: [],
    evidenceSpans: [],
    reportSources: [],
  });
  const qualOut = await qualSkipVerifier({ content: longBase });
  assert.equal(qualOut.passed, false);
  assert.equal(qualOut.outcome, "skipped");
  assert.equal(qualOut.skip.code, "no_enterprise_filing_content");
});

test("回归：单轮多工具调用(2个tool_calls)压缩时必须整轮保留或整轮压缩，绝不拆散调用与结果", () => {
  const prefix = [
    { role: "system", content: "系统规则" },
    { role: "user", content: "披露项清单" },
  ];
  const messages = [
    ...prefix,
    // 第 1 轮（较早）：单工具调用
    { role: "assistant", content: null, toolCalls: [{ id: "tc_old", name: "get_standard_clauses", arguments: { query: "治理" } }] },
    { role: "tool", toolCallId: "tc_old", content: "A".repeat(2500) },
    // 第 2 轮（尾部）：同轮并发发出 2 个工具调用 + 2 个工具返回（共 3 条消息）
    {
      role: "assistant",
      content: null,
      toolCalls: [
        { id: "tc_multi_1", name: "search_evidence_spans", arguments: { query: "碳排放" } },
        { id: "tc_multi_2", name: "get_company_facts", arguments: { metricQuery: "范围二" } },
      ],
    },
    { role: "tool", toolCallId: "tc_multi_1", content: "B".repeat(2000) },
    { role: "tool", toolCallId: "tc_multi_2", content: "C".repeat(2000) },
  ];

  // keepTailCount = 2 恰好落在该 3 消息多工具组的中间：压缩器必须把整组 3 条全部保留，绝不丢弃父 assistant.toolCalls！
  const compacted = compactMessages(messages, { maxChars: 3000, keepTailCount: 2 });
  assert.equal(compacted.compacted, true);
  assert.equal(compacted.removedCount, 2); // 只压缩了第 1 轮（assistant + tool）
  assert.deepEqual(compacted.messages[0], prefix[0]);
  assert.deepEqual(compacted.messages[1], prefix[1]);
  assert.match(compacted.messages[2].content, /\[COMPACTED_TOOL_SUMMARY\]/);

  // 验证剩余尾部每一条 role:"tool" 都能在前面的 assistant.toolCalls 中找到对应 id
  const tail = compacted.messages.slice(3);
  assert.equal(tail.length, 3);
  assert.equal(tail[0].role, "assistant");
  assert.equal(tail[0].toolCalls.length, 2);
  assert.equal(tail[1].role, "tool");
  assert.equal(tail[1].toolCallId, "tc_multi_1");
  assert.equal(tail[2].role, "tool");
  assert.equal(tail[2].toolCallId, "tc_multi_2");
});
