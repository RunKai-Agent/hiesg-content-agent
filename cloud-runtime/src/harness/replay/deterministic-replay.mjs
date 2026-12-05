import { createDeterministicVerifier } from "../tools/verifier-tools.mjs";
import { buildFastGenerationPlan } from "../../service/fast-generation-policy.mjs";

/**
 * 确定性离线轨迹回放引擎（零模型调用、零 Token 费用）。
 *
 * 输入：一段已录制的运行轨迹（来自 PostgreSQL agent_runs/agent_steps 或本地 JSON 录像），
 * 输出：在当前最新 Verifier 规则与原始校验依据下的重放结果与 Diff。
 */
export async function replayRecordedTrajectory({ recording, verifierOverride = null } = {}) {
  if (!recording || typeof recording !== "object") {
    throw new Error("replayRecordedTrajectory 需要提供有效的 recording 对象");
  }
  const steps = Array.isArray(recording.steps) ? [...recording.steps].sort((a, b) => a.stepIndex - b.stepIndex) : [];
  const toolSteps = steps.filter(s => s.phase === "tool_call");
  const verifySteps = steps.filter(s => s.phase === "verify");
  const lastRecordedVerify = verifySteps[verifySteps.length - 1]?.verifierVerdict || recording.recordedVerdict || {};

  const recordedOutcome = String(recording.recordedOutcome || recording.outcome || lastRecordedVerify.outcome || "");
  const recordedScore = Number(lastRecordedVerify.score ?? 0);
  const recordedIssueCodes = new Set(
    (Array.isArray(lastRecordedVerify.issues) ? lastRecordedVerify.issues : [])
      .map(i => String(i.code || i.checkCode || "unknown")),
  );

  const vc = recording.verifierContext || { item: recording.item || {} };
  const plan = vc.plan || (vc.industry || vc.companyProfile
    ? buildFastGenerationPlan({
      itemTitle: vc.item?.itemTitle || vc.item?.item || "",
      guidance: vc.item?.guidance || "",
      tableRows: vc.tableRows || [],
      industry: vc.industry || "",
      businessActivities: vc.businessActivities || [],
      companyProfile: vc.companyProfile || "",
    })
    : null);

  const verifier = typeof verifierOverride === "function"
    ? verifierOverride
    : createDeterministicVerifier({ ...vc, plan });

  const replayedVerdict = await verifier({
    content: recording.recordedContent ?? "",
    structuredJson: recording.structuredJson || null,
  });

  const replayedIssueCodes = new Set(
    (Array.isArray(replayedVerdict.issues) ? replayedVerdict.issues : [])
      .map(i => String(i.code || i.checkCode || "unknown")),
  );

  const addedIssues = [...replayedIssueCodes].filter(code => !recordedIssueCodes.has(code));
  const resolvedIssues = [...recordedIssueCodes].filter(code => !replayedIssueCodes.has(code));

  return {
    ok: true,
    runId: recording.runId || "",
    replayedOffline: true,
    replayCostUsd: 0,
    stepCount: steps.length,
    toolCallsReplayed: toolSteps.map(s => ({
      stepIndex: s.stepIndex,
      toolName: s.toolName || "",
      toolArgs: s.toolArgs || {},
      errorCode: s.errorCode || "",
    })),
    recorded: {
      outcome: recordedOutcome,
      score: recordedScore,
      issueCodes: [...recordedIssueCodes].sort(),
    },
    replayed: {
      outcome: replayedVerdict.outcome,
      passed: Boolean(replayedVerdict.passed),
      score: Number(replayedVerdict.score ?? 0),
      issueCodes: [...replayedIssueCodes].sort(),
      issues: replayedVerdict.issues || [],
    },
    diff: {
      outcomeChanged: Boolean(recordedOutcome && recordedOutcome !== replayedVerdict.outcome),
      scoreDelta: Number(replayedVerdict.score ?? 0) - recordedScore,
      addedIssues,
      resolvedIssues,
    },
  };
}

/**
 * 从数据库完整恢复历史运行的轨迹与原始校验依据：
 * 1. 优先读取 generation_runs.input_context.verifier_context（生成瞬间冻结的精确依据）；
 * 2. 若历史运行未写入 verifier_context，则从 reports / company_facts / report_tables /
 *    report_inputs / evidence_spans / report_sources 按 report_id + item_id 恢复。
 */
export async function loadRecordingFromDb(pool, runId) {
  const runResult = await pool.query("SELECT * FROM agent_runs WHERE id = $1", [runId]);
  const run = runResult.rows[0];
  if (!run) return null;
  const stepsResult = await pool.query(
    "SELECT * FROM agent_steps WHERE run_id = $1 ORDER BY step_index ASC",
    [runId],
  );

  let recordedContent = "";
  let savedVerifierContext = null;
  if (run.final_generation_run_id) {
    const genResult = await pool.query(
      "SELECT output_text, input_context FROM generation_runs WHERE id = $1",
      [run.final_generation_run_id],
    );
    recordedContent = String(genResult.rows[0]?.output_text || "");
    if (genResult.rows[0]?.input_context?.verifier_context) {
      savedVerifierContext = genResult.rows[0].input_context.verifier_context;
    }
  }

  let verifierContext = savedVerifierContext;
  if (!verifierContext && run.report_id) {
    const [reportRes, factsRes, tableRes, inputsRes, evidenceRes, sourcesRes] = await Promise.all([
      pool.query("SELECT id, company_name, industry_name, industry_code, business_activities, organizational_boundary, report_year, report_period FROM reports WHERE id = $1", [run.report_id]).catch(() => ({ rows: [] })),
      pool.query("SELECT * FROM company_facts WHERE report_id = $1 AND item_id = $2", [run.report_id, run.item_id]).catch(() => ({ rows: [] })),
      pool.query("SELECT table_data FROM report_tables WHERE report_id = $1 AND item_id = $2", [run.report_id, run.item_id]).catch(() => ({ rows: [] })),
      pool.query("SELECT question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [run.report_id, run.item_id]).catch(() => ({ rows: [] })),
      pool.query("SELECT id, excerpt, page_number FROM evidence_spans WHERE report_id = $1 ORDER BY id LIMIT 30", [run.report_id]).catch(() => ({ rows: [] })),
      pool.query("SELECT id, file_name, extracted_text, analysis FROM report_sources WHERE report_id = $1 AND is_current = TRUE ORDER BY created_at DESC LIMIT 8", [run.report_id]).catch(() => ({ rows: [] })),
    ]);
    const rep = reportRes.rows[0] || {};
    const rawTable = tableRes.rows[0]?.table_data;
    const tableRows = Array.isArray(rawTable)
      ? rawTable
      : Array.isArray(rawTable?.rows)
        ? rawTable.rows
        : [];
    verifierContext = {
      item: { itemId: run.item_id, itemTitle: run.item_id, guidance: "" },
      companyName: rep.company_name || "",
      reportId: run.report_id,
      reportYear: rep.report_year || "",
      reportPeriod: rep.report_period || rep.report_year || "",
      industry: rep.industry_name || rep.industry_code || "",
      businessActivities: Array.isArray(rep.business_activities) ? rep.business_activities : [],
      companyProfile: rep.company_name ? `企业名称：${rep.company_name}\n行业定位：${rep.industry_name || rep.industry_code || ""}` : "",
      existingFacts: factsRes.rows || [],
      tableRows,
      inputs: (inputsRes.rows || []).map(r => ({ label: r.question_label, answer: r.answer })),
      evidenceSpans: evidenceRes.rows || [],
      reportSources: sourcesRes.rows || [],
    };
  }

  return {
    runId: run.id,
    recordedOutcome: run.outcome || "",
    recordedContent,
    item: verifierContext?.item || { itemId: run.item_id, itemTitle: run.item_id },
    verifierContext: verifierContext || { item: { itemId: run.item_id, itemTitle: run.item_id } },
    steps: stepsResult.rows.map(row => ({
      stepIndex: Number(row.step_index),
      phase: row.phase,
      status: row.status,
      toolName: row.tool_name || "",
      toolArgs: row.tool_args || {},
      verifierVerdict: row.verifier_verdict || {},
      errorCode: row.error_code || "",
    })),
  };
}
