import assert from "node:assert/strict";
import test from "node:test";
import { createHarnessControlPlane, createMemoryLedgerClient } from "../src/harness/control-plane.mjs";
import { createMemoryStepStore } from "../src/harness/middleware/trajectory-logger.mjs";

const ALLOWED_TOOLS = new Map([
  ["search_evidence_spans", { tier: "read", trustLevel: "untrusted_data" }],
  ["check_fact_conflicts", { tier: "analyze", trustLevel: "untrusted_data" }],
]);

const TOOL_DEFS = [
  { name: "search_evidence_spans", description: "检索证据", parameters: { type: "object", properties: { query: { type: "string" } } } },
];

test("正常多步闭环：Tool 取证 -> 初稿 Verifier 报错 -> 自修通过 -> outcome=auto_adopted", async () => {
  const cp = createHarnessControlPlane();
  let callIndex = 0;
  const events = [];

  const modelClient = {
    calculateCost: usage => Number((((usage.inputTokens || 0) * 0.15 + (usage.outputTokens || 0) * 0.6) / 1e6).toFixed(12)),
    async generateWithTools(messages) {
      callIndex += 1;
      if (callIndex === 1) {
        return {
          content: "",
          toolCalls: [{ id: "tc_1", name: "search_evidence_spans", arguments: { query: "范围一排放" }, rawArguments: "{\"query\":\"范围一排放\"}", parseError: null }],
          finishReason: "tool_calls",
          usage: { inputTokens: 1000, outputTokens: 50, cachedInputTokens: 0 },
          rawProviderMeta: { model: "deepseek-v4-flash" },
        };
      }
      if (callIndex === 2) {
        return {
          content: "公司开展了碳排放管理工作，具体数据暂未统计。",
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 1400, outputTokens: 80, cachedInputTokens: 1000 },
          rawProviderMeta: { model: "deepseek-v4-flash" },
        };
      }
      // 第 3 次：收到 Verifier 反馈后定点修订
      assert.match(messages[messages.length - 1].content, /quantitative_content_missing/);
      return {
        content: "2025年度公司范围一温室气体排放量为120吨二氧化碳当量，数据来源《2025年能源台账》。",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 1600, outputTokens: 100, cachedInputTokens: 1400 },
        rawProviderMeta: { model: "deepseek-v4-flash" },
      };
    },
  };

  let verifyCount = 0;
  const result = await cp.executeRun({
    userId: 7,
    reportId: "rep-1",
    companyKey: "comp-a",
    itemId: "item-ghg-1",
    clientRequestId: "cli-req-1",
    batchId: "batch-1",
    initialMessages: [{ role: "system", content: "系统规则" }, { role: "user", content: "起草范围一排放" }],
    toolDefinitions: TOOL_DEFS,
    allowedTools: ALLOWED_TOOLS,
    modelClient,
    toolExecutor: async (name, args) => ({ spans: [{ id: 101, query: args.query, text: "2025年范围一排放120吨二氧化碳当量" }] }),
    verifier: async ({ content }) => {
      verifyCount += 1;
      if (!/120吨二氧化碳当量/.test(content)) {
        return {
          passed: false,
          status: "failed",
          score: 50,
          issues: [{ code: "quantitative_content_missing", severity: "error", message: "缺少带单位的企业排放数值" }],
        };
      }
      return { passed: true, status: "passed", score: 100, issues: [] };
    },
    eventSink: ev => events.push(ev),
  });

  assert.equal(result.status, "completed");
  assert.equal(result.outcome, "auto_adopted");
  assert.equal(result.autoAdoptAllowed, true);
  assert.match(result.content, /120吨二氧化碳当量/);
  assert.equal(callIndex, 3);
  assert.equal(verifyCount, 2);
  assert.equal(result.usageSummary.repairRounds, 1);
  assert.equal(cp.ledger.entries.size, 3);
  assert.ok(events.every(ev => ev.reportId === "rep-1" && ev.companyKey === "comp-a" && ev.clientRequestId === "cli-req-1" && ev.batchId === "batch-1"));
});

test("故障瞬间防重扣费：模型已返回但写步骤前崩溃重启 -> 恢复绝不静默重发、标记待核对、账本唯一去重", async () => {
  const stepStore = createMemoryStepStore();
  const ledgerClient = createMemoryLedgerClient();
  const cp = createHarnessControlPlane({ stepStore, ledgerClient });
  const runId = "run-crash-reconcile-1";
  let providerInvocations = 0;
  let capturedLedgerTxId = "";

  const modelClient = {
    calculateCost: () => 0.001234,
    async generateWithTools() {
      providerInvocations += 1;
      return {
        content: "已生成的正文",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 1000, outputTokens: 200 },
        rawProviderMeta: { model: "deepseek-v4-flash" },
      };
    },
  };

  // 第一次运行：模型已返回且客户账本已入账，但在步骤写 completed 前模拟进程崩溃
  await assert.rejects(
    () => cp.executeRun({
      runId,
      userId: 9,
      reportId: "rep-crash",
      itemId: "item-1",
      initialMessages: [{ role: "user", content: "测试崩溃" }],
      modelClient,
      providerCapabilities: { supportsIdempotencyLookup: false },
      onAfterModelBeforePersist: async ({ ledgerTxId }) => {
        capturedLedgerTxId = ledgerTxId;
        throw new Error("SIMULATED_PROCESS_CRASH_BEFORE_STEP_PERSIST");
      },
    }),
    /SIMULATED_PROCESS_CRASH_BEFORE_STEP_PERSIST/,
  );

  assert.equal(providerInvocations, 1);
  assert.equal(ledgerClient.entries.size, 1);
  const stepsAfterCrash = await stepStore.listSteps(runId);
  assert.equal(stepsAfterCrash.length, 1);
  assert.equal(stepsAfterCrash[0].status, "dispatched");

  // 验证客户账本按 ledger_tx_id 强去重：重复结算同一流水绝不重复扣费
  const dupSettle = await ledgerClient.settleUsage({
    ledgerTxId: capturedLedgerTxId,
    runId,
    stepIndex: 0,
    usage: { inputTokens: 1000, outputTokens: 200 },
    costUsd: 0.001234,
  });
  assert.equal(dupSettle.duplicate, true);
  assert.equal(ledgerClient.entries.size, 1);
  assert.equal(ledgerClient.totalCostUsd(), 0.001234);

  // 服务重启后使用同一 runId 恢复：对不支持反查的供应商，绝不静默重发！
  const resumed = await cp.executeRun({
    runId,
    userId: 9,
    reportId: "rep-crash",
    itemId: "item-1",
    initialMessages: [{ role: "user", content: "测试崩溃" }],
    modelClient,
    providerCapabilities: { supportsIdempotencyLookup: false },
  });

  assert.equal(providerInvocations, 1, "恢复时绝不能静默重发上游模型请求");
  assert.equal(resumed.status, "reconciliation_required");
  assert.equal(resumed.outcome, "conflict_preserved");
  assert.equal(resumed.autoAdoptAllowed, false);
  assert.equal(resumed.unresolvedReason.code, "PROVIDER_RECONCILIATION_REQUIRED");
  assert.equal(ledgerClient.entries.size, 1);

  // 第二次恢复同一个 runId：必须继续保持 reconciliation_required，绝不能静默重发
  const resumedSecondTime = await cp.executeRun({
    runId,
    userId: 9,
    reportId: "rep-crash",
    itemId: "item-1",
    initialMessages: [{ role: "user", content: "测试崩溃" }],
    modelClient,
    providerCapabilities: { supportsIdempotencyLookup: false },
  });
  assert.equal(providerInvocations, 1, "第二次恢复同一 runId 仍绝不能静默重发");
  assert.equal(resumedSecondTime.status, "reconciliation_required");
  assert.equal(resumedSecondTime.outcome, "conflict_preserved");
  assert.equal(resumedSecondTime.autoAdoptAllowed, false);
  assert.equal(ledgerClient.entries.size, 1);
});

test("已完成步骤断点续跑：跳过已完成 Step 0-1，从 Step 2 继续且不重复扣费", async () => {
  const stepStore = createMemoryStepStore();
  const ledgerClient = createMemoryLedgerClient();
  const cp = createHarnessControlPlane({ stepStore, ledgerClient });
  const runId = "run-resume-clean-1";

  // 预置已完成的 Step 0 (llm_step) 与 Step 1 (tool_call)
  await stepStore.upsertRun({ runId, status: "running", reportId: "rep-2", itemId: "item-2" });
  await stepStore.updateStep(runId, 0, {
    phase: "llm_step",
    status: "completed",
    inputTokens: 800,
    outputTokens: 40,
    costUsd: 0.0002,
    toolResultSummary: { checkpointMessages: [{ role: "user", content: "问题" }] },
  });
  await stepStore.updateStep(runId, 1, {
    phase: "tool_call",
    status: "completed",
    toolName: "search_evidence_spans",
    toolResultSummary: {
      checkpointMessages: [
        { role: "user", content: "问题" },
        { role: "assistant", content: null, toolCalls: [{ id: "tc_0", name: "search_evidence_spans", arguments: { query: "水耗" } }] },
        { role: "tool", toolCallId: "tc_0", content: "{\"data\":{\"spans\":[\"2025年用水量500立方米\"]}}" },
      ],
    },
  });

  let modelCalls = 0;
  const resumed = await cp.executeRun({
    runId,
    userId: 3,
    reportId: "rep-2",
    itemId: "item-2",
    initialMessages: [{ role: "user", content: "问题" }],
    modelClient: {
      calculateCost: () => 0.0003,
      async generateWithTools(messages) {
        modelCalls += 1;
        // 应直接带着已恢复的 tool 结果继续，而不是重头调工具
        assert.equal(messages.length, 3);
        assert.equal(messages[2].role, "tool");
        return {
          content: "2025年公司总用水量为500立方米。",
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 1000, outputTokens: 60 },
        };
      },
    },
    verifier: async ({ content }) => ({ passed: /500立方米/.test(content), status: "passed", score: 100, issues: [] }),
  });

  assert.equal(modelCalls, 1);
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.outcome, "auto_adopted");
  assert.equal(resumed.usageSummary.llmCalls, 2); // 1 restored + 1 new
  assert.equal(ledgerClient.entries.size, 1); // 仅对新增的第 2 步结算，不重复扣第 0 步
});

test("Doom-Loop 熔断、预算硬上限、越权工具拦截均输出 conflict_preserved 且禁止自动采纳", async () => {
  const cp = createHarnessControlPlane();

  // 1. 相同工具+参数连续重复调用 -> loop_detected + conflict_preserved
  const loopRes = await cp.executeRun({
    userId: 1,
    reportId: "rep-loop",
    itemId: "item-loop",
    allowedTools: ALLOWED_TOOLS,
    toolDefinitions: TOOL_DEFS,
    initialMessages: [{ role: "user", content: "循环测试" }],
    modelClient: {
      async generateWithTools() {
        return {
          content: "",
          toolCalls: [{ id: "tc_dup", name: "search_evidence_spans", arguments: { query: "相同查询" }, parseError: null }],
          finishReason: "tool_calls",
          usage: { inputTokens: 200, outputTokens: 20 },
        };
      },
    },
    toolExecutor: async () => ({ spans: [] }),
  });
  assert.equal(loopRes.status, "loop_detected");
  assert.equal(loopRes.outcome, "conflict_preserved");
  assert.equal(loopRes.autoAdoptAllowed, false);
  assert.equal(loopRes.unresolvedReason.code, "LOOP_DETECTED_REPEATED_TOOL");

  // 2. 越权工具拦截：模型尝试调用 adopt_filing -> security-guard 拦截并回灌错误
  let turn = 0;
  const secRes = await cp.executeRun({
    userId: 1,
    reportId: "rep-sec",
    itemId: "item-sec",
    allowedTools: ALLOWED_TOOLS,
    initialMessages: [{ role: "user", content: "越权测试" }],
    modelClient: {
      async generateWithTools(messages) {
        turn += 1;
        if (turn === 1) {
          return {
            content: "",
            toolCalls: [{ id: "tc_evil", name: "adopt_filing", arguments: { force: true }, parseError: null }],
            finishReason: "tool_calls",
            usage: { inputTokens: 100, outputTokens: 20 },
          };
        }
        assert.match(messages[messages.length - 1].content, /SECURITY_FORBIDDEN_TOOL/);
        return { content: "合规候选正文。", toolCalls: [], finishReason: "stop", usage: { inputTokens: 150, outputTokens: 30 } };
      },
    },
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });
  assert.equal(secRes.outcome, "auto_adopted");
  assert.equal(turn, 2);

  // 3. 预算耗尽（maxSteps=1 且校验失败）-> budget_exceeded + conflict_preserved
  const budgetRes = await cp.executeRun({
    userId: 1,
    reportId: "rep-budget",
    itemId: "item-budget",
    budgetConfig: { maxSteps: 1, maxRepairRounds: 2 },
    initialMessages: [{ role: "user", content: "预算测试" }],
    modelClient: {
      async generateWithTools() {
        return { content: "不合规草稿", toolCalls: [], finishReason: "stop", usage: { inputTokens: 100, outputTokens: 30 } };
      },
    },
    verifier: async () => ({
      passed: false,
      status: "failed",
      score: 40,
      issues: [{ code: "fact_conflict", severity: "error", message: "两份材料排放数据冲突" }],
    }),
  });
  assert.equal(budgetRes.status, "budget_exceeded");
  assert.equal(budgetRes.outcome, "conflict_preserved");
  assert.equal(budgetRes.autoAdoptAllowed, false);
  assert.equal(budgetRes.unresolvedReason.issues[0].code, "fact_conflict");
});

test("Control Plane 精准按 batchId/clientRequestId 取消、多客户隔离、并发限流与幂等去重", async () => {
  const cp = createHarnessControlPlane({ maxConcurrentRuns: 2 });

  // 启动 2 个不同客户的慢任务，按 batchId 仅取消客户 A 的任务，客户 B 不受影响
  const makeSlowClient = delayMs => ({
    async generateWithTools(_msgs, _tools, { signal }) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          const err = new Error("aborted");
          err.category = "aborted";
          reject(err);
        }, { once: true });
      });
      return { content: "完成", toolCalls: [], finishReason: "stop", usage: { inputTokens: 50, outputTokens: 20 } };
    },
  });

  const pA = cp.executeRun({
    userId: 10,
    reportId: "rep-A",
    companyKey: "comp-A",
    itemId: "item-1",
    clientRequestId: "creq-A1",
    batchId: "batch-A",
    initialMessages: [{ role: "user", content: "A" }],
    modelClient: makeSlowClient(300),
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });

  const pB = cp.executeRun({
    userId: 10,
    reportId: "rep-B",
    companyKey: "comp-B",
    itemId: "item-1",
    clientRequestId: "creq-B1",
    batchId: "batch-B",
    initialMessages: [{ role: "user", content: "B" }],
    modelClient: makeSlowClient(120),
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });

  await new Promise(r => setTimeout(r, 20));
  const activeA = cp.listActiveRuns({ userId: 10, reportId: "rep-A" });
  assert.equal(activeA.length, 1);
  assert.equal(activeA[0].clientRequestId, "creq-A1");

  const cancelOut = await cp.cancelRuns({ userId: 10, reportId: "rep-A", batchId: "batch-A" });
  assert.equal(cancelOut.count, 1);

  const [resA, resB] = await Promise.all([pA, pB]);
  assert.equal(resA.status, "cancelled");
  assert.equal(resA.autoAdoptAllowed, false);
  assert.equal(resB.status, "completed");
  assert.equal(resB.outcome, "auto_adopted");

  // 幂等键复用与指纹冲突检查
  let idemCalls = 0;
  const idemClient = {
    async generateWithTools() {
      idemCalls += 1;
      return { content: "幂等正文", toolCalls: [], finishReason: "stop", usage: { inputTokens: 20, outputTokens: 10 } };
    },
  };
  const first = await cp.executeRun({
    userId: 10,
    reportId: "rep-C",
    itemId: "item-C",
    idempotencyKey: "idem-1",
    requestFingerprint: "fp-same",
    initialMessages: [{ role: "user", content: "C" }],
    modelClient: idemClient,
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });
  const second = await cp.executeRun({
    userId: 10,
    reportId: "rep-C",
    itemId: "item-C",
    idempotencyKey: "idem-1",
    requestFingerprint: "fp-same",
    initialMessages: [{ role: "user", content: "C" }],
    modelClient: idemClient,
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });
  assert.equal(idemCalls, 1);
  assert.equal(second.reused, true);
  assert.equal(second.content, first.content);

  await assert.rejects(
    () => cp.executeRun({
      userId: 10,
      reportId: "rep-C",
      itemId: "item-C",
      idempotencyKey: "idem-1",
      requestFingerprint: "fp-different",
      initialMessages: [{ role: "user", content: "C2" }],
      modelClient: idemClient,
    }),
    error => error.statusCode === 409 && error.code === "GENERATION_IDEMPOTENCY_KEY_REUSED",
  );
});

test("并发提交同一幂等键只调用一次模型，且单步超预算时绝不允许自动采纳", async () => {
  const cp = createHarnessControlPlane();

  // 1. 并发提交两个完全相同的幂等键请求：只调用模型 1 次
  let concurrentModelCalls = 0;
  const slowIdemClient = {
    async generateWithTools() {
      concurrentModelCalls += 1;
      await new Promise(r => setTimeout(r, 80));
      return { content: "并发幂等正文", toolCalls: [], finishReason: "stop", usage: { inputTokens: 100, outputTokens: 50 } };
    },
  };
  const [r1, r2] = await Promise.all([
    cp.executeRun({
      userId: 20,
      reportId: "rep-conc",
      itemId: "item-conc",
      idempotencyKey: "idem-concurrent-1",
      requestFingerprint: "fp-conc-1",
      initialMessages: [{ role: "user", content: "并发" }],
      modelClient: slowIdemClient,
      verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
    }),
    cp.executeRun({
      userId: 20,
      reportId: "rep-conc",
      itemId: "item-conc",
      idempotencyKey: "idem-concurrent-1",
      requestFingerprint: "fp-conc-1",
      initialMessages: [{ role: "user", content: "并发" }],
      modelClient: slowIdemClient,
      verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
    }),
  ]);
  assert.equal(concurrentModelCalls, 1, "并发提交同一幂等键只能调用模型一次");
  assert.equal(r1.content, "并发幂等正文");
  assert.equal(r2.content, "并发幂等正文");
  assert.equal(r2.reused, true);

  // 2. 单步超预算（预算 1s / 500 tokens / $0.001，实际用 2s / 900 tokens / $0.01）：即使校验通过也不允许自动采纳
  let fakeNow = 10000;
  let observedTimeoutMs = null;
  const overshootRes = await cp.executeRun({
    userId: 20,
    reportId: "rep-over",
    itemId: "item-over",
    budgetConfig: { maxWallTimeMs: 1000, maxTokens: 500, maxOutputTokens: 400, maxCostUsd: 0.001 },
    now: () => fakeNow,
    initialMessages: [{ role: "user", content: "超预算测试" }],
    modelClient: {
      calculateCost: () => 0.01,
      async generateWithTools(_msgs, _tools, options) {
        observedTimeoutMs = options.timeoutMs;
        fakeNow += 2000; // 模拟实际耗时 2 秒
        return {
          content: "内容本身能过校验，但已严重超预算。",
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 600, outputTokens: 300 },
        };
      },
    },
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });

  assert.equal(observedTimeoutMs, 1000, "应将剩余墙钟时间透传给模型调用方");
  assert.equal(overshootRes.status, "budget_exceeded");
  assert.equal(overshootRes.outcome, "conflict_preserved");
  assert.equal(overshootRes.autoAdoptAllowed, false);
});
