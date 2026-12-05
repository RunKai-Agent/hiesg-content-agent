import crypto from "node:crypto";
import { createMemoryStepStore } from "./middleware/trajectory-logger.mjs";
import { runAgentLoop } from "./runtime-loop.mjs";

export function createMemoryLedgerClient() {
  const entries = new Map();
  return {
    entries,
    async settleUsage({ ledgerTxId, runId, stepIndex, usage = {}, costUsd = 0, modelId = "" }) {
      if (!ledgerTxId) throw new Error("ledgerTxId 不能为空");
      if (entries.has(ledgerTxId)) {
        return { duplicate: true, entry: entries.get(ledgerTxId) };
      }
      const entry = {
        ledgerTxId,
        runId,
        stepIndex,
        inputTokens: Number(usage.inputTokens || 0),
        outputTokens: Number(usage.outputTokens || 0),
        cachedTokens: Number(usage.cachedInputTokens || usage.cachedTokens || 0),
        costUsd: Number(costUsd || 0),
        modelId,
        settledAt: new Date().toISOString(),
      };
      entries.set(ledgerTxId, entry);
      return { duplicate: false, entry };
    },
    totalCostUsd() {
      let total = 0;
      for (const entry of entries.values()) total += Number(entry.costUsd || 0);
      return Number(total.toFixed(12));
    },
  };
}

export function createHarnessControlPlane({
  maxConcurrentRuns = 6,
  stepStore = null,
  ledgerClient = null,
  eventSink = null,
} = {}) {
  const store = stepStore || createMemoryStepStore();
  const ledger = ledgerClient || createMemoryLedgerClient();
  const activeRuns = new Map(); // runId -> { meta, controller, status, startedAt }
  const idempotencyCache = new Map(); // scopeKey -> { requestFingerprint, result }
  const inFlightIdempotency = new Map(); // scopeKey -> { requestFingerprint, promise }
  const waitQueue = [];
  let runningCount = 0;

  function acquireSlot(signal) {
    if (runningCount < maxConcurrentRuns) {
      runningCount += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error("等待并发槽位时运行已被取消");
        err.code = "RUN_CANCELLED";
        return reject(err);
      }
      const waiter = { resolve, reject, signal, abortHandler: null };
      if (signal) {
        waiter.abortHandler = () => {
          const idx = waitQueue.indexOf(waiter);
          if (idx >= 0) waitQueue.splice(idx, 1);
          const err = new Error("等待并发槽位时运行已被取消");
          err.code = "RUN_CANCELLED";
          reject(err);
        };
        signal.addEventListener("abort", waiter.abortHandler, { once: true });
      }
      waitQueue.push(waiter);
    });
  }

  function releaseSlot() {
    runningCount = Math.max(0, runningCount - 1);
    while (waitQueue.length > 0 && runningCount < maxConcurrentRuns) {
      const next = waitQueue.shift();
      if (next.abortHandler && next.signal) {
        next.signal.removeEventListener("abort", next.abortHandler);
      }
      if (next.signal?.aborted) continue;
      runningCount += 1;
      next.resolve();
    }
  }

  function idempotencyScopeKey({ userId, reportId, itemId, idempotencyKey }) {
    return `${userId ?? ""}::${reportId || ""}::${itemId || ""}::${idempotencyKey}`;
  }

  async function executeRun(params = {}) {
    const runMeta = {
      runId: params.runId || params.runMeta?.runId || crypto.randomUUID(),
      traceId: params.traceId || params.runMeta?.traceId || crypto.randomUUID(),
      userId: params.userId ?? params.runMeta?.userId ?? null,
      actorUserId: params.actorUserId ?? params.runMeta?.actorUserId ?? null,
      reportId: params.reportId || params.runMeta?.reportId || "",
      companyKey: params.companyKey || params.runMeta?.companyKey || "",
      itemId: params.itemId || params.runMeta?.itemId || "",
      clientRequestId: params.clientRequestId || params.runMeta?.clientRequestId || "",
      batchId: params.batchId || params.runMeta?.batchId || "",
    };

    const idempotencyKey = String(params.idempotencyKey || "").trim();
    const requestFingerprint = String(params.requestFingerprint || "").trim();
    const scopeKey = idempotencyKey ? idempotencyScopeKey({ ...runMeta, idempotencyKey }) : "";
    if (scopeKey) {
      const cached = idempotencyCache.get(scopeKey);
      if (cached) {
        if (cached.requestFingerprint && requestFingerprint && cached.requestFingerprint !== requestFingerprint) {
          const conflict = new Error("同一个幂等键已用于不同的生成请求，请更换幂等键后再试。");
          conflict.statusCode = 409;
          conflict.code = "GENERATION_IDEMPOTENCY_KEY_REUSED";
          throw conflict;
        }
        return { ...cached.result, reused: true };
      }
      const inflight = inFlightIdempotency.get(scopeKey);
      if (inflight) {
        if (inflight.requestFingerprint && requestFingerprint && inflight.requestFingerprint !== requestFingerprint) {
          const conflict = new Error("同一个幂等键已用于不同的生成请求，请更换幂等键后再试。");
          conflict.statusCode = 409;
          conflict.code = "GENERATION_IDEMPOTENCY_KEY_REUSED";
          throw conflict;
        }
        const shared = await inflight.promise;
        return { ...shared, reused: true };
      }
    }

    const executeInner = async () => {
      const controller = new AbortController();
      let externalAbortHandler = null;
      if (params.signal) {
        if (params.signal.aborted) controller.abort(params.signal.reason);
        else {
          externalAbortHandler = () => controller.abort(params.signal.reason);
          params.signal.addEventListener("abort", externalAbortHandler, { once: true });
        }
      }

      const activeRecord = {
        meta: runMeta,
        controller,
        status: "queued",
        startedAt: new Date().toISOString(),
      };
      activeRuns.set(runMeta.runId, activeRecord);
      // 先行绑定持久化：在发起任何模型调用前即可按 clientRequestId/batchId/runId 查到或取消
      await store.upsertRun({
        ...runMeta,
        idempotencyKey,
        requestFingerprint,
        status: "queued",
      });

      let acquired = false;
      try {
        await acquireSlot(controller.signal);
        acquired = true;
        activeRecord.status = "running";
        const result = await runAgentLoop({
          ...params,
          runMeta,
          stepStore: params.stepStore || store,
          ledgerClient: params.ledgerClient || ledger,
          eventSink: params.eventSink || eventSink,
          signal: controller.signal,
        });
        if (scopeKey && result.status === "completed") {
          idempotencyCache.set(scopeKey, {
            requestFingerprint,
            result,
          });
        }
        return result;
      } catch (error) {
        if (error?.code === "RUN_CANCELLED" || controller.signal.aborted) {
          await store.upsertRun({
            ...runMeta,
            status: "cancelled",
            outcome: "conflict_preserved",
            errorCode: "RUN_CANCELLED",
            finishedAt: new Date().toISOString(),
          });
          return {
            ok: true,
            runId: runMeta.runId,
            traceId: runMeta.traceId,
            status: "cancelled",
            outcome: "conflict_preserved",
            autoAdoptAllowed: false,
            content: "",
            unresolvedReason: { code: "RUN_CANCELLED", summary: "运行在排队期间已被取消，保留原正文未写入。", issues: [] },
            usageSummary: { steps: 0, llmCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: 0, repairRounds: 0 },
            steps: await store.listSteps(runMeta.runId),
            events: [],
          };
        }
        throw error;
      } finally {
        if (acquired) releaseSlot();
        activeRuns.delete(runMeta.runId);
        if (externalAbortHandler && params.signal) {
          params.signal.removeEventListener("abort", externalAbortHandler);
        }
      }
    };

    const runPromise = executeInner();
    if (scopeKey) {
      inFlightIdempotency.set(scopeKey, { requestFingerprint, promise: runPromise });
    }
    try {
      return await runPromise;
    } finally {
      if (scopeKey && inFlightIdempotency.get(scopeKey)?.promise === runPromise) {
        inFlightIdempotency.delete(scopeKey);
      }
    }
  }

  async function cancelRuns({ userId, reportId = "", runId = "", clientRequestId = "", batchId = "" } = {}) {
    const cancelledRunIds = [];
    for (const [id, entry] of activeRuns.entries()) {
      const meta = entry.meta;
      if (userId !== undefined && userId !== null && meta.userId !== userId) continue;
      if (reportId && meta.reportId !== reportId) continue;
      const matched = (runId && id === runId)
        || (clientRequestId && meta.clientRequestId === clientRequestId)
        || (batchId && meta.batchId === batchId);
      if (!matched) continue;
      entry.controller.abort(new Error("用户取消运行"));
      cancelledRunIds.push(id);
      await store.upsertRun({ ...meta, status: "cancelled", errorCode: "RUN_CANCELLED" });
    }
    return { cancelledRunIds, count: cancelledRunIds.length };
  }

  function listActiveRuns({ userId = null, reportId = "" } = {}) {
    const result = [];
    for (const entry of activeRuns.values()) {
      if (userId !== null && entry.meta.userId !== userId) continue;
      if (reportId && entry.meta.reportId !== reportId) continue;
      result.push({
        runId: entry.meta.runId,
        traceId: entry.meta.traceId,
        reportId: entry.meta.reportId,
        companyKey: entry.meta.companyKey,
        itemId: entry.meta.itemId,
        clientRequestId: entry.meta.clientRequestId,
        batchId: entry.meta.batchId,
        status: entry.status,
        startedAt: entry.startedAt,
      });
    }
    return result;
  }

  return {
    store,
    ledger,
    executeRun,
    cancelRuns,
    listActiveRuns,
  };
}
