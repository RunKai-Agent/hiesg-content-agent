import crypto from "node:crypto";
import { createBudgetGuard } from "./middleware/budget-guard.mjs";
import { createLoopBreaker } from "./middleware/loop-breaker.mjs";
import { createSecurityGuard } from "./middleware/security-guard.mjs";
import { createTrajectoryLogger } from "./middleware/trajectory-logger.mjs";

export const HARNESS_VERSION = "harness-v1";

const REPAIR_ACTION_HINTS = Object.freeze({
  conservative_void_language: "请彻底删去并改写所有包含“暂未、尚未、未开展、待补充、待核实、正在完善、拟于”等保守缺省句式的表述，改为客观描述企业已执行的管理机制与控制流程。",
  content_too_short: "请扩充纯正文内容至 350 字以上（注意：Markdown 统计表不计入正文字数）。",
  quantitative_content_missing: "请把已检索到的企业带单位具体数值写入正文或统计表，严禁编造。",
});

function buildRepairFeedbackMessage(verdict = {}) {
  const issues = Array.isArray(verdict.issues) ? verdict.issues : [];
  const lines = issues.map((issue, idx) => {
    const code = issue.code || issue.checkCode || "quality_issue";
    const field = issue.fieldPath ? ` [${issue.fieldPath}]` : "";
    const actionHint = REPAIR_ACTION_HINTS[code] ? ` ${REPAIR_ACTION_HINTS[code]}` : "";
    const toolHint = issue.suggestedTool ? `（如缺少证据可调用工具：${issue.suggestedTool}）` : "";
    return `${idx + 1}. (${code}${field}) ${issue.message}${actionHint}${toolHint}`;
  });
  return [
    "确定性校验未通过，请仅针对以下问题定点修订候选正文；直接输出修订后的完整中文正文，不要解释修改过程，不要编造未核实数字：",
    ...lines,
  ].join("\n");
}

function summarizeMessagesForCheckpoint(messages = []) {
  return messages.map(msg => ({ ...msg }));
}

export async function runAgentLoop({
  runMeta = {},
  initialMessages = [],
  toolDefinitions = [],
  allowedTools = new Map(),
  modelClient,
  toolExecutor,
  verifier,
  budgetConfig = {},
  loopBreakerConfig = {},
  providerCapabilities = { supportsIdempotencyLookup: false },
  stepStore = null,
  ledgerClient = null,
  eventSink = null,
  signal = null,
  prefixHash = "",
  modelId = "",
  providerId = "",
  reconcileProviderRequest = null,
  onAfterModelBeforePersist = null,
  now = () => Date.now(),
} = {}) {
  if (!modelClient || typeof modelClient.generateWithTools !== "function") {
    throw new Error("runAgentLoop 需要提供支持 generateWithTools 的 modelClient");
  }
  const runId = runMeta.runId || crypto.randomUUID();
  const traceId = runMeta.traceId || crypto.randomUUID();
  const normalizedMeta = {
    runId,
    traceId,
    reportId: runMeta.reportId || "",
    companyKey: runMeta.companyKey || "",
    itemId: runMeta.itemId || "",
    userId: runMeta.userId ?? null,
    actorUserId: runMeta.actorUserId ?? null,
    clientRequestId: runMeta.clientRequestId || "",
    batchId: runMeta.batchId || "",
    harnessVersion: HARNESS_VERSION,
  };

  const logger = createTrajectoryLogger({ runMeta: normalizedMeta, stepStore, eventSink });
  const securityGuard = createSecurityGuard({ allowedTools });
  const loopBreaker = createLoopBreaker(loopBreakerConfig);

  // 1. 崩溃恢复检查：读取已落盘步骤，识别是否存在 dispatched 悬挂调用
  const existingSteps = await logger.listSteps();
  let nextStepIndex = 0;
  let workingMessages = summarizeMessagesForCheckpoint(initialMessages);
  const restoredUsage = {
    steps: 0,
    llmCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    repairRounds: 0,
  };

  if (existingSteps.length > 0) {
    const unresolvedStep = [...existingSteps].reverse().find(
      step => step.status === "dispatched" || step.status === "reconciliation_required",
    );
    if (unresolvedStep) {
      if (providerCapabilities?.supportsIdempotencyLookup && typeof reconcileProviderRequest === "function" && unresolvedStep.providerRequestId) {
        const reconciled = await reconcileProviderRequest(unresolvedStep.providerRequestId);
        if (reconciled?.completed) {
          const reconciledCost = Number(reconciled.costUsd || 0);
          if (ledgerClient && unresolvedStep.ledgerTxId) {
            await ledgerClient.settleUsage({
              ledgerTxId: unresolvedStep.ledgerTxId,
              runId,
              stepIndex: unresolvedStep.stepIndex,
              usage: reconciled.usage || {},
              costUsd: reconciledCost,
            });
          }
          await logger.completeStep(unresolvedStep.stepIndex, {
            inputTokens: Number(reconciled.usage?.inputTokens || 0),
            outputTokens: Number(reconciled.usage?.outputTokens || 0),
            cachedTokens: Number(reconciled.usage?.cachedInputTokens || 0),
            costUsd: reconciledCost,
            toolResultSummary: reconciled.checkpointMessages ? { checkpointMessages: reconciled.checkpointMessages } : {},
          });
          unresolvedStep.status = "completed";
          unresolvedStep.inputTokens = Number(reconciled.usage?.inputTokens || 0);
          unresolvedStep.outputTokens = Number(reconciled.usage?.outputTokens || 0);
          unresolvedStep.cachedTokens = Number(reconciled.usage?.cachedInputTokens || 0);
          unresolvedStep.costUsd = reconciledCost;
          if (reconciled.checkpointMessages) {
            unresolvedStep.toolResultSummary = { checkpointMessages: reconciled.checkpointMessages };
          }
        }
      }

      if (unresolvedStep.status === "dispatched" || unresolvedStep.status === "reconciliation_required") {
        const unresolvedReason = {
          code: "PROVIDER_RECONCILIATION_REQUIRED",
          summary: "上次模型调用已发出但在落盘前发生中断，当前模型供应商不支持按请求 ID 反查结果；为避免重复扣费，系统已停止自动重发并保留原正文，请核对账单后手动重试。",
          stepIndex: unresolvedStep.stepIndex,
          providerRequestId: unresolvedStep.providerRequestId || "",
          ledgerTxId: unresolvedStep.ledgerTxId || "",
          issues: [{ code: "provider_reconciliation_required", severity: "error", message: "存在待核对的在途模型调用，已阻断静默重发。" }],
        };
        if (unresolvedStep.status === "dispatched") {
          await logger.markStepReconciliationRequired(unresolvedStep.stepIndex, {
            errorCode: unresolvedReason.code,
            errorMessage: unresolvedReason.summary,
          });
        }
        await logger.saveRun({
          status: "reconciliation_required",
          outcome: "conflict_preserved",
          unresolvedReason,
          currentStep: unresolvedStep.stepIndex,
          errorCode: unresolvedReason.code,
          errorMessage: unresolvedReason.summary,
          finishedAt: new Date().toISOString(),
        });
        logger.emitEvent("agent.run_failed", {
          status: "reconciliation_required",
          outcome: "conflict_preserved",
          errorCode: unresolvedReason.code,
          message: unresolvedReason.summary,
        });
        return {
          ok: true,
          runId,
          traceId,
          status: "reconciliation_required",
          outcome: "conflict_preserved",
          autoAdoptAllowed: false,
          content: "",
          unresolvedReason,
          usageSummary: restoredUsage,
          steps: await logger.listSteps(),
          events: logger.events,
        };
      }
    }

    for (const step of existingSteps) {
      if (step.status !== "completed") continue;
      if (step.phase === "llm_step" || step.phase === "repair") {
        restoredUsage.steps += 1;
        restoredUsage.llmCalls += 1;
        restoredUsage.inputTokens += Number(step.inputTokens || 0);
        restoredUsage.outputTokens += Number(step.outputTokens || 0);
        restoredUsage.cachedTokens += Number(step.cachedTokens || 0);
        restoredUsage.totalTokens += Number(step.inputTokens || 0) + Number(step.outputTokens || 0);
        restoredUsage.costUsd = Number((restoredUsage.costUsd + Number(step.costUsd || 0)).toFixed(12));
        if (step.phase === "repair") restoredUsage.repairRounds += 1;
      }
      if (Array.isArray(step.toolResultSummary?.checkpointMessages)) {
        workingMessages = summarizeMessagesForCheckpoint(step.toolResultSummary.checkpointMessages);
      }
      nextStepIndex = Math.max(nextStepIndex, step.stepIndex + 1);
    }
  }

  const budgetGuard = createBudgetGuard(budgetConfig, { now, initialUsage: restoredUsage });
  await logger.saveRun({
    status: "running",
    currentStep: nextStepIndex,
    budgetConfig: budgetGuard.config,
  });
  logger.emitEvent("agent.run_started", {
    resumedFromStep: existingSteps.length > 0 ? nextStepIndex : 0,
    budgetConfig: budgetGuard.config,
  });

  let bestCandidate = { content: "", score: -1, verdict: null, issues: [] };
  let isRepairTurn = restoredUsage.repairRounds > 0;
  let toolRoundsUsed = 0;
  const maxToolRounds = Math.max(0, Number(budgetConfig.maxToolRounds || 0));

  const finalizeOutcome = async ({ status, outcome, autoAdoptAllowed, content = "", verdict = null, skip = null, unresolvedReason = null, errorCode = "", errorMessage = "" }) => {
    const usageSummary = budgetGuard.snapshot().usage;
    await logger.saveRun({
      status,
      outcome,
      unresolvedReason: unresolvedReason || {},
      currentStep: nextStepIndex,
      usageSummary,
      errorCode,
      errorMessage,
      finishedAt: new Date().toISOString(),
    });
    const eventType = status === "cancelled"
      ? "agent.run_cancelled"
      : status === "failed"
        ? "agent.run_failed"
        : "agent.run_completed";
    logger.emitEvent(eventType, {
      status,
      outcome,
      autoAdoptAllowed,
      usageSummary,
      errorCode,
    });
    return {
      ok: status !== "failed",
      runId,
      traceId,
      status,
      outcome,
      autoAdoptAllowed,
      content,
      verdict,
      skip,
      unresolvedReason,
      usageSummary,
      steps: await logger.listSteps(),
      events: logger.events,
    };
  };

  while (true) {
    if (signal?.aborted) {
      return finalizeOutcome({
        status: "cancelled",
        outcome: "conflict_preserved",
        autoAdoptAllowed: false,
        content: "",
        unresolvedReason: { code: "RUN_CANCELLED", summary: "运行已被用户中止，保留原正文未写入。", issues: [] },
        errorCode: "RUN_CANCELLED",
        errorMessage: "运行已被用户中止",
      });
    }

    const budgetCheck = budgetGuard.checkBeforeStep();
    if (!budgetCheck.allowed) {
      return finalizeOutcome({
        status: "budget_exceeded",
        outcome: "conflict_preserved",
        autoAdoptAllowed: false,
        content: bestCandidate.content,
        verdict: bestCandidate.verdict,
        unresolvedReason: {
          code: budgetCheck.code,
          summary: `${budgetCheck.detail}；已保留原正文，请核对未解决问题后重试。`,
          issues: bestCandidate.issues,
        },
        errorCode: budgetCheck.code,
        errorMessage: budgetCheck.detail,
      });
    }

    const llmStepIndex = nextStepIndex;
    nextStepIndex += 1;
    const phase = isRepairTurn ? "repair" : "llm_step";
    const providerRequestId = crypto.randomUUID();
    const ledgerTxId = crypto.randomUUID();

    // Write-Ahead Intent：调用模型前先持久化 dispatched 意图
    await logger.dispatchStep({
      stepIndex: llmStepIndex,
      phase,
      providerRequestId,
      ledgerTxId,
      providerId,
      modelId,
      prefixHash,
    });

    const stepStartedAt = now();
    const remainingTimeMs = budgetGuard.remainingWallTimeMs();
    const stepTimeoutMs = Math.max(1000, Math.min(budgetConfig.perStepTimeoutMs || budgetGuard.config.maxWallTimeMs, remainingTimeMs || 1000));
    const forceFinalProse = maxToolRounds > 0 && toolRoundsUsed >= maxToolRounds;
    let response;
    try {
      response = await modelClient.generateWithTools(workingMessages, toolDefinitions, {
        signal,
        providerRequestId,
        timeoutMs: stepTimeoutMs,
        maxTokens: Math.min(budgetGuard.remainingOutputTokens() || 400, budgetConfig.perStepMaxTokens || 1600),
        ...(forceFinalProse ? { toolChoice: "none" } : {}),
      });
    } catch (error) {
      const latencyMs = Math.max(0, now() - stepStartedAt);
      if (error?.category === "aborted" || signal?.aborted) {
        await logger.markStepCancelled(llmStepIndex, {
          latencyMs,
          errorCode: "RUN_CANCELLED",
          errorMessage: error.message || "模型请求已取消",
        });
        return finalizeOutcome({
          status: "cancelled",
          outcome: "conflict_preserved",
          autoAdoptAllowed: false,
          content: "",
          unresolvedReason: { code: "RUN_CANCELLED", summary: "运行已被用户中止，保留原正文未写入。", issues: [] },
          errorCode: "RUN_CANCELLED",
          errorMessage: error.message || "运行已被用户中止",
        });
      }
      await logger.failStep(llmStepIndex, {
        latencyMs,
        errorCode: error?.code || "MODEL_CALL_FAILED",
        errorMessage: error.message || "模型调用失败",
      });
      return finalizeOutcome({
        status: "failed",
        outcome: "conflict_preserved",
        autoAdoptAllowed: false,
        content: bestCandidate.content,
        unresolvedReason: {
          code: error?.code || "MODEL_CALL_FAILED",
          summary: `模型调用失败：${error.message}`,
          issues: bestCandidate.issues,
        },
        errorCode: error?.code || "MODEL_CALL_FAILED",
        errorMessage: error.message,
      });
    }

    const latencyMs = Math.max(0, now() - stepStartedAt);
    const stepUsage = response.usage || {};
    const costUsd = typeof modelClient.calculateCost === "function"
      ? Number(modelClient.calculateCost(stepUsage) || 0)
      : Number(response.costUsd || 0);

    // 客户账本平面：按 ledgerTxId 强去重结算
    if (ledgerClient && typeof ledgerClient.settleUsage === "function") {
      await ledgerClient.settleUsage({
        ledgerTxId,
        runId,
        stepIndex: llmStepIndex,
        usage: stepUsage,
        costUsd,
        modelId: response.rawProviderMeta?.model || modelId,
      });
    }

    // 测试/故障注入点：模拟“模型已返回并产生费用，但在写入步骤完成记录前进程崩溃”
    if (typeof onAfterModelBeforePersist === "function") {
      await onAfterModelBeforePersist({ stepIndex: llmStepIndex, providerRequestId, ledgerTxId, response, costUsd });
    }

    budgetGuard.recordStep();
    budgetGuard.recordModelUsage(stepUsage, costUsd);

    const toolCalls = Array.isArray(response.toolCalls) ? response.toolCalls : [];
    const content = String(response.content ?? response.text ?? "").trim();

    if (toolCalls.length > 0) {
      workingMessages = [
        ...workingMessages,
        { role: "assistant", content: content || null, toolCalls },
      ];
      await logger.completeStep(llmStepIndex, {
        modelId: response.rawProviderMeta?.model || modelId,
        inputTokens: Number(stepUsage.inputTokens || 0),
        outputTokens: Number(stepUsage.outputTokens || 0),
        cachedTokens: Number(stepUsage.cachedInputTokens || stepUsage.cachedTokens || 0),
        costUsd,
        latencyMs,
        toolResultSummary: {
          toolCallCount: toolCalls.length,
          checkpointMessages: summarizeMessagesForCheckpoint(workingMessages),
        },
      });

      for (const call of toolCalls) {
        if (signal?.aborted) break;
        const toolStepIndex = nextStepIndex;
        nextStepIndex += 1;

        if (call.parseError) {
          await logger.dispatchStep({
            stepIndex: toolStepIndex,
            phase: "tool_call",
            toolName: call.name,
            toolArgs: { rawArguments: call.rawArguments },
          });
          const correction = { ok: false, code: "TOOL_ARGS_JSON_ERROR", error: call.parseError, hint: "请返回合法 JSON 对象参数后重试。" };
          workingMessages = [...workingMessages, { role: "tool", toolCallId: call.id, content: JSON.stringify(correction) }];
          await logger.completeStep(toolStepIndex, {
            errorCode: "TOOL_ARGS_JSON_ERROR",
            errorMessage: call.parseError,
            toolResultSummary: { error: call.parseError, checkpointMessages: summarizeMessagesForCheckpoint(workingMessages) },
          });
          continue;
        }

        const auth = securityGuard.authorizeToolCall(call.name);
        if (!auth.allowed) {
          await logger.dispatchStep({
            stepIndex: toolStepIndex,
            phase: "tool_call",
            toolName: call.name,
            toolArgs: call.arguments || {},
          });
          const deniedPayload = { ok: false, code: auth.code, error: auth.detail };
          workingMessages = [...workingMessages, { role: "tool", toolCallId: call.id, content: JSON.stringify(deniedPayload) }];
          await logger.completeStep(toolStepIndex, {
            errorCode: auth.code,
            errorMessage: auth.detail,
            toolResultSummary: { denied: true, code: auth.code, checkpointMessages: summarizeMessagesForCheckpoint(workingMessages) },
          });
          continue;
        }

        const loopCheck = loopBreaker.checkAndRecordToolCall(call.name, call.arguments);
        if (loopCheck.tripped) {
          return finalizeOutcome({
            status: "loop_detected",
            outcome: "conflict_preserved",
            autoAdoptAllowed: false,
            content: bestCandidate.content,
            verdict: bestCandidate.verdict,
            unresolvedReason: {
              code: loopCheck.code,
              summary: `${loopCheck.detail}；已保留原正文，请人工核对。`,
              issues: bestCandidate.issues,
            },
            errorCode: loopCheck.code,
            errorMessage: loopCheck.detail,
          });
        }

        const toolStart = now();
        await logger.dispatchStep({
          stepIndex: toolStepIndex,
          phase: "tool_call",
          toolName: call.name,
          toolArgs: call.arguments || {},
        });
        try {
          const rawOutput = typeof toolExecutor === "function"
            ? await toolExecutor(call.name, call.arguments || {}, { signal, runMeta: normalizedMeta })
            : { ok: false, error: "未配置 toolExecutor" };
          const wrapped = securityGuard.wrapToolOutput(call.name, rawOutput, { trustLevel: auth.trustLevel });
          workingMessages = [...workingMessages, { role: "tool", toolCallId: call.id, content: JSON.stringify(wrapped) }];
          await logger.completeStep(toolStepIndex, {
            latencyMs: Math.max(0, now() - toolStart),
            toolResultSummary: {
              ok: true,
              trustLevel: auth.trustLevel,
              checkpointMessages: summarizeMessagesForCheckpoint(workingMessages),
            },
          });
        } catch (toolError) {
          const errPayload = { ok: false, code: toolError?.code || "TOOL_EXECUTION_ERROR", error: toolError.message };
          workingMessages = [...workingMessages, { role: "tool", toolCallId: call.id, content: JSON.stringify(errPayload) }];
          await logger.completeStep(toolStepIndex, {
            latencyMs: Math.max(0, now() - toolStart),
            errorCode: errPayload.code,
            errorMessage: errPayload.error,
            toolResultSummary: {
              ok: false,
              error: errPayload.error,
              checkpointMessages: summarizeMessagesForCheckpoint(workingMessages),
            },
          });
        }
      }
      toolRoundsUsed += 1;
      if (maxToolRounds > 0 && toolRoundsUsed >= maxToolRounds) {
        workingMessages = [
          ...workingMessages,
          { role: "user", content: "资料检索已完成，请立即基于已获得的证据与企业事实直接输出完整、严谨的最终中文 ESG 披露正文（如需统计表可附紧凑 Markdown 表格），不再调用工具。" },
        ];
      }
      isRepairTurn = false;
      continue;
    }

    // 模型产出候选正文：完成当前 LLM 步骤并强制执行 onBeforeFinish 确定性 Verifier
    workingMessages = [...workingMessages, { role: "assistant", content }];
    await logger.completeStep(llmStepIndex, {
      modelId: response.rawProviderMeta?.model || modelId,
      inputTokens: Number(stepUsage.inputTokens || 0),
      outputTokens: Number(stepUsage.outputTokens || 0),
      cachedTokens: Number(stepUsage.cachedInputTokens || stepUsage.cachedTokens || 0),
      costUsd,
      latencyMs,
      toolResultSummary: {
        contentLength: content.length,
        checkpointMessages: summarizeMessagesForCheckpoint(workingMessages),
      },
    });

    const verifyStepIndex = nextStepIndex;
    nextStepIndex += 1;
    const verifyStart = now();
    await logger.dispatchStep({
      stepIndex: verifyStepIndex,
      phase: "verify",
      toolName: "verify_draft",
    });

    const verdict = typeof verifier === "function"
      ? await verifier({ content, runMeta: normalizedMeta, steps: await logger.listSteps() })
      : { passed: Boolean(content), status: content ? "passed" : "failed", score: content ? 100 : 0, issues: [] };

    await logger.completeStep(verifyStepIndex, {
      latencyMs: Math.max(0, now() - verifyStart),
      verifierVerdict: verdict,
      toolResultSummary: {
        passed: Boolean(verdict.passed),
        score: Number(verdict.score || 0),
        checkpointMessages: summarizeMessagesForCheckpoint(workingMessages),
      },
    });

    const score = Number(verdict.score ?? (verdict.passed ? 100 : 0));
    if (score >= bestCandidate.score && content) {
      bestCandidate = {
        content: verdict.content ?? content,
        score,
        verdict,
        issues: Array.isArray(verdict.issues) ? verdict.issues : [],
      };
    }

    if (verdict.outcome === "skipped") {
      return finalizeOutcome({
        status: "completed",
        outcome: "skipped",
        autoAdoptAllowed: false,
        content: "",
        verdict,
        skip: verdict.skip || { code: "enterprise_data_required", message: "披露项缺少必需企业资料，已跳过且不占位。" },
      });
    }

    if (verdict.passed) {
      const postBudgetCheck = budgetGuard.checkAfterUsage();
      if (!postBudgetCheck.allowed) {
        return finalizeOutcome({
          status: "budget_exceeded",
          outcome: "conflict_preserved",
          autoAdoptAllowed: false,
          content: verdict.content ?? content,
          verdict,
          unresolvedReason: {
            code: postBudgetCheck.code,
            summary: `${postBudgetCheck.detail}；已阻止自动采纳并保留原正文，请复核后决定是否采用。`,
            issues: [{ code: postBudgetCheck.code.toLowerCase(), severity: "error", message: postBudgetCheck.detail }],
          },
          errorCode: postBudgetCheck.code,
          errorMessage: postBudgetCheck.detail,
        });
      }
      return finalizeOutcome({
        status: "completed",
        outcome: "auto_adopted",
        autoAdoptAllowed: true,
        content: verdict.content ?? content,
        verdict,
      });
    }

    // 校验未通过：先检查错误是否停滞，再检查自修复预算
    const stagnation = loopBreaker.checkAndRecordVerifierResult(verdict);
    if (stagnation.tripped) {
      return finalizeOutcome({
        status: "loop_detected",
        outcome: "conflict_preserved",
        autoAdoptAllowed: false,
        content: bestCandidate.content,
        verdict: bestCandidate.verdict,
        unresolvedReason: {
          code: stagnation.code,
          summary: `${stagnation.detail}；已保留原正文，请在工作台核对冲突或补充资料。`,
          issues: verdict.issues || [],
        },
        errorCode: stagnation.code,
        errorMessage: stagnation.detail,
      });
    }

    const repairCheck = budgetGuard.checkRepairAllowed();
    if (!repairCheck.allowed) {
      return finalizeOutcome({
        status: "budget_exceeded",
        outcome: "conflict_preserved",
        autoAdoptAllowed: false,
        content: bestCandidate.content,
        verdict: bestCandidate.verdict,
        unresolvedReason: {
          code: repairCheck.code,
          summary: `${repairCheck.detail}；当前仍有未解决的校验或冲突项，已保留原正文并在工作台标明原因。`,
          issues: verdict.issues || [],
        },
        errorCode: repairCheck.code,
        errorMessage: repairCheck.detail,
      });
    }

    budgetGuard.recordRepairRound();
    isRepairTurn = true;
    workingMessages = [
      ...workingMessages,
      { role: "user", content: buildRepairFeedbackMessage(verdict) },
    ];
  }
}
