import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ensureHarnessSchema, readHarnessSchemaSql } from "../src/db/harness-schema.mjs";
import {
  BASELINE_SCHEMA_VERSION,
  buildBaselineItemRecord,
  buildLegacyGeneratePayload,
  buildOfflineFixtureBaseline,
  computeLedgerCostDelta,
  resolveItemCostUsd,
  summarizeBaseline,
  validateBaselineSnapshot,
} from "./capture-legacy-baseline.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

test("harness-schema.sql 仅包含幂等增量 DDL，覆盖三态结果、前端请求绑定与双平面防重扣费字段", async () => {
  const sql = await readHarnessSchemaSql();

  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i);

  assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_runs\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_steps\b/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS agent_eval_runs\b/i);

  for (const token of [
    "client_request_id",
    "batch_id",
    "company_key",
    "'auto_adopted'",
    "'skipped'",
    "'conflict_preserved'",
    "unresolved_reason",
    "'reconciliation_required'",
    "idx_agent_runs_active",
    "idx_agent_runs_client_req",
    "idx_agent_runs_batch",
  ]) {
    assert.ok(sql.includes(token), `agent_runs 缺少必要定义: ${token}`);
  }

  for (const token of [
    "'dispatched'",
    "'reconciliation_required'",
    "provider_request_id UUID",
    "ledger_tx_id UUID",
    "prefix_hash CHAR(64)",
    "cached_tokens INT",
    "cost NUMERIC(24,12)",
    "UNIQUE (run_id, step_index)",
    "uq_agent_steps_provider_request_id",
    "uq_agent_steps_ledger_tx_id",
  ]) {
    assert.ok(sql.includes(token), `agent_steps 缺少必要定义: ${token}`);
  }

  assert.match(sql, /ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS ledger_tx_id UUID/i);
  assert.match(sql, /ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS agent_run_id UUID/i);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_usage_logs_ledger_tx_id/i);
});

test("ensureHarnessSchema 与 migrate.mjs / runtime-schema.mjs 正确接入", async () => {
  const executed = [];
  await ensureHarnessSchema({
    async query(sql) {
      executed.push(sql);
      return { rows: [] };
    },
  });
  assert.equal(executed.length, 1);
  assert.match(executed[0], /CREATE TABLE IF NOT EXISTS agent_runs/i);

  const [migrateSrc, runtimeSrc] = await Promise.all([
    readFile(path.join(ROOT, "src/db/migrate.mjs"), "utf8"),
    readFile(path.join(ROOT, "src/db/runtime-schema.mjs"), "utf8"),
  ]);
  assert.match(migrateSrc, /ensureHarnessSchema/);
  assert.match(runtimeSrc, /ensureHarnessSchema/);
});

test("capture-legacy-baseline 请求体严格携带 batchMode: true，不直接覆盖报告正文和表格", () => {
  const payload = buildLegacyGeneratePayload("report-eval-001", {
    itemId: "item-1",
    pageIndex: 2,
    l1: "治理",
    l2: "ESG治理",
    itemTitle: "公司ESG治理架构",
    guidance: "披露治理架构与职责分工",
  });
  assert.equal(payload.batchMode, true);
  assert.equal(payload.mode, "quick");
  assert.equal(payload.generationProfile, "formal_quick_fill");
  assert.equal(payload.applyMode, "overwrite");
  assert.equal(payload.referenceMode, "reference");
});

test("capture-legacy-baseline 费用优先取账本精确增量，账本不可读时按统一费率表兜底，且拦截 live 零费用脏数据", () => {
  const delta = computeLedgerCostDelta(
    { account: { total_requests: 10, total_cost: 0.01 }, recentUsage: [] },
    {
      account: { total_requests: 12, total_cost: 0.0108 },
      recentUsage: [
        { cost: "0.000234500000" },
        { cost: "0.000512300000" },
        { cost: "0.005000000000" },
      ],
    },
  );
  assert.equal(delta.matchedRows, 2);
  assert.equal(delta.costUsd, 0.0007468);

  const fromLedger = resolveItemCostUsd({
    response: { usage: { inputTokens: 1200, outputTokens: 400 } },
    ledgerDelta: delta,
  });
  assert.equal(fromLedger.costSource, "account_ledger_delta");
  assert.equal(fromLedger.costUsd, 0.0007468);

  const fromTariff = resolveItemCostUsd({
    response: {
      draft: { model: "deepseek-v4-flash" },
      usage: {
        inputTokens: 2000,
        outputTokens: 500,
        cachedInputTokens: 1000,
        uncachedInputTokens: 1000,
        requestStartedAt: "2026-10-19T12:00:00.000Z",
      },
    },
    ledgerDelta: null,
  });
  assert.equal(fromTariff.costSource, "usage_pricing_tariff");
  assert.ok(fromTariff.costUsd > 0);

  // live 模式下若有 token 消耗但费用为 0，必须被 validateBaselineSnapshot 拒绝
  const badRecord = buildBaselineItemRecord({
    item: { itemId: "item-1", itemTitle: "治理架构", category: "factual", pageIndex: 1 },
    response: { ok: true, content: "有效正文", usage: { inputTokens: 1000, outputTokens: 300 } },
    durationMs: 1200,
    estimatedCostUsd: 0,
    costSource: "missing_unbilled",
  });
  const badSnapshot = {
    schemaVersion: BASELINE_SCHEMA_VERSION,
    captureMode: "live",
    items: [badRecord],
    summary: summarizeBaseline([badRecord]),
  };
  const badCheck = validateBaselineSnapshot(badSnapshot);
  assert.equal(badCheck.ok, false);
  assert.match(badCheck.errors.join("\n"), /费用为 0|missing_unbilled/);
});

test("capture-legacy-baseline 离线基线生成器覆盖三类披露项并通过契约校验", async () => {
  const snapshot = await buildOfflineFixtureBaseline({ perCategory: 7 });
  const check = validateBaselineSnapshot(snapshot);
  assert.equal(check.ok, true, `基线校验失败: ${check.errors.join("; ")}`);
  assert.equal(snapshot.schemaVersion, BASELINE_SCHEMA_VERSION);
  assert.equal(snapshot.summary.totalItems, 21);
  assert.equal(snapshot.summary.byCategory.factual, 7);
  assert.equal(snapshot.summary.byCategory.table, 7);
  assert.equal(snapshot.summary.byCategory.complex, 7);
  assert.equal(snapshot.summary.skippedCount, 7);
  assert.equal(snapshot.summary.generatedCount, 14);
});
