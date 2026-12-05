import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createHarnessControlPlane, createMemoryLedgerClient } from "../src/harness/control-plane.mjs";
import { createMemoryStepStore } from "../src/harness/middleware/trajectory-logger.mjs";
import { executeFilingGeneration } from "../src/harness/filing-harness-service.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function createFakeTransactionPool() {
  const queries = [];
  const filingWrites = [];
  const tableWrites = [];
  const draftWrites = [];
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/UPDATE filing_data SET content = \$1/i.test(sql)) {
        filingWrites.push({ content: params[0], reportId: params[1], itemId: params[2] });
        return { rows: [{ item_id: params[2] }] };
      }
      if (/INSERT INTO report_tables/i.test(sql)) {
        tableWrites.push({ reportId: params[0], itemId: params[1], tableData: params[3] });
        return { rows: [] };
      }
      if (/INSERT INTO draft_versions/i.test(sql)) {
        draftWrites.push({ id: params[0], status: params[11], content: params[4] });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return {
    queries,
    filingWrites,
    tableWrites,
    draftWrites,
    async connect() { return client; },
    async query(sql, params) { return client.query(sql, params); },
  };
}

const SAMPLE_REPORT = {
  id: "11111111-1111-4111-8111-111111111111",
  company_name: "示例管理咨询有限公司",
  company_key: "demo-consulting",
  company_id: "comp-demo-1",
  industry_name: "管理咨询",
  business_activities: ["管理咨询", "ESG 顾问服务"],
  organizational_boundary: "公司总部及下属咨询团队",
  report_year: "2026",
  report_period: "2025年度",
};

const VALID_PROSE = "2025年度，示例管理咨询有限公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部办公场所与客户项目团队的用电台账、月度核对机制与经营管理负责人复核流程。依据公司2025年度能源消费统计记录，报告期内公司办公用电量为12000千瓦时，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗目标落实、绿色办公设备更新及员工低碳差旅倡议。同时，公司将用电效率与低碳运营纳入日常办公巡检和采购供应商评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、减少非必要商务差旅等具体措施持续降低单位办公面积能耗，并定期向经营管理层汇报执行成效与改进计划，确保气候相关管理措施落到实处。";

test("filing.mjs /generate 路由已瘦身至 < 120 行并暴露 /runs/active、/runs/:runId、/runs/cancel", async () => {
  const src = await readFile(path.join(ROOT, "src/routes/filing.mjs"), "utf8");
  const start = src.indexOf('router.post("/generate", async (req, res) => {');
  const end = src.indexOf('router.post("/:itemId/drafts/:draftId/adopt", async (req, res) => {');
  assert.ok(start > 0 && end > start, "应存在 /generate 与 /adopt 路由");
  const generateRouteLines = src.slice(start, end).trim().split("\n").length;
  assert.ok(generateRouteLines < 120, `/generate 路由应 < 120 行，实际为 ${generateRouteLines} 行`);

  assert.match(src, /router\.get\("\/runs\/active"/);
  assert.match(src, /router\.get\("\/runs\/:runId"/);
  assert.match(src, /router\.post\("\/runs\/cancel"/);
  assert.match(src, /DRAFT_CONFLICT_PRESERVED_BLOCKED/);

  const accountingSrc = await readFile(path.join(ROOT, "src/service/accounting-service.mjs"), "utf8");
  assert.match(accountingSrc, /ON CONFLICT \(ledger_tx_id\) WHERE ledger_tx_id IS NOT NULL DO NOTHING/);
});

test("回归：per-run 注入的生产账本 ledgerClient 不被 Control Plane 默认内存账本覆盖", async () => {
  const cp = createHarnessControlPlane(); // 默认带内存 ledger
  const settledTxs = [];
  const customPgLedger = {
    async settleUsage(entry) {
      settledTxs.push(entry);
      return { duplicate: false };
    },
  };
  await cp.executeRun({
    userId: 1,
    reportId: "rep-ledger",
    itemId: "item-ledger",
    initialMessages: [{ role: "user", content: "账本测试" }],
    ledgerClient: customPgLedger,
    modelClient: {
      calculateCost: () => 0.0005,
      async generateWithTools() {
        return { content: "正文", toolCalls: [], finishReason: "stop", usage: { inputTokens: 100, outputTokens: 50 } };
      },
    },
    verifier: async () => ({ passed: true, status: "passed", score: 100, issues: [] }),
  });
  assert.equal(settledTxs.length, 1, "必须写入调用方传入的生产账本，而非默认内存账本");
  assert.equal(cp.ledger.entries.size, 0, "默认内存账本不应截留生产账本调用");
});

test("Unit 4 三态契约：auto_adopted 正常落库、skipped 零写入不占位、conflict_preserved 绝不覆盖原正文", async () => {
  const stepStore = createMemoryStepStore();
  const cp = createHarnessControlPlane({ stepStore });
  const wsEvents = [];

  // 1. skipped：无任何企业资料 -> 零模型调用、零 DB 写入
  const poolSkip = createFakeTransactionPool();
  const skipRes = await executeFilingGeneration({
    pool: poolSkip,
    controlPlane: cp,
    stepStore,
    userId: 1,
    report: SAMPLE_REPORT,
    item: { itemId: "gov-empty", itemTitle: "公司ESG治理架构", guidance: "披露治理架构" },
    body: { clientRequestId: "creq-skip", batchId: "batch-u4", batchMode: true },
    storedInputs: [],
    tableRows: [],
    reportSources: [],
    knowledge: { facts: [], evidence: [], clauses: [], patterns: [] },
    emitEventFn: (_u, ev) => wsEvents.push(ev),
  });
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.outcome, "skipped");
  assert.equal(skipRes.autoAdoptAllowed, false);
  assert.equal(poolSkip.filingWrites.length, 0);
  assert.equal(poolSkip.draftWrites.length, 0);

  // 2. auto_adopted（batchMode: true）-> 写入 status="ready" 候选稿供前端 /adopt，返回兼容字段与 harness 摘要
  const poolOk = createFakeTransactionPool();
  const okRes = await executeFilingGeneration({
    pool: poolOk,
    controlPlane: cp,
    stepStore,
    userId: 1,
    report: SAMPLE_REPORT,
    item: { itemId: "elec-1", itemTitle: "办公能源消耗统计表", guidance: "披露办公用电量" },
    body: { clientRequestId: "creq-ok", batchId: "batch-u4", batchMode: true, mode: "quick" },
    tableRows: [{ item_id: "elec-1", metric_code: "elec", metric: "办公用电量", value: "12000", unit: "千瓦时", period_start: "2025", boundary: "总部" }],
    knowledge: { facts: [], evidence: [], clauses: [], patterns: [] },
    modelClientOverride: {
      calculateCost: () => 0.0005,
      async generateWithTools() {
        return { content: VALID_PROSE, toolCalls: [], finishReason: "stop", usage: { inputTokens: 500, outputTokens: 200, cachedInputTokens: 300 } };
      },
    },
    ledgerClientOverride: createMemoryLedgerClient(),
    providerCapabilitiesOverride: { supportsIdempotencyLookup: false },
    emitEventFn: (_u, ev) => wsEvents.push(ev),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.outcome, "auto_adopted");
  assert.equal(okRes.autoAdoptAllowed, true);
  assert.equal(okRes.draft.status, "ready");
  assert.ok(okRes.runId);
  assert.equal(poolOk.filingWrites.length, 0); // batchMode: true 交由前端 /adopt 写入
  assert.equal(poolOk.draftWrites.length, 1);
  assert.ok(wsEvents.some(ev => ev.reportId === SAMPLE_REPORT.id && ev.clientRequestId === "creq-ok" && ev.batchId === "batch-u4"));

  // 3. conflict_preserved（存在多源数值冲突，即使 batchMode=false 也绝不覆盖原 filing_data！）
  const poolConf = createFakeTransactionPool();
  const confRes = await executeFilingGeneration({
    pool: poolConf,
    controlPlane: cp,
    stepStore,
    userId: 1,
    report: SAMPLE_REPORT,
    item: { itemId: "elec-conflict", itemTitle: "办公能源消耗统计表", guidance: "披露办公用电量" },
    body: { clientRequestId: "creq-conf", batchId: "batch-u4", batchMode: false, mode: "quick" },
    tableRows: [{ item_id: "elec-conflict", metric_code: "elec", metric: "办公用电量", value: "15000", unit: "千瓦时", period_start: "2025", boundary: "总部" }],
    knowledge: {
      facts: [{ id: 1, item_id: "elec-conflict", metric_code: "elec", metric_name: "办公用电量", value_numeric: 12000, unit: "千瓦时", period_start: "2025", boundary: "总部" }],
      evidence: [],
      clauses: [],
      patterns: [],
    },
    modelClientOverride: {
      calculateCost: () => 0.0005,
      async generateWithTools() {
        return { content: VALID_PROSE, toolCalls: [], finishReason: "stop", usage: { inputTokens: 500, outputTokens: 200 } };
      },
    },
    ledgerClientOverride: createMemoryLedgerClient(),
    providerCapabilitiesOverride: { supportsIdempotencyLookup: false },
    emitEventFn: () => {},
  });
  assert.equal(confRes.ok, true);
  assert.equal(confRes.outcome, "conflict_preserved");
  assert.equal(confRes.autoAdoptAllowed, false);
  assert.equal(confRes.content, "");
  assert.equal(confRes.draft.status, "pending_review");
  assert.ok(confRes.unresolvedReason?.summary);
  assert.equal(poolConf.filingWrites.length, 0, "conflict_preserved 绝不能覆盖原 filing_data");
});

test("Unit 2 + Unit 4 联合故障注入验收：模型已返回但写步骤前崩溃 -> 重启恢复绝不静默重发、保留原正文、账本零重复扣费", async () => {
  const stepStore = createMemoryStepStore();
  const ledger = createMemoryLedgerClient();
  const cp = createHarnessControlPlane({ stepStore, ledgerClient: ledger });
  const runId = "22222222-2222-4222-8222-222222222222";
  let modelCalls = 0;

  const modelClient = {
    calculateCost: () => 0.0015,
    async generateWithTools() {
      modelCalls += 1;
      return {
        content: VALID_PROSE,
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 1000, outputTokens: 250 },
      };
    },
  };

  const commonParams = {
    controlPlane: cp,
    stepStore,
    userId: 5,
    report: SAMPLE_REPORT,
    item: { itemId: "elec-crash", itemTitle: "办公能源消耗统计表", guidance: "披露办公用电量" },
    body: { runId, clientRequestId: "creq-crash-1", batchId: "batch-crash", batchMode: false },
    tableRows: [{ item_id: "elec-crash", metric_code: "elec", metric: "办公用电量", value: "12000", unit: "千瓦时", period_start: "2025", boundary: "总部" }],
    knowledge: { facts: [], evidence: [], clauses: [], patterns: [] },
    modelClientOverride: modelClient,
    ledgerClientOverride: ledger,
    providerCapabilitiesOverride: { supportsIdempotencyLookup: false },
    emitEventFn: () => {},
  };

  // 第一次执行：模型已返回并按 ledger_tx_id 完成客户账本结算，写步骤前模拟进程崩溃
  await assert.rejects(
    () => executeFilingGeneration({
      ...commonParams,
      pool: createFakeTransactionPool(),
      onAfterModelBeforePersist: async () => { throw new Error("CRASH_BEFORE_STEP_COMPLETE"); },
    }),
    /CRASH_BEFORE_STEP_COMPLETE/,
  );
  assert.equal(modelCalls, 1);
  assert.equal(ledger.entries.size, 1);

  // 重启恢复（同一 runId）：绝不静默重发、绝不覆盖原 filing_data、账本零重复扣费
  const resumePool = createFakeTransactionPool();
  const resumed = await executeFilingGeneration({
    ...commonParams,
    pool: resumePool,
  });
  assert.equal(modelCalls, 1, "重启恢复绝不能静默重发模型请求");
  assert.equal(resumed.harness.status, "reconciliation_required");
  assert.equal(resumed.outcome, "conflict_preserved");
  assert.equal(resumed.autoAdoptAllowed, false);
  assert.equal(resumed.unresolvedReason.code, "PROVIDER_RECONCILIATION_REQUIRED");
  assert.equal(resumePool.filingWrites.length, 0, "待核对状态绝不能覆盖原 filing_data");
  assert.equal(ledger.entries.size, 1, "客户账本绝不能重复扣费");
});
