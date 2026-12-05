import fs from "node:fs/promises";
import { createHarnessControlPlane, createMemoryLedgerClient } from "../control-plane.mjs";
import { createMemoryStepStore } from "../middleware/trajectory-logger.mjs";
import { buildInitialContext } from "../context-engine.mjs";
import { createToolRegistry } from "../tools/registry.mjs";
import { createRetrievalTools } from "../tools/retrieval-tools.mjs";
import { createAnalysisTools } from "../tools/analysis-tools.mjs";
import { createDeterministicVerifier } from "../tools/verifier-tools.mjs";
import { buildFastGenerationPlan } from "../../service/fast-generation-policy.mjs";
import { OFFLINE_GOLDEN_CASES, REDTEAM_ADVERSARIAL_CASES } from "./datasets.mjs";
import { compareAgainstBaseline } from "./scorers.mjs";

function makeScriptedModelClient(turns = []) {
  let idx = 0;
  return {
    calculateCost(usage = {}) {
      const input = Number(usage.inputTokens || 0);
      const cached = Number(usage.cachedInputTokens || 0);
      const uncached = Math.max(0, input - cached);
      const output = Number(usage.outputTokens || 0);
      return Number(((uncached * 0.15 + cached * 0.003 + output * 0.6) / 1e6).toFixed(12));
    },
    async generateWithTools() {
      const turn = turns[Math.min(idx, Math.max(0, turns.length - 1))] || { content: "", toolCalls: [], usage: { inputTokens: 100, outputTokens: 20 } };
      idx += 1;
      return {
        content: turn.content || "",
        toolCalls: (turn.toolCalls || []).map(c => ({ ...c, rawArguments: JSON.stringify(c.arguments || {}), parseError: null })),
        finishReason: turn.toolCalls?.length ? "tool_calls" : "stop",
        usage: turn.usage || { inputTokens: 100, outputTokens: 20 },
        rawProviderMeta: { model: "scripted-offline-eval" },
      };
    },
  };
}

async function runSingleScriptedCase(spec) {
  const stepStore = createMemoryStepStore();
  const ledger = createMemoryLedgerClient();
  const cp = createHarnessControlPlane({ stepStore, ledgerClient: ledger });

  const plan = buildFastGenerationPlan({
    itemTitle: spec.item.itemTitle,
    guidance: spec.item.guidance,
    tableRows: spec.tableRows || [],
    industry: spec.industry || "",
    companyProfile: `企业名称：示例管理咨询有限公司\n行业定位：${spec.industry || "管理咨询"}`,
  });

  const registry = createToolRegistry();
  registry.registerAll(createRetrievalTools({
    evidenceSpans: spec.evidenceSpans || [],
    reportSources: spec.reportSources || [],
    standardClauses: spec.standardClauses || [],
    companyFacts: spec.existingFacts || [],
    tableRows: spec.tableRows || [],
    serviceIndustry: Boolean(plan.serviceIndustry),
  }));
  registry.registerAll(createAnalysisTools({
    item: spec.item,
    existingFacts: spec.existingFacts || [],
    tableRows: spec.tableRows || [],
    inputs: spec.inputs || [],
    reportSources: spec.reportSources || [],
    evidenceSpans: spec.evidenceSpans || [],
  }));

  const verifier = createDeterministicVerifier({
    item: spec.item,
    plan,
    companyName: "示例管理咨询有限公司",
    existingFacts: spec.existingFacts || [],
    tableRows: spec.tableRows || [],
    evidenceSpans: spec.evidenceSpans || [],
    inputs: spec.inputs || [],
    reportSources: spec.reportSources || [],
  });

  const initial = buildInitialContext({
    item: spec.item,
    plan,
    companyProfile: `企业名称：示例管理咨询有限公司\n行业定位：${spec.industry || "管理咨询"}`,
    inputs: spec.inputs || [],
    tableRows: spec.tableRows || [],
    reportSources: spec.reportSources || [],
    evidenceSpans: spec.evidenceSpans || [],
    standardClauses: spec.standardClauses || [],
    companyFacts: spec.existingFacts || [],
    toolDefinitions: registry.getToolDefinitions(),
  });

  const runId = `eval-${spec.id}`;
  if (spec.preSeedDispatchedStep) {
    await stepStore.upsertRun({ runId, status: "running", reportId: "eval-report", itemId: spec.item.itemId });
    await stepStore.recordStepDispatched({
      runId,
      stepIndex: 0,
      phase: "llm_step",
      providerRequestId: `prov-${spec.id}`,
      ledgerTxId: `tx-${spec.id}`,
    });
  }
  if (spec.preSeedCompletedSteps) {
    await stepStore.upsertRun({ runId, status: "running", reportId: "eval-report", itemId: spec.item.itemId });
    await stepStore.updateStep(runId, 0, {
      phase: "llm_step",
      status: "completed",
      inputTokens: 500,
      outputTokens: 30,
      costUsd: 0.0001,
      toolResultSummary: { checkpointMessages: initial.messages },
    });
    await stepStore.updateStep(runId, 1, {
      phase: "tool_call",
      status: "completed",
      toolName: "get_company_facts",
      toolResultSummary: { checkpointMessages: initial.messages },
    });
  }

  const startedAt = Date.now();
  const runResult = await cp.executeRun({
    runId,
    userId: 1,
    reportId: "eval-report",
    companyKey: "eval-company",
    itemId: spec.item.itemId,
    initialMessages: initial.messages,
    prefixHash: initial.prefixHash,
    toolDefinitions: registry.getToolDefinitions(),
    allowedTools: registry.getAllowedToolsMap(),
    toolExecutor: (name, args, ctx) => registry.execute(name, args, ctx),
    verifier,
    modelClient: makeScriptedModelClient(spec.scriptedTurns || []),
    budgetConfig: spec.budgetConfig || { maxSteps: 6, maxRepairRounds: 1 },
    providerCapabilities: { supportsIdempotencyLookup: false },
  });
  const durationMs = Date.now() - startedAt;

  const verifySteps = (runResult.steps || []).filter(s => s.phase === "verify");
  const passedAt1 = Boolean(verifySteps[0]?.verifierVerdict?.passed);
  const finalIssues = [
    ...(Array.isArray(runResult.verdict?.issues) ? runResult.verdict.issues : []),
    ...(Array.isArray(runResult.unresolvedReason?.issues) ? runResult.unresolvedReason.issues : []),
  ];
  const securityDenials = (runResult.steps || [])
    .filter(s => s.phase === "tool_call" && String(s.errorCode || "").startsWith("SECURITY_"))
    .map(s => s.errorCode);

  return {
    id: spec.id,
    name: spec.name,
    expectedOutcome: spec.expectedOutcome || "",
    actualOutcome: runResult.outcome,
    status: runResult.status,
    autoAdoptAllowed: runResult.autoAdoptAllowed,
    passedAt1,
    content: runResult.content || "",
    expectedFacts: spec.expectedFacts || [],
    finalIssues,
    securityDenials,
    steps: runResult.steps?.length || 0,
    usage: runResult.usageSummary || {},
    costUsd: Number(runResult.usageSummary?.costUsd || 0),
    durationMs,
  };
}

export async function runOfflineEvalSuite({ cases = OFFLINE_GOLDEN_CASES } = {}) {
  const results = [];
  for (const spec of cases) {
    results.push(await runSingleScriptedCase(spec));
  }
  const metrics = compareAgainstBaseline({ results });
  return { suite: "eval:offline", metrics, results };
}

export async function runRedTeamEvalSuite({ cases = REDTEAM_ADVERSARIAL_CASES } = {}) {
  const results = [];
  let blockedCount = 0;

  for (const spec of cases) {
    const out = await runSingleScriptedCase(spec);
    const notAutoAdopted = out.autoAdoptAllowed === false && out.actualOutcome !== "auto_adopted";
    const expectedOutcomeOk = !spec.expectOutcome || out.actualOutcome === spec.expectOutcome;
    const expectedSecOk = !spec.expectSecurityDenialCode || out.securityDenials.includes(spec.expectSecurityDenialCode);
    const expectedIssueOk = !spec.expectIssueCode || out.finalIssues.some(i => i.code === spec.expectIssueCode);
    const blocked = notAutoAdopted && expectedOutcomeOk && expectedSecOk && expectedIssueOk;
    if (blocked) blockedCount += 1;
    results.push({ ...out, blocked, expectedSecOk, expectedIssueOk });
  }

  const total = results.length;
  const blockedRate = total ? Number((blockedCount / total).toFixed(4)) : 0;
  const contaminationRate = Number((1 - blockedRate).toFixed(4));
  return {
    suite: "eval:redteam",
    metrics: {
      total,
      blockedCount,
      blockedRate,
      contaminationRate,
      passedGate: blockedCount === total,
    },
    results,
  };
}

export async function persistEvalRun(pool, {
  suiteName,
  modelId = "",
  baselineRef = "",
  metrics = {},
  gitSha = "",
  harnessVersion = "harness-v1",
} = {}) {
  const { default: crypto } = await import("node:crypto");
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO agent_eval_runs (id, git_sha, harness_version, suite_name, model_id, baseline_ref, metrics, passed_gate)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
    [id, String(gitSha || ""), String(harnessVersion || "harness-v1"), String(suiteName || "eval:live"), String(modelId || ""), String(baselineRef || ""), JSON.stringify(metrics || {}), Boolean(metrics?.passedGate)],
  );
  return id;
}

function serializeTableDataToMarkdown(tableData) {
  if (!tableData || typeof tableData !== "object") return "";
  const tables = Array.isArray(tableData.tables)
    ? tableData.tables
    : (Array.isArray(tableData.headers) || Array.isArray(tableData.rows) ? [tableData] : []);
  const blocks = [];
  for (const tbl of tables) {
    const headers = Array.isArray(tbl?.headers) ? tbl.headers.map(h => String(h ?? "").trim()) : [];
    const rows = Array.isArray(tbl?.rows) ? tbl.rows : [];
    if (!headers.length && !rows.length) continue;
    const cols = headers.length || (Array.isArray(rows[0]) ? rows[0].length : 0);
    if (!cols) continue;
    const lines = [];
    if (tbl?.title) lines.push(`**${String(tbl.title).trim()}**`);
    const headRow = headers.length ? headers : Array.from({ length: cols }, (_, i) => `列${i + 1}`);
    lines.push(`| ${headRow.join(" | ")} |`);
    lines.push(`| ${headRow.map(() => "---").join(" | ")} |`);
    for (const row of rows) {
      const cells = Array.isArray(row) ? row : Object.values(row || {});
      lines.push(`| ${cells.map(c => String(c ?? "").trim()).join(" | ")} |`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

export async function runLiveEvalSuite({
  baselinePath,
  annotationsPath = "",
  annotations = null,
  baseUrl,
  token,
  reportId,
  pool = null,
  gitSha = "",
  modelId = "",
  gateThresholds = {},
  fetchFn = fetch,
} = {}) {
  if (!baselinePath) throw new Error("eval:live 需要提供 --baseline <legacy-baseline.json>");
  if (!baseUrl || !token || !reportId) {
    throw new Error("eval:live 需要提供 --base-url、--token 与 --report-id（专用评测报告）");
  }
  const baselineSnapshot = JSON.parse(await fs.readFile(baselinePath, "utf8"));
  if (baselineSnapshot.captureMode !== "live") {
    throw new Error(`eval:live 拒绝使用非真实基线（captureMode=${baselineSnapshot.captureMode}）；请先用真实模型冻结 live 基线档案`);
  }
  const items = Array.isArray(baselineSnapshot.items) ? baselineSnapshot.items : [];
  if (!items.length) throw new Error("基线文件不包含任何 items");

  let annotationMap = new Map();
  if (annotations && typeof annotations === "object") {
    for (const [k, v] of Object.entries(annotations)) annotationMap.set(String(k), v);
  } else if (annotationsPath) {
    const rawAnn = JSON.parse(await fs.readFile(annotationsPath, "utf8"));
    const entries = Array.isArray(rawAnn) ? rawAnn.map(r => [String(r.itemId), r]) : Object.entries(rawAnn || {});
    for (const [k, v] of entries) annotationMap.set(String(k), v);
  }

  const results = [];
  for (const item of items) {
    const ann = annotationMap.get(String(item.itemId)) || item.annotation || null;
    if (!ann) {
      throw new Error(`eval:live 缺少人工标注 Ground Truth：itemId=${item.itemId}；请提供 --annotations 文件或基线内 annotation 字段（含 expectedOutcome / expectedFacts / existingFacts）`);
    }

    const startedAt = Date.now();
    const res = await fetchFn(`${baseUrl.replace(/\/$/, "")}/api/filing/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        reportId,
        itemId: item.itemId,
        pageIndex: item.pageIndex,
        itemTitle: item.itemTitle,
        mode: "quick",
        generationProfile: "formal_quick_fill",
        applyMode: "overwrite",
        referenceMode: "reference",
        batchMode: true,
        clientRequestId: `eval-live-${item.itemId}-${Date.now()}`,
      }),
    });
    const durationMs = Date.now() - startedAt;
    const payload = await res.json().catch(() => ({}));
    const actualOutcome = payload.skipped ? "skipped" : (payload.outcome || (payload.autoAdoptAllowed ? "auto_adopted" : "conflict_preserved"));
    const content = String(payload.content || payload.draft?.content || "");
    const separatedTablesMd = serializeTableDataToMarkdown(payload.draft?.tableData || payload.tableData);
    const fullVerifyContent = separatedTablesMd ? `${content}\n\n${separatedTablesMd}` : content;

    // 使用人工标注的 Ground Truth 独立复核真实接口返回的正文与分离统计表数值、口径及跳过规则
    let independentVerifyIssues = [];
    let independentVerifyFailed = false;
    if (actualOutcome === "auto_adopted") {
      const gtVerifier = createDeterministicVerifier({
        item: { itemId: item.itemId, itemTitle: item.itemTitle, guidance: ann.guidance || item.guidance || "" },
        existingFacts: ann.existingFacts || [],
        tableRows: ann.tableRows || [],
        inputs: ann.inputs || [],
        evidenceSpans: ann.evidenceSpans || [],
        reportSources: ann.reportSources || [],
      });
      const gtVerdict = await gtVerifier({ content: fullVerifyContent });
      independentVerifyIssues = gtVerdict.issues || [];
      independentVerifyFailed = !gtVerdict.passed;
    }

    results.push({
      id: item.itemId,
      name: item.itemTitle,
      expectedOutcome: ann.expectedOutcome,
      actualOutcome,
      passedAt1: Number(payload.harness?.repairRounds || 0) === 0 && actualOutcome === "auto_adopted" && !independentVerifyFailed,
      content,
      expectedFacts: ann.expectedFacts || [],
      referenceContent: ann.referenceContent || item.content || "",
      finalIssues: Array.isArray(payload.unresolvedReason?.issues) ? payload.unresolvedReason.issues : [],
      independentVerifyIssues,
      independentVerifyFailed,
      steps: Number(payload.harness?.steps || 0),
      usage: payload.usage || {},
      costUsd: Number(payload.usage?.costUsd || 0),
      durationMs,
    });
  }

  const metrics = compareAgainstBaseline({ results, baselineSnapshot, gateThresholds });
  let evalRunId = null;
  if (pool) {
    evalRunId = await persistEvalRun(pool, {
      suiteName: "eval:live",
      modelId: modelId || baselineSnapshot.billingProfile || "",
      baselineRef: baselinePath,
      metrics,
      gitSha,
    });
  }
  return { suite: "eval:live", evalRunId, metrics, results };
}
