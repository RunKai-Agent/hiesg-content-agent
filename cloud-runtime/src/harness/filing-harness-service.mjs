import crypto from "node:crypto";
import POOL from "../db/pool.mjs";
import { emitAgentEvent } from "../ws/progress-ws.mjs";
import { generateWithTools, getProvider, getProviderCapabilities } from "../service/model-service.mjs";
import { recordUsage, releaseUsageReservation, reserveUsageAllowance } from "../service/accounting-service.mjs";
import { buildFastGenerationPlan, FAST_GENERATION_POLICY_VERSION } from "../service/fast-generation-policy.mjs";
import { splitGeneratedDraftStructure } from "../service/generated-draft-structure.mjs";
import { retrievalContextSnapshot } from "../service/retrieval-context-snapshot.mjs";
import { dependencySnapshotHash, DEPENDENCY_SNAPSHOT_VERSION } from "../service/dependency-snapshot.mjs";
import { buildCitationBundle } from "../service/citation-normalizer.mjs";
import { createHarnessControlPlane } from "./control-plane.mjs";
import { buildInitialContext, compactMessages } from "./context-engine.mjs";
import { createToolRegistry } from "./tools/registry.mjs";
import { createRetrievalTools } from "./tools/retrieval-tools.mjs";
import { createAnalysisTools } from "./tools/analysis-tools.mjs";
import { createDeterministicVerifier, hasAnyEnterpriseFilingMaterial } from "./tools/verifier-tools.mjs";

const cleanText = (v, max = 4000) => String(v ?? "").replace(/\r\n?/gu, "\n").trim().slice(0, max);

export function createPgStepStore(pool = POOL) {
  return {
    async upsertRun(run) {
      await pool.query(
        `INSERT INTO agent_runs (
           id, trace_id, client_request_id, batch_id, report_id, company_key, item_id,
           user_id, actor_user_id, idempotency_key, request_fingerprint, harness_version,
           status, outcome, unresolved_reason, current_step, budget_config, usage_summary,
           final_generation_run_id, error_code, error_message, finished_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15::jsonb, $16, $17::jsonb, $18::jsonb,
           $19, $20, $21, $22, NOW()
         )
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           outcome = CASE WHEN EXCLUDED.outcome <> '' THEN EXCLUDED.outcome ELSE agent_runs.outcome END,
           unresolved_reason = CASE WHEN EXCLUDED.unresolved_reason <> '{}'::jsonb THEN EXCLUDED.unresolved_reason ELSE agent_runs.unresolved_reason END,
           current_step = GREATEST(agent_runs.current_step, EXCLUDED.current_step),
           budget_config = CASE WHEN EXCLUDED.budget_config <> '{}'::jsonb THEN EXCLUDED.budget_config ELSE agent_runs.budget_config END,
           usage_summary = CASE WHEN EXCLUDED.usage_summary <> '{}'::jsonb THEN EXCLUDED.usage_summary ELSE agent_runs.usage_summary END,
           final_generation_run_id = COALESCE(EXCLUDED.final_generation_run_id, agent_runs.final_generation_run_id),
           error_code = CASE WHEN EXCLUDED.error_code <> '' THEN EXCLUDED.error_code ELSE agent_runs.error_code END,
           error_message = CASE WHEN EXCLUDED.error_message <> '' THEN EXCLUDED.error_message ELSE agent_runs.error_message END,
           finished_at = COALESCE(EXCLUDED.finished_at, agent_runs.finished_at),
           updated_at = NOW()`,
        [
          run.runId,
          cleanText(run.traceId, 120),
          cleanText(run.clientRequestId, 160),
          cleanText(run.batchId, 160),
          run.reportId || null,
          cleanText(run.companyKey, 160),
          cleanText(run.itemId, 100) || "unknown",
          run.userId ?? null,
          run.actorUserId ?? run.userId ?? null,
          cleanText(run.idempotencyKey, 200),
          cleanText(run.requestFingerprint, 64),
          cleanText(run.harnessVersion || "harness-v1", 64),
          run.status || "running",
          run.outcome || "",
          JSON.stringify(run.unresolvedReason || {}),
          Math.max(0, Number(run.currentStep || 0)),
          JSON.stringify(run.budgetConfig || {}),
          JSON.stringify(run.usageSummary || {}),
          run.finalGenerationRunId || null,
          cleanText(run.errorCode, 80),
          cleanText(run.errorMessage, 2000),
          run.finishedAt || null,
        ],
      );
      return run;
    },

    async getRun(runId) {
      const result = await pool.query("SELECT * FROM agent_runs WHERE id = $1", [runId]);
      return result.rows[0] || null;
    },

    async listSteps(runId) {
      const result = await pool.query(
        "SELECT * FROM agent_steps WHERE run_id = $1 ORDER BY step_index ASC",
        [runId],
      );
      return result.rows.map(row => ({
        runId: row.run_id,
        stepIndex: Number(row.step_index),
        phase: row.phase,
        status: row.status,
        providerRequestId: row.provider_request_id || "",
        ledgerTxId: row.ledger_tx_id || "",
        providerId: row.provider_id || "",
        modelId: row.model_id || "",
        promptHash: row.prompt_hash || "",
        prefixHash: row.prefix_hash || "",
        toolName: row.tool_name || "",
        toolArgs: row.tool_args || {},
        toolResultSummary: row.tool_result_summary || {},
        artifactRef: row.artifact_ref || "",
        verifierVerdict: row.verifier_verdict || {},
        inputTokens: Number(row.input_tokens || 0),
        outputTokens: Number(row.output_tokens || 0),
        cachedTokens: Number(row.cached_tokens || 0),
        costUsd: Number(row.cost || 0),
        latencyMs: Number(row.latency_ms || 0),
        errorCode: row.error_code || "",
        errorMessage: row.error_message || "",
      }));
    },

    async recordStepDispatched(step) {
      await pool.query(
        `INSERT INTO agent_steps (
           run_id, step_index, phase, status, provider_request_id, ledger_tx_id,
           provider_id, model_id, prompt_hash, prefix_hash, tool_name, tool_args, updated_at
         ) VALUES ($1,$2,$3,'dispatched',$4,$5,$6,$7,$8,$9,$10,$11::jsonb,NOW())
         ON CONFLICT (run_id, step_index) DO UPDATE SET
           status = 'dispatched',
           provider_request_id = COALESCE(EXCLUDED.provider_request_id, agent_steps.provider_request_id),
           ledger_tx_id = COALESCE(EXCLUDED.ledger_tx_id, agent_steps.ledger_tx_id),
           updated_at = NOW()`,
        [
          step.runId,
          step.stepIndex,
          step.phase,
          step.providerRequestId || null,
          step.ledgerTxId || null,
          cleanText(step.providerId, 80),
          cleanText(step.modelId, 160),
          cleanText(step.promptHash, 64),
          cleanText(step.prefixHash, 64),
          cleanText(step.toolName, 120),
          JSON.stringify(step.toolArgs || {}),
        ],
      );
      return { ...step, status: "dispatched" };
    },

    async updateStep(runId, stepIndex, patch = {}) {
      await pool.query(
        `UPDATE agent_steps SET
           status = COALESCE($3, status),
           model_id = CASE WHEN $4 <> '' THEN $4 ELSE model_id END,
           tool_result_summary = CASE WHEN $5::jsonb <> '{}'::jsonb THEN $5::jsonb ELSE tool_result_summary END,
           artifact_ref = CASE WHEN $6 <> '' THEN $6 ELSE artifact_ref END,
           verifier_verdict = CASE WHEN $7::jsonb <> '{}'::jsonb THEN $7::jsonb ELSE verifier_verdict END,
           input_tokens = CASE WHEN $8::int > 0 THEN $8::int ELSE input_tokens END,
           output_tokens = CASE WHEN $9::int > 0 THEN $9::int ELSE output_tokens END,
           cached_tokens = CASE WHEN $10::int > 0 THEN $10::int ELSE cached_tokens END,
           cost = CASE WHEN $11::numeric > 0 THEN $11::numeric ELSE cost END,
           latency_ms = CASE WHEN $12::int > 0 THEN $12::int ELSE latency_ms END,
           error_code = CASE WHEN $13 <> '' THEN $13 ELSE error_code END,
           error_message = CASE WHEN $14 <> '' THEN $14 ELSE error_message END,
           updated_at = NOW()
         WHERE run_id = $1 AND step_index = $2`,
        [
          runId,
          stepIndex,
          patch.status || null,
          cleanText(patch.modelId, 160),
          JSON.stringify(patch.toolResultSummary || {}),
          cleanText(patch.artifactRef, 500),
          JSON.stringify(patch.verifierVerdict || {}),
          Math.max(0, Number(patch.inputTokens || 0)),
          Math.max(0, Number(patch.outputTokens || 0)),
          Math.max(0, Number(patch.cachedTokens || 0)),
          Math.max(0, Number(patch.costUsd || 0)),
          Math.max(0, Math.round(Number(patch.latencyMs || 0))),
          cleanText(patch.errorCode, 80),
          cleanText(patch.errorMessage, 2000),
        ],
      );
      return { runId, stepIndex, ...patch };
    },
  };
}

export function createPgLedgerClient({
  userId,
  actorUserId = null,
  taskType = "draft",
  recordUsageFn = recordUsage,
} = {}) {
  return {
    async settleUsage({ ledgerTxId, runId, usage = {}, reservationId = null }) {
      if (!userId) return { duplicate: false, skipped: true };
      const totalTokens = Number(usage.inputTokens || 0) + Number(usage.outputTokens || 0);
      if (totalTokens <= 0) return { duplicate: false, skipped: true };
      return recordUsageFn(userId, taskType, usage, {
        actorUserId: actorUserId || userId,
        reservationId,
        ledgerTxId,
        agentRunId: runId,
      });
    },
  };
}

const sharedPgStepStore = createPgStepStore(POOL);
const sharedControlPlane = createHarnessControlPlane({
  maxConcurrentRuns: Math.max(1, Number(process.env.HARNESS_MAX_CONCURRENT_RUNS || 6)),
  stepStore: sharedPgStepStore,
});

function createDemoMockModelClient({ item, companyName, tableRows = [], inputs = [] }) {
  return {
    calculateCost: () => 0,
    async generateWithTools(messages) {
      const hasToolMsg = messages.some(m => m.role === "tool");
      if (!hasToolMsg) {
        return {
          content: "",
          toolCalls: [{ id: "demo_tc_1", name: "get_company_facts", arguments: {}, rawArguments: "{}", parseError: null }],
          finishReason: "tool_calls",
          usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
          rawProviderMeta: { model: "demo-harness-v1", protocol: "mock" },
        };
      }
      const dataPart = tableRows.filter(r => r.metric && r.value).map(r => `${r.metric}为${r.value}${r.unit || ""}`).join("、");
      const inputPart = inputs.filter(r => r.answer).map(r => `${r.label}：${r.answer}`).join("；");
      const factSentence = dataPart
        ? `报告期内，经核验的企业数据包括${dataPart}，相关台账由对应业务与运营管理负责人按周期归集、复核并留存记录。`
        : inputPart
          ? `结合本项已核实的企业管理信息（${inputPart}），公司持续完善对应管理动作与复核留痕机制。`
          : "公司结合自身业务与办公运营实际，建立了权责清晰的管理流程、日常控制动作、定期记录复核与管理层反馈机制。";
      const prose = `${companyName || "公司"}围绕“${item.itemTitle}”持续健全管理体系，明确经营管理负责人及各职能岗位在日常办公运营、员工培训、客户沟通与项目交付中的执行职责与控制要求。${factSentence}在日常管理中，公司对识别、分级、上报、处置、整改与复盘各环节实施闭环管理，定期开展内部检查与记录复核，并将核查结果用于年度改进计划与合规管理提升，确保相关治理与业务控制措施切实有效落地。`;
      return {
        content: prose,
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        rawProviderMeta: { model: "demo-harness-v1", protocol: "mock" },
      };
    },
  };
}

function createLiveModelClient({ userId, actorUserId, taskType = "draft" }) {
  const { provider } = getProvider(taskType);
  return {
    calculateCost: usage => {
      try { return provider.calculateCost(usage); } catch { return 0; }
    },
    async generateWithTools(messages, tools, options = {}) {
      const compacted = compactMessages(messages, { maxChars: 24000, keepTailCount: 4 });
      const estimated = Math.max(1000, Math.ceil(JSON.stringify(compacted.messages).length * 1.2) + Math.max(0, Number(options.maxTokens) || 1200) + 500);
      const reservationId = await reserveUsageAllowance(userId, estimated);
      let generated = false;
      try {
        const result = await generateWithTools(taskType, compacted.messages, tools, options);
        generated = true;
        return { ...result, _reservationId: reservationId };
      } catch (error) {
        if (!generated) await releaseUsageReservation(userId, reservationId).catch(() => {});
        throw error;
      } finally {
        if (generated) await releaseUsageReservation(userId, reservationId).catch(() => {});
      }
    },
  };
}

export async function executeFilingGeneration({
  pool = POOL,
  controlPlane = sharedControlPlane,
  stepStore = sharedPgStepStore,
  userId,
  actorUserId = null,
  report,
  item,
  body = {},
  idempotencyKey = "",
  knowledge = {},
  generationRuleContext = {},
  storedInputs = [],
  tableRows = [],
  reportSources = [],
  baseFilingRevision = 1,
  variantProfile = null,
  cleanTablePayloadFn = v => v,
  visibleTablesFn = () => [],
  citationReferencesFn = () => [],
  modelClientOverride = null,
  ledgerClientOverride = null,
  providerCapabilitiesOverride = null,
  onAfterModelBeforePersist = null,
  emitEventFn = emitAgentEvent,
} = {}) {
  const generationMode = body.mode === "quick" ? "quick" : "deep";
  const generationProfile = cleanText(body.generationProfile, 80) || (generationMode === "quick" ? "formal_quick_fill" : "single_item_review");
  const applyMode = String(body.applyMode || "overwrite").trim().toLowerCase() || "overwrite";
  if (!["overwrite"].includes(applyMode)) {
    throw Object.assign(new Error("正式填报生成只支持覆盖写入；如需保留原文，请先不要采用候选稿"), { statusCode: 400 });
  }
  const batchMode = body.batchMode === true;
  const referenceMode = String(body.referenceMode || "reference");
  const clientRequestId = cleanText(body.clientRequestId || body.client_request_id, 160);
  const batchId = cleanText(body.batchId || body.batch_id, 160);
  const runId = cleanText(body.runId || body.run_id, 64) || crypto.randomUUID();
  const effectiveIndustry = cleanText(report.industry_name || report.industry_code || body.industry || body.industryName, 160);
  const effectiveBusinessActivities = Array.isArray(report.business_activities)
    ? report.business_activities.map(value => cleanText(value, 240)).filter(Boolean)
    : cleanText(report.business_activities, 1200).split(/[、；;\n]/u).map(value => cleanText(value, 240)).filter(Boolean);

  // companyProfile 不作为企业事实或主体依据，仅由已确认报告主体构造业务画像
  const enterpriseOperatingProfile = [
    `企业名称：${cleanText(report.company_name, 200)}`,
    `行业定位：${effectiveIndustry || "以报告资料为准"}`,
    `主要业务活动：${effectiveBusinessActivities.join("、") || "以报告资料为准"}`,
    `报告组织边界：${cleanText(report.organizational_boundary || report.reporting_boundary, 1000) || "以报告资料为准"}`,
  ].join("\n");

  const fastPlan = buildFastGenerationPlan({
    itemTitle: item.itemTitle,
    guidance: item.guidance,
    tableRows: tableRows.length ? tableRows : (item.tableTemplate || []),
    metricDictionary: Array.isArray(generationRuleContext.metric_dictionary) ? generationRuleContext.metric_dictionary : [],
    industry: effectiveIndustry,
    businessActivities: effectiveBusinessActivities,
    companyProfile: enterpriseOperatingProfile,
  });

  console.info(`[STANDARD_RETRIEVAL] report=${report.id} item=${item.itemId} selected_standards=${(knowledge.selectedStandardIds || []).join(",") || "none"} retrieved_clauses=${(knowledge.clauses || []).length} clause_ids=${(knowledge.clauses || []).map(row => `${row.standard_id}/${row.clause_id}`).join(",") || "none"}`);
  console.info(`[GENERATION_TOKEN_WALL] report=${report.id} item=${item.itemId} type=${fastPlan.type} primary_max_tokens=${fastPlan.maxTokens} single_item_output_token_wall=${fastPlan.outputTokenBudget}`);

  const inputs = storedInputs.map(row => ({ label: row.question_label || row.label, answer: row.answer }));
  const hasMaterial = hasAnyEnterpriseFilingMaterial({
    inputs,
    tableRows,
    existingFacts: knowledge.facts || [],
    evidenceSpans: knowledge.evidence || [],
    reportSources,
  });

  // 前置确定性跳过门禁（零模型调用、零占位）
  const verifier = createDeterministicVerifier({
    item,
    plan: fastPlan,
    companyName: report.company_name,
    reportId: report.id,
    reportYear: report.report_year,
    reportPeriod: report.report_period || report.report_year,
    existingFacts: knowledge.facts || [],
    tableRows,
    evidenceSpans: knowledge.evidence || [],
    inputs,
    reportSources,
  });

  if (!hasMaterial) {
    const preSkip = await verifier({ content: "" });
    if (preSkip.outcome === "skipped") {
      console.info(`[GENERATION_SKIP] report=${report.id} item=${item.itemId} reason=${preSkip.skip.code} single_item_output_token_wall=${fastPlan.outputTokenBudget}`);
      return {
        ok: true,
        skipped: true,
        outcome: "skipped",
        autoAdoptAllowed: false,
        runId,
        draft: null,
        skip: preSkip.skip,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        timing: { generationDurationMs: 0, itemType: fastPlan.type },
      };
    }
  } else if (fastPlan.requiresEnterpriseData) {
    const preCheck = await verifier({ content: "" });
    if (preCheck.outcome === "skipped") {
      console.info(`[GENERATION_SKIP] report=${report.id} item=${item.itemId} reason=${preCheck.skip.code} single_item_output_token_wall=${fastPlan.outputTokenBudget}`);
      return {
        ok: true,
        skipped: true,
        outcome: "skipped",
        autoAdoptAllowed: false,
        runId,
        draft: null,
        skip: preCheck.skip,
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        timing: { generationDurationMs: 0, itemType: fastPlan.type },
      };
    }
  }

  const dependencyHash = dependencySnapshotHash({
    scope: {
      user_id: userId,
      report_id: report.id,
      company_id: report.company_id,
      report_family_id: variantProfile?.report_family_id,
      item_id: item.itemId,
      reporting_period: report.report_period || report.report_year,
      organizational_boundary: report.organizational_boundary,
    },
    contract: { template_id: report.template_id || "chengjian-esg-general", template_version: report.template_version || "v0.2" },
    sources: reportSources,
    facts: knowledge.facts || [],
    evidence: knowledge.evidence || [],
    standards: knowledge.clauses || [],
    industry_references: knowledge.patterns || [],
    inputs,
    table: tableRows,
  });

  const requestFingerprint = crypto.createHash("sha256").update(JSON.stringify({
    report_id: report.id,
    item_id: item.itemId,
    generation_mode: generationMode,
    reference_mode: referenceMode,
    instruction: cleanText(body.instruction, 3000),
    base_filing_revision: baseFilingRevision,
    dependency_snapshot_hash: dependencyHash,
  })).digest("hex");

  const registry = createToolRegistry({ maxOutputChars: 4000, defaultTimeoutMs: 10000 });
  registry.registerAll(createRetrievalTools({
    evidenceSpans: knowledge.evidence || [],
    reportSources,
    standardClauses: knowledge.clauses || [],
    companyFacts: knowledge.facts || [],
    tableRows,
    industryPatterns: knowledge.patterns || [],
    serviceIndustry: Boolean(fastPlan.serviceIndustry),
  }));
  registry.registerAll(createAnalysisTools({
    item,
    existingFacts: knowledge.facts || [],
    tableRows,
    inputs,
    reportSources,
    evidenceSpans: knowledge.evidence || [],
  }));

  const toolDefinitions = registry.getToolDefinitions();
  const initialCtx = buildInitialContext({
    item,
    plan: fastPlan,
    companyProfile: enterpriseOperatingProfile,
    inputs,
    tableRows,
    reportSources,
    evidenceSpans: knowledge.evidence || [],
    standardClauses: knowledge.clauses || [],
    companyFacts: knowledge.facts || [],
    toolDefinitions,
    userInstruction: cleanText(body.instruction, 3000),
  });

  const isMock = process.env.DEMO_MOCK_AI === "1";
  const modelClient = modelClientOverride || (isMock
    ? createDemoMockModelClient({ item, companyName: report.company_name, tableRows, inputs })
    : createLiveModelClient({ userId, actorUserId, taskType: "draft" }));
  const ledgerClient = ledgerClientOverride || (isMock
    ? null
    : createPgLedgerClient({ userId, actorUserId, taskType: "draft" }));
  const providerCapabilities = providerCapabilitiesOverride || (isMock
    ? { supportsIdempotencyLookup: false, nativeTools: true }
    : getProviderCapabilities("draft"));
  const providerMeta = isMock
    ? { sourceType: "system", providerId: "demo-harness-mock", model: "demo-harness-v1" }
    : modelClientOverride
      ? { sourceType: "ai", providerId: "injected-test", model: "injected-model" }
      : (() => {
        const cfg = getProvider("draft");
        return { sourceType: "ai", providerId: cfg.provider.id, model: cfg.model || cfg.provider.model || "configured-model" };
      })();

  const startedAt = Date.now();
  const runResult = await controlPlane.executeRun({
    runId,
    userId,
    actorUserId: actorUserId || userId,
    reportId: report.id,
    companyKey: report.company_key || report.company_id || "",
    itemId: item.itemId,
    clientRequestId,
    batchId,
    idempotencyKey,
    requestFingerprint,
    initialMessages: initialCtx.messages,
    prefixHash: initialCtx.prefixHash,
    toolDefinitions,
    allowedTools: registry.getAllowedToolsMap(),
    modelClient,
    toolExecutor: (name, args, ctx) => registry.execute(name, args, ctx),
    verifier,
    ledgerClient,
    providerCapabilities,
    providerId: providerMeta.providerId,
    modelId: providerMeta.model,
    budgetConfig: {
      maxSteps: 6,
      maxToolRounds: generationMode === "deep" ? 2 : 1,
      maxTokens: 60000,
      maxOutputTokens: Math.max(fastPlan.outputTokenBudget * 2, 4000),
      maxWallTimeMs: generationMode === "deep" ? 90000 : 60000,
      maxRepairRounds: 2,
      perStepMaxTokens: Math.max(fastPlan.maxTokens, 1600),
      perStepTimeoutMs: fastPlan.timeoutMs,
    },
    onAfterModelBeforePersist,
    eventSink: ev => emitEventFn(userId, ev),
  });

  const generationDurationMs = Date.now() - startedAt;

  if (runResult.outcome === "skipped") {
    return {
      ok: true,
      skipped: true,
      outcome: "skipped",
      autoAdoptAllowed: false,
      runId: runResult.runId,
      draft: null,
      skip: runResult.skip || { code: "enterprise_data_required", itemId: item.itemId, message: "缺少企业填报数据，已跳过且不占位。" },
      usage: runResult.usageSummary,
      timing: { generationDurationMs, itemType: fastPlan.type },
    };
  }

  const rawRenderedContent = String(runResult.content || "").trim();
  const renderedGeneratedContent = rawRenderedContent;
  const generatedStructure = runResult.verdict?.tableData
    ? { content: renderedGeneratedContent, tableData: runResult.verdict.tableData, tableCount: runResult.verdict.tableCount || 0 }
    : splitGeneratedDraftStructure(renderedGeneratedContent, { itemId: item.itemId, itemTitle: item.itemTitle });
  const generatedContent = generatedStructure.content;

  const autoAdoptAllowed = Boolean(runResult.autoAdoptAllowed && runResult.outcome === "auto_adopted" && generatedContent);
  const outcome = autoAdoptAllowed ? "auto_adopted" : "conflict_preserved";
  const generationRunId = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  const validationStatus = autoAdoptAllowed ? "passed" : "failed";

  const citationBundle = buildCitationBundle({
    content: generatedContent,
    references: citationReferencesFn(knowledge, reportSources),
    reviewStatus: autoAdoptAllowed ? "ready" : "pending_review",
  });

  const inputContext = {
    generation_profile: generationProfile,
    apply_mode: applyMode,
    reference_mode: referenceMode,
    selected_standard_ids: knowledge.selectedStandardIds || [],
    retrieved_clause_ids: (knowledge.clauses || []).map(c => c.id).filter(Boolean),
    retrieved_clause_keys: (knowledge.clauses || []).map(c => `${c.standard_id}/${c.clause_id}`),
    retrieved_context: retrievalContextSnapshot(knowledge),
    reference_fallback: knowledge?.referenceFallback || null,
    raw_pdf_reference_count: knowledge?.pdfReference?.results?.length || 0,
    harness_run_id: runResult.runId,
    client_request_id: clientRequestId,
    batch_id: batchId,
    verifier_context: {
      item: { itemId: item.itemId, itemTitle: item.itemTitle, guidance: item.guidance },
      companyName: report.company_name || "",
      reportId: report.id || "",
      reportYear: report.report_year || "",
      reportPeriod: report.report_period || report.report_year || "",
      industry: effectiveIndustry,
      businessActivities: effectiveBusinessActivities,
      companyProfile: enterpriseOperatingProfile,
      existingFacts: (knowledge.facts || []).slice(0, 50),
      tableRows: tableRows.slice(0, 50),
      evidenceSpans: (knowledge.evidence || []).slice(0, 30).map(e => ({ id: e.id, excerpt: cleanText(e.excerpt, 600), page_number: e.page_number })),
      inputs: inputs.slice(0, 30),
      reportSources: reportSources.slice(0, 10).map(s => ({ id: s.id, file_name: s.file_name, extracted_text: cleanText(s.extracted_text || s.analysis, 2000) })),
    },
  };

  const outputJson = {
    format: "harness_draft_v1",
    policy_version: FAST_GENERATION_POLICY_VERSION,
    outcome,
    auto_adopt_allowed: autoAdoptAllowed,
    unresolved_reason: runResult.unresolvedReason || null,
    generated_table_data: generatedStructure.tableData ? cleanTablePayloadFn(generatedStructure.tableData) : null,
    generated_table_count: generatedStructure.tableCount,
    citation_bundle: citationBundle,
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO generation_runs (
         id, report_id, item_id, provider_id, model_snapshot, prompt_version, input_context,
         retrieved_record_ids, output_json, output_text, validation_status, publish_status,
         input_tokens, output_tokens, created_by, idempotency_key, request_fingerprint,
         dependency_snapshot_hash, dependency_snapshot_version
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'blocked',$12,$13,$14,$15,$16,$17,$18)`,
      [
        generationRunId,
        report.id,
        item.itemId,
        providerMeta.providerId,
        providerMeta.model,
        process.env.PROMPT_VERSION || "harness-v1",
        inputContext,
        reportSources.map(row => String(row.id)),
        outputJson,
        generatedContent,
        validationStatus,
        runResult.usageSummary?.inputTokens || 0,
        runResult.usageSummary?.outputTokens || 0,
        userId,
        idempotencyKey,
        requestFingerprint,
        dependencyHash,
        DEPENDENCY_SNAPSHOT_VERSION,
      ],
    );

    const issues = Array.isArray(runResult.verdict?.issues) ? runResult.verdict.issues : [];
    for (const issue of issues) {
      await client.query(
        "INSERT INTO validation_results (generation_run_id, check_code, severity, passed, field_path, message, evidence_ids) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [generationRunId, issue.code || "harness_check", issue.severity || "error", false, issue.fieldPath || "content", issue.message || "", []],
      );
    }

    // 三态严格隔离：只有 autoAdoptAllowed === true 且非 batchMode 才直接写入 filing_data 与 report_tables；
    // conflict_preserved 绝不覆盖原正文！
    if (autoAdoptAllowed && !batchMode) {
      const saved = await client.query(
        "UPDATE filing_data SET content = $1, revision = revision + 1, review_status = 'draft', updated_at = NOW() WHERE report_id = $2 AND item_id = $3 AND revision = $4 RETURNING item_id",
        [generatedContent, report.id, item.itemId, baseFilingRevision],
      );
      if (!saved.rows.length) {
        const stale = new Error("当前披露项已发生修改，请重新生成，避免覆盖新内容。");
        stale.statusCode = 409;
        throw stale;
      }
      if (generatedStructure.tableData && visibleTablesFn(generatedStructure.tableData).length) {
        await client.query(
          `INSERT INTO report_tables (report_id, item_id, user_id, table_data) VALUES ($1,$2,$3,$4::jsonb)
           ON CONFLICT (report_id, item_id) DO UPDATE SET table_data = EXCLUDED.table_data, updated_at = NOW()`,
          [report.id, item.itemId, userId, JSON.stringify(cleanTablePayloadFn(generatedStructure.tableData))],
        );
      }
    }

    const draftStatus = !autoAdoptAllowed
      ? "pending_review"
      : (batchMode ? "ready" : "adopted");

    await client.query(
      "INSERT INTO draft_versions (id, report_id, item_id, user_id, content, instruction, source_type, provider_id, model, generation_run_id, base_filing_revision, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [draftId, report.id, item.itemId, userId, generatedContent, cleanText(body.instruction, 2000), providerMeta.sourceType, providerMeta.providerId, providerMeta.model, generationRunId, baseFilingRevision, draftStatus],
    );

    if (autoAdoptAllowed) {
      await client.query(
        "INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'assistant',$4)",
        [report.id, item.itemId, userId, generatedContent],
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  await stepStore.upsertRun({
    runId: runResult.runId,
    finalGenerationRunId: generationRunId,
    outcome,
    status: runResult.status,
  }).catch(() => {});

  return {
    ok: true,
    reused: Boolean(runResult.reused),
    runId: runResult.runId,
    traceId: runResult.traceId,
    clientRequestId,
    batchId,
    outcome,
    autoAdoptAllowed,
    unresolvedReason: outcome === "conflict_preserved" ? (runResult.unresolvedReason || { code: "VERIFICATION_FAILED", summary: "存在未解决的校验或数据冲突，已保留原正文。", issues }) : null,
    content: autoAdoptAllowed ? generatedContent : "",
    draft: {
      id: draftId,
      reportId: report.id,
      itemId: item.itemId,
      content: generatedContent,
      tableData: generatedStructure.tableData,
      tableCount: generatedStructure.tableCount,
      citationBundle,
      status: !autoAdoptAllowed ? "pending_review" : (batchMode ? "ready" : "adopted"),
      validationStatus,
      mode: generationMode,
      generationRunId,
      ...providerMeta,
    },
    usage: runResult.usageSummary,
    timing: {
      generationDurationMs,
      unifiedTextModel: true,
      fastPipelineEnabled: true,
      demoMock: isMock,
      itemType: fastPlan.type,
      repairApplied: Number(runResult.usageSummary?.repairRounds || 0) > 0,
      fallbackApplied: false,
    },
    harness: {
      status: runResult.status,
      outcome,
      steps: runResult.steps?.length || 0,
      repairRounds: runResult.usageSummary?.repairRounds || 0,
      verifierStatus: runResult.verdict?.status || "",
      cacheHitRatio: runResult.usageSummary?.inputTokens > 0
        ? Number(((runResult.usageSummary.cachedTokens || 0) / runResult.usageSummary.inputTokens).toFixed(4))
        : 0,
    },
  };
}

export async function listActiveRunsForUser({ userId, reportId = "", pool = POOL, controlPlane = sharedControlPlane } = {}) {
  const memoryActive = controlPlane.listActiveRuns({ userId, reportId });
  if (memoryActive.length) return memoryActive;
  const result = await pool.query(
    `SELECT id AS run_id, trace_id, report_id, company_key, item_id, client_request_id, batch_id, status, current_step, started_at
       FROM agent_runs
      WHERE user_id = $1
        AND ($2 = '' OR report_id::text = $2)
        AND status IN ('queued', 'running')
      ORDER BY started_at DESC
      LIMIT 50`,
    [userId, String(reportId || "")],
  );
  return result.rows.map(row => ({
    runId: row.run_id,
    traceId: row.trace_id,
    reportId: row.report_id,
    companyKey: row.company_key,
    itemId: row.item_id,
    clientRequestId: row.client_request_id,
    batchId: row.batch_id,
    status: row.status,
    currentStep: Number(row.current_step || 0),
    startedAt: row.started_at,
  }));
}

export async function getRunDetails({ userId, runId, pool = POOL, stepStore = sharedPgStepStore } = {}) {
  const run = await stepStore.getRun(runId);
  if (!run || (userId !== undefined && userId !== null && Number(run.user_id) !== Number(userId))) {
    return null;
  }
  const steps = await stepStore.listSteps(runId);
  return { run, steps };
}

export async function cancelUserRuns({
  userId,
  reportId = "",
  runId = "",
  clientRequestId = "",
  batchId = "",
  pool = POOL,
  controlPlane = sharedControlPlane,
} = {}) {
  const mem = await controlPlane.cancelRuns({ userId, reportId, runId, clientRequestId, batchId });
  const dbUpdated = await pool.query(
    `UPDATE agent_runs
        SET status = 'cancelled', outcome = 'conflict_preserved', error_code = 'RUN_CANCELLED', finished_at = COALESCE(finished_at, NOW()), updated_at = NOW()
      WHERE user_id = $1
        AND ($2 = '' OR report_id::text = $2)
        AND status IN ('queued', 'running')
        AND (
          ($3 <> '' AND id::text = $3)
          OR ($4 <> '' AND client_request_id = $4)
          OR ($5 <> '' AND batch_id = $5)
        )
      RETURNING id`,
    [userId, String(reportId || ""), String(runId || ""), String(clientRequestId || ""), String(batchId || "")],
  );
  const allIds = [...new Set([...mem.cancelledRunIds, ...dbUpdated.rows.map(r => r.id)])];
  return { ok: true, cancelledRunIds: allIds, count: allIds.length };
}
