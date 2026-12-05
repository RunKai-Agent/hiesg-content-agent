#!/usr/bin/env node
/**
 * 冻结旧版 /api/filing/generate 正文基线快照。
 *
 * 用途：
 * 在替换旧生成内核前，用专用评测报告、同一批企业资料与代表性披露项保存旧版输出、
 * 跳过结果、实际总费用与实际总耗时至 tools/eval-baselines/legacy-baseline.json，
 * 供 Unit 5 的 eval:live 做新旧正文 4 维质量与每份报告总成本/总耗时对比。
 *
 * 安全与计费口径：
 * - 请求体严格还原现有批量快填参数（含 batchMode: true），只生成候选稿，不直接覆盖报告正文和表格；
 * - 费用优先从 /api/account/overview 的 usage_logs 新增流水精确累加（保留 NUMERIC(24,12) 精度），
 *   账本接口不可访问时按 usage-pricing.mjs 同一费率表兜底计算；
 * - live 基线严禁出现“有 Token 消耗但费用为 0”的脏记录，否则校验直接失败。
 *
 * 支持模式：
 * - --mode live --base-url http://127.0.0.1:3000 --token <JWT> --report-id <EVAL_REPORT_UUID>
 * - --mode offline-fixture [--output <path>]（仅校验基线结构与代表项目录，不调用收费模型）
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyDisclosureItem } from "../src/service/fast-generation-policy.mjs";
import { BILLING_PROFILE, calculateUsageCharge, profilePricing } from "../src/service/usage-pricing.mjs";
import { getTemplateItems } from "../src/templates/chengjian-template.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BASELINE_OUTPUT = path.join(HERE, "eval-baselines", "legacy-baseline.json");
export const BASELINE_SCHEMA_VERSION = "esg-legacy-baseline-v1";

/**
 * 从 192 项模板目录中确定性地抽取覆盖 factual / table / complex 三类的代表性披露项。
 */
export function selectRepresentativeItems(templateItems = [], { perCategory = 7 } = {}) {
  const buckets = { factual: [], table: [], complex: [] };
  for (const item of templateItems) {
    const category = classifyDisclosureItem({
      itemTitle: item.item,
      guidance: item.guidance,
      tableRows: item.tableTemplate || [],
    });
    if (buckets[category].length < perCategory) {
      buckets[category].push({
        itemId: item.id,
        pageIndex: item.pageIndex,
        l1: item.l1 || "",
        l2: item.l2 || "",
        itemTitle: item.item,
        guidance: item.guidance || "",
        category,
      });
    }
  }
  return [...buckets.factual, ...buckets.table, ...buckets.complex];
}

/**
 * 严格还原云端快速填报（ux-v5.js）的 /api/filing/generate 请求体：
 * 必须携带 batchMode: true，确保仅生成候选稿而不直接改写报告正文和表格。
 */
export function buildLegacyGeneratePayload(reportId, item, { instruction = "" } = {}) {
  return {
    reportId,
    itemId: item.itemId,
    pageIndex: item.pageIndex,
    l1: item.l1,
    l2: item.l2,
    itemTitle: item.itemTitle,
    guidance: item.guidance,
    instruction: instruction || "请根据当前企业资料与披露要求生成候选正文。",
    mode: "quick",
    generationProfile: "formal_quick_fill",
    applyMode: "overwrite",
    referenceMode: "reference",
    batchMode: true,
  };
}

/**
 * 从账本快照增量计算单次生成（可能含主生成 + 自动修订两笔 usage_logs）的实际入账费用。
 */
export function computeLedgerCostDelta(beforeOverview, afterOverview) {
  if (!beforeOverview || !afterOverview) return null;
  const beforeRequests = Number(beforeOverview?.account?.total_requests ?? NaN);
  const afterRequests = Number(afterOverview?.account?.total_requests ?? NaN);
  if (!Number.isFinite(beforeRequests) || !Number.isFinite(afterRequests)) return null;
  const newCount = afterRequests - beforeRequests;
  if (newCount <= 0) return { costUsd: 0, matchedRows: 0 };

  const recentAfter = Array.isArray(afterOverview.recentUsage) ? afterOverview.recentUsage : [];
  if (newCount <= recentAfter.length) {
    const deltaRows = recentAfter.slice(0, newCount);
    const exactSum = deltaRows.reduce((acc, row) => acc + (Number(row?.cost) || 0), 0);
    return { costUsd: Number(exactSum.toFixed(12)), matchedRows: deltaRows.length };
  }

  const beforeTotal = Number(beforeOverview?.account?.total_cost ?? 0);
  const afterTotal = Number(afterOverview?.account?.total_cost ?? 0);
  return { costUsd: Number(Math.max(0, afterTotal - beforeTotal).toFixed(12)), matchedRows: newCount };
}

/**
 * 按优先级确定单条基线记录的费用与来源：
 * 1. account_ledger_delta（优先，直接取 usage_logs 实际入账费用）
 * 2. response_usage（若响应体显式携带非零 cost/costUsd）
 * 3. usage_pricing_tariff（账本不可读时，用同一费率表按 usage 计算）
 */
export function resolveItemCostUsd({
  response = {},
  ledgerDelta = null,
  billingProfile = BILLING_PROFILE,
  draftModel = "deepseek-v4-flash",
  draftApiUrl = "https://api.deepseek.com/chat/completions",
  now = new Date(),
} = {}) {
  const usage = response?.usage || {};
  const inputTokens = Number(usage.inputTokens ?? usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.outputTokens ?? usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const totalTokens = inputTokens + outputTokens;

  if (ledgerDelta && ledgerDelta.matchedRows > 0 && ledgerDelta.costUsd > 0) {
    return { costUsd: Number(ledgerDelta.costUsd.toFixed(12)), costSource: "account_ledger_delta" };
  }

  const explicitCost = Number(usage.costUsd ?? usage.cost ?? 0);
  if (Number.isFinite(explicitCost) && explicitCost > 0) {
    return { costUsd: Number(explicitCost.toFixed(12)), costSource: "response_usage" };
  }

  if (totalTokens === 0) {
    return { costUsd: 0, costSource: "zero_no_tokens" };
  }

  try {
    const pricing = profilePricing(
      { ESG_BILLING_PROFILE: billingProfile, ESG_BILLING_CURRENCY: "USD" },
      "draft",
      { model: response?.draft?.model || draftModel, apiUrl: draftApiUrl },
    );
    if (pricing) {
      const charge = calculateUsageCharge(pricing, usage, now);
      if (charge.cost > 0) {
        return { costUsd: charge.cost, costSource: "usage_pricing_tariff" };
      }
    }
  } catch {
    // 费率路由不匹配时保留 missing_unbilled 以便基线校验拦截
  }

  return { costUsd: 0, costSource: "missing_unbilled" };
}

export function buildBaselineItemRecord({
  item,
  response = {},
  durationMs = 0,
  estimatedCostUsd = 0,
  costSource = "zero_no_tokens",
  httpStatus = 200,
  error = "",
}) {
  const skipped = Boolean(response?.skipped);
  const content = String(response?.content ?? response?.draft?.content ?? "").trim();
  const usage = response?.usage || {};
  const inputTokens = Number(usage.inputTokens ?? usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.outputTokens ?? usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const cachedTokens = Number(usage.cachedInputTokens ?? usage.cachedTokens ?? usage.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0) || 0;
  const contentHash = content ? crypto.createHash("sha256").update(content).digest("hex") : "";
  return {
    itemId: item.itemId,
    itemTitle: item.itemTitle,
    category: item.category,
    pageIndex: item.pageIndex,
    httpStatus,
    skipped,
    skipCode: skipped ? String(response?.skip?.code || "skipped") : "",
    skipMessage: skipped ? String(response?.skip?.message || "") : "",
    content,
    contentLength: content.length,
    contentHash,
    draftId: response?.draft?.id || "",
    draftStatus: response?.draft?.status || "",
    validationStatus: response?.draft?.validationStatus || (skipped ? "skipped" : ""),
    usage: {
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens: inputTokens + outputTokens,
    },
    costUsd: Number(estimatedCostUsd) || 0,
    costSource: String(costSource || "zero_no_tokens"),
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    error: String(error || ""),
  };
}

export function summarizeBaseline(records = []) {
  const summary = {
    totalItems: records.length,
    generatedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCachedTokens: 0,
    totalCostUsd: 0,
    totalDurationMs: 0,
    byCategory: { factual: 0, table: 0, complex: 0 },
  };
  for (const row of records) {
    if (row.category && summary.byCategory[row.category] !== undefined) summary.byCategory[row.category] += 1;
    if (row.error) summary.failedCount += 1;
    else if (row.skipped) summary.skippedCount += 1;
    else summary.generatedCount += 1;
    summary.totalInputTokens += Number(row.usage?.inputTokens || 0);
    summary.totalOutputTokens += Number(row.usage?.outputTokens || 0);
    summary.totalCachedTokens += Number(row.usage?.cachedTokens || 0);
    summary.totalCostUsd += Number(row.costUsd || 0);
    summary.totalDurationMs += Number(row.durationMs || 0);
  }
  summary.totalCostUsd = Number(summary.totalCostUsd.toFixed(12));
  return summary;
}

export function validateBaselineSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== "object") return { ok: false, errors: ["snapshot 必须为对象"] };
  if (snapshot.schemaVersion !== BASELINE_SCHEMA_VERSION) errors.push(`schemaVersion 不匹配: ${snapshot.schemaVersion}`);
  if (!["live", "offline-fixture"].includes(snapshot.captureMode)) errors.push(`captureMode 无效: ${snapshot.captureMode}`);
  if (!Array.isArray(snapshot.items) || !snapshot.items.length) errors.push("items 不能为空");
  if (!snapshot.summary || typeof snapshot.summary.totalItems !== "number") errors.push("缺少有效 summary");
  if (Array.isArray(snapshot.items) && snapshot.summary && snapshot.summary.totalItems !== snapshot.items.length) {
    errors.push("summary.totalItems 与 items.length 不一致");
  }
  for (const item of snapshot.items || []) {
    if (!item.itemId || !item.itemTitle) errors.push("存在缺少 itemId/itemTitle 的基线记录");
    if (!["factual", "table", "complex"].includes(item.category)) errors.push(`无效分类: ${item.category}`);
    if (typeof item.durationMs !== "number" || item.durationMs < 0) errors.push(`无效耗时: ${item.itemId}`);
    if (typeof item.costUsd !== "number" || item.costUsd < 0) errors.push(`无效费用: ${item.itemId}`);
    if (snapshot.captureMode === "live" && !item.skipped && !item.error) {
      const tokens = Number(item.usage?.totalTokens || 0);
      if (tokens > 0 && item.costUsd <= 0) {
        errors.push(`live 基线项 ${item.itemId} 存在 Token 消耗(${tokens})但费用为 0，请核查账本/费率配置`);
      }
      if (item.costSource === "missing_unbilled") {
        errors.push(`live 基线项 ${item.itemId} 未能获取计费金额(costSource=missing_unbilled)`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const args = { mode: "offline-fixture", perCategory: 7, output: DEFAULT_BASELINE_OUTPUT };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

async function fetchAccountOverview(baseUrl, token) {
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/account/overview`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    return payload?.ok ? payload.data : null;
  } catch {
    return null;
  }
}

async function captureLive({ baseUrl, token, reportId, items, billingProfile = BILLING_PROFILE }) {
  if (!baseUrl || !token || !reportId) {
    throw new Error("live 模式必须提供 --base-url、--token 与 --report-id（请使用专用评测报告 ID）");
  }
  const records = [];
  for (const item of items) {
    const beforeOverview = await fetchAccountOverview(baseUrl, token);
    const startedAt = Date.now();
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/filing/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(buildLegacyGeneratePayload(reportId, item)),
      });
      const durationMs = Date.now() - startedAt;
      const payload = await response.json().catch(() => ({}));
      const afterOverview = await fetchAccountOverview(baseUrl, token);
      const ledgerDelta = computeLedgerCostDelta(beforeOverview, afterOverview);
      const resolvedCost = resolveItemCostUsd({ response: payload, ledgerDelta, billingProfile });
      records.push(buildBaselineItemRecord({
        item,
        response: payload,
        durationMs,
        estimatedCostUsd: resolvedCost.costUsd,
        costSource: resolvedCost.costSource,
        httpStatus: response.status,
        error: response.ok ? "" : String(payload?.error || `HTTP ${response.status}`),
      }));
    } catch (error) {
      records.push(buildBaselineItemRecord({
        item,
        durationMs: Date.now() - startedAt,
        estimatedCostUsd: 0,
        costSource: "zero_no_tokens",
        httpStatus: 0,
        error: error.message,
      }));
    }
  }
  return {
    schemaVersion: BASELINE_SCHEMA_VERSION,
    captureMode: "live",
    capturedAt: new Date().toISOString(),
    billingProfile,
    reportId,
    items: records,
    summary: summarizeBaseline(records),
  };
}

export async function buildOfflineFixtureBaseline({ perCategory = 7 } = {}) {
  const templateItems = await getTemplateItems();
  const items = selectRepresentativeItems(templateItems, { perCategory });
  const records = items.map(item => buildBaselineItemRecord({
    item,
    response: item.category === "table"
      ? { ok: true, skipped: true, skip: { code: "enterprise_data_required", message: "离线基线样例：定量项缺数据时跳过" }, usage: { inputTokens: 0, outputTokens: 0 } }
      : { ok: true, content: `（离线基线占位模板）${item.itemTitle}`, draft: { id: `fixture-${item.itemId}`, status: "ready", validationStatus: "pending" }, usage: { inputTokens: 0, outputTokens: 0 } },
    durationMs: 0,
    estimatedCostUsd: 0,
    costSource: "zero_no_tokens",
    httpStatus: 200,
  }));
  return {
    schemaVersion: BASELINE_SCHEMA_VERSION,
    captureMode: "offline-fixture",
    capturedAt: new Date().toISOString(),
    billingProfile: BILLING_PROFILE,
    reportId: "offline-fixture-report",
    items: records,
    summary: summarizeBaseline(records),
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const perCategory = Math.max(1, Number(args.perCategory) || 7);
  const templateItems = await getTemplateItems();
  const items = selectRepresentativeItems(templateItems, { perCategory });
  const snapshot = args.mode === "live"
    ? await captureLive({ baseUrl: args.baseUrl, token: args.token, reportId: args.reportId, items })
    : await buildOfflineFixtureBaseline({ perCategory });
  const validation = validateBaselineSnapshot(snapshot);
  if (!validation.ok) throw new Error(`基线快照校验失败：${validation.errors.join("；")}`);
  await fs.mkdir(path.dirname(args.output), { recursive: true });
  await fs.writeFile(args.output, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  console.log(`[BASELINE] 已写入 ${args.output}（mode=${snapshot.captureMode}, items=${snapshot.summary.totalItems}, generated=${snapshot.summary.generatedCount}, skipped=${snapshot.summary.skippedCount}, costUsd=${snapshot.summary.totalCostUsd}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`[BASELINE] 失败: ${error.message}`);
    process.exit(1);
  });
}
