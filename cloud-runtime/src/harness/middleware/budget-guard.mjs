export const DEFAULT_BUDGET_CONFIG = Object.freeze({
  maxSteps: 6,
  maxTokens: 24000,
  maxOutputTokens: 4000,
  maxWallTimeMs: 60000,
  maxCostUsd: 0.05,
  maxRepairRounds: 2,
});

export function normalizeBudgetConfig(overrides = {}) {
  return Object.freeze({
    maxSteps: Math.max(1, Math.floor(Number(overrides.maxSteps ?? DEFAULT_BUDGET_CONFIG.maxSteps) || DEFAULT_BUDGET_CONFIG.maxSteps)),
    maxTokens: Math.max(500, Math.floor(Number(overrides.maxTokens ?? DEFAULT_BUDGET_CONFIG.maxTokens) || DEFAULT_BUDGET_CONFIG.maxTokens)),
    maxOutputTokens: Math.max(200, Math.floor(Number(overrides.maxOutputTokens ?? DEFAULT_BUDGET_CONFIG.maxOutputTokens) || DEFAULT_BUDGET_CONFIG.maxOutputTokens)),
    maxWallTimeMs: Math.max(1000, Math.floor(Number(overrides.maxWallTimeMs ?? DEFAULT_BUDGET_CONFIG.maxWallTimeMs) || DEFAULT_BUDGET_CONFIG.maxWallTimeMs)),
    maxCostUsd: Math.max(0.0001, Number(overrides.maxCostUsd ?? DEFAULT_BUDGET_CONFIG.maxCostUsd) || DEFAULT_BUDGET_CONFIG.maxCostUsd),
    maxRepairRounds: Math.max(0, Math.floor(Number(overrides.maxRepairRounds ?? DEFAULT_BUDGET_CONFIG.maxRepairRounds))),
  });
}

export function createBudgetGuard(overrides = {}, { now = () => Date.now(), initialUsage = null } = {}) {
  const config = normalizeBudgetConfig(overrides);
  const startedAt = now();
  const usage = {
    steps: Number(initialUsage?.steps || 0),
    llmCalls: Number(initialUsage?.llmCalls || 0),
    inputTokens: Number(initialUsage?.inputTokens || 0),
    outputTokens: Number(initialUsage?.outputTokens || 0),
    cachedTokens: Number(initialUsage?.cachedTokens || 0),
    totalTokens: Number(initialUsage?.totalTokens || 0),
    costUsd: Number(initialUsage?.costUsd || 0),
    repairRounds: Number(initialUsage?.repairRounds || 0),
  };

  function checkBeforeStep() {
    if (usage.steps >= config.maxSteps) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_STEPS",
        dimension: "steps",
        detail: `已达到单次运行最大步数上限（${usage.steps}/${config.maxSteps}）`,
      };
    }
    const elapsedMs = Math.max(0, now() - startedAt);
    if (elapsedMs >= config.maxWallTimeMs) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_TIME",
        dimension: "wall_time_ms",
        detail: `已达到单次运行最大耗时上限（${elapsedMs}ms/${config.maxWallTimeMs}ms）`,
      };
    }
    if (usage.totalTokens >= config.maxTokens) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_TOKENS",
        dimension: "total_tokens",
        detail: `已达到单次运行总令牌上限（${usage.totalTokens}/${config.maxTokens}）`,
      };
    }
    if (usage.outputTokens >= config.maxOutputTokens) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_OUTPUT_TOKENS",
        dimension: "output_tokens",
        detail: `已达到单次运行输出令牌上限（${usage.outputTokens}/${config.maxOutputTokens}）`,
      };
    }
    if (usage.costUsd >= config.maxCostUsd) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_COST",
        dimension: "cost_usd",
        detail: `已达到单次运行费用上限（$${usage.costUsd.toFixed(6)}/$${config.maxCostUsd}）`,
      };
    }
    return { allowed: true };
  }

  function recordStep() {
    usage.steps += 1;
  }

  function recordModelUsage(stepUsage = {}, costUsd = 0) {
    const input = Math.max(0, Number(stepUsage.inputTokens ?? stepUsage.prompt_tokens ?? 0) || 0);
    const output = Math.max(0, Number(stepUsage.outputTokens ?? stepUsage.completion_tokens ?? 0) || 0);
    const cached = Math.max(0, Number(stepUsage.cachedInputTokens ?? stepUsage.cachedTokens ?? 0) || 0);
    usage.llmCalls += 1;
    usage.inputTokens += input;
    usage.outputTokens += output;
    usage.cachedTokens += cached;
    usage.totalTokens += input + output;
    usage.costUsd = Number((usage.costUsd + Math.max(0, Number(costUsd) || 0)).toFixed(12));
  }

  function checkRepairAllowed() {
    if (usage.repairRounds >= config.maxRepairRounds) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_REPAIR_ROUNDS",
        dimension: "repair_rounds",
        detail: `已达到最大自动修订轮次上限（${usage.repairRounds}/${config.maxRepairRounds}）`,
      };
    }
    return checkBeforeStep();
  }

  function recordRepairRound() {
    usage.repairRounds += 1;
  }

  function remainingOutputTokens() {
    return Math.max(0, config.maxOutputTokens - usage.outputTokens);
  }

  function remainingWallTimeMs() {
    return Math.max(0, config.maxWallTimeMs - Math.max(0, now() - startedAt));
  }

  function checkAfterUsage() {
    const elapsedMs = Math.max(0, now() - startedAt);
    if (elapsedMs > config.maxWallTimeMs) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_TIME",
        dimension: "wall_time_ms",
        detail: `本次运行实际耗时已超过预算上限（${elapsedMs}ms/${config.maxWallTimeMs}ms）`,
      };
    }
    if (usage.totalTokens > config.maxTokens) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_TOKENS",
        dimension: "total_tokens",
        detail: `本次运行实际总令牌已超过预算上限（${usage.totalTokens}/${config.maxTokens}）`,
      };
    }
    if (usage.outputTokens > config.maxOutputTokens) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_OUTPUT_TOKENS",
        dimension: "output_tokens",
        detail: `本次运行实际输出令牌已超过预算上限（${usage.outputTokens}/${config.maxOutputTokens}）`,
      };
    }
    if (usage.costUsd > config.maxCostUsd) {
      return {
        allowed: false,
        code: "BUDGET_EXCEEDED_COST",
        dimension: "cost_usd",
        detail: `本次运行实际费用已超过预算上限（$${usage.costUsd.toFixed(6)}/$${config.maxCostUsd}）`,
      };
    }
    return { allowed: true };
  }

  function snapshot() {
    return {
      config,
      usage: { ...usage, elapsedMs: Math.max(0, now() - startedAt) },
    };
  }

  return {
    config,
    checkBeforeStep,
    checkAfterUsage,
    recordStep,
    recordModelUsage,
    checkRepairAllowed,
    recordRepairRound,
    remainingOutputTokens,
    remainingWallTimeMs,
    snapshot,
  };
}
