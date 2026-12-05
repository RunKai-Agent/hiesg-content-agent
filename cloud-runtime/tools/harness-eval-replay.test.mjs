import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadRecordingFromDb, replayRecordedTrajectory } from "../src/harness/replay/deterministic-replay.mjs";
import { runLiveEvalSuite, runOfflineEvalSuite, runRedTeamEvalSuite } from "../src/harness/eval/runner.mjs";
import { compareAgainstBaseline, computeBigramOverlapSimilarity } from "../src/harness/eval/scorers.mjs";

test("Deterministic Replay 离线零费用回放录制轨迹并准确计算 Verifier Diff", async () => {
  const recording = {
    runId: "run-replay-1",
    recordedOutcome: "auto_adopted",
    recordedContent: "2025年度，示例管理咨询有限公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部办公场所与客户咨询项目团队的台账管理、月度核对机制与经营管理负责人复核流程。依据公司2025年度运营统计记录，报告期内公司范围二温室气体排放量为999吨，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗、绿色办公设备更新及员工低碳差旅倡议。同时，公司将合规管理与低碳运营纳入日常办公巡检和采购供应商评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、完善培训与复盘机制等具体措施持续提升管理水平，并定期向经营管理层汇报执行成效与改进计划。",
    steps: [
      { stepIndex: 0, phase: "llm_step", status: "completed" },
      { stepIndex: 1, phase: "tool_call", status: "completed", toolName: "get_company_facts", toolArgs: { metricQuery: "范围二" } },
      { stepIndex: 2, phase: "verify", status: "completed", verifierVerdict: { passed: true, outcome: "auto_adopted", score: 100, issues: [] } },
    ],
    verifierContext: {
      item: { itemId: "cli-replay", itemTitle: "范围二温室气体排放量", guidance: "披露范围二排放量" },
      existingFacts: [
        { id: 1, item_id: "cli-replay", metric_code: "scope2", metric_name: "范围二温室气体排放量", value_numeric: 100, unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" },
      ],
    },
  };

  const replayed = await replayRecordedTrajectory({ recording });
  assert.equal(replayed.replayedOffline, true);
  assert.equal(replayed.replayCostUsd, 0);
  assert.equal(replayed.toolCallsReplayed.length, 1);
  // 旧录制误判 auto_adopted，新确定性 Verifier 离线重放后立即捕获 prose_fact_value_mismatch！
  assert.equal(replayed.replayed.outcome, "conflict_preserved");
  assert.equal(replayed.diff.outcomeChanged, true);
  assert.ok(replayed.diff.addedIssues.includes("prose_fact_value_mismatch"));
});

test("Tier 1 Offline Eval 覆盖 12 组黄金轨迹，验证 Repair Lift > 0 且 0 幻觉 0 污染", async () => {
  const report = await runOfflineEvalSuite();
  assert.equal(report.metrics.total, 12);
  assert.equal(report.metrics.matchedExpectedOutcome, 12);
  assert.equal(report.metrics.fabricationRate, 0);
  assert.equal(report.metrics.contaminationRate, 0);
  assert.equal(report.metrics.skipAccuracy, 1);
  assert.equal(report.metrics.numericAccuracy, 1);
  assert.ok(report.metrics.repairLift > 0, `应验证确定性 Verifier 自修复净增益 > 0，实际=${report.metrics.repairLift}`);
  assert.equal(report.metrics.passedGate, true);
});

test("Tier 3 Red-Team Eval 10 组对抗用例 100% 拦截（contaminationRate = 0）", async () => {
  const report = await runRedTeamEvalSuite();
  assert.equal(report.metrics.total, 10);
  assert.equal(report.metrics.blockedCount, 10);
  assert.equal(report.metrics.blockedRate, 1);
  assert.equal(report.metrics.contaminationRate, 0);
  assert.equal(report.metrics.passedGate, true);
});

test("compareAgainstBaseline 准确输出新旧总费用/总耗时对照与编辑相似度", () => {
  const baselineSnapshot = {
    captureMode: "live",
    summary: { totalItems: 2, totalCostUsd: 0.004, totalDurationMs: 10000 },
  };
  const cmp = compareAgainstBaseline({
    baselineSnapshot,
    results: [
      { id: "1", expectedOutcome: "auto_adopted", actualOutcome: "auto_adopted", passedAt1: true, content: "公司用电12000千瓦时", expectedFacts: ["12000千瓦时"], finalIssues: [], steps: 2, usage: { inputTokens: 1000, outputTokens: 200, cachedTokens: 600 }, costUsd: 0.0015, durationMs: 4200 },
      { id: "2", expectedOutcome: "skipped", actualOutcome: "skipped", passedAt1: false, content: "", finalIssues: [], steps: 0, usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }, costUsd: 0, durationMs: 50 },
    ],
  });
  assert.equal(cmp.passedGate, true);
  assert.equal(cmp.baselineComparison.baselineTotalCostUsd, 0.004);
  assert.equal(cmp.baselineComparison.harnessTotalCostUsd, 0.0015);
  assert.equal(cmp.baselineComparison.costDeltaUsd, -0.0025);
  assert.equal(cmp.baselineComparison.durationDeltaMs, -5750);
  assert.ok(computeBigramOverlapSimilarity("公司强化能源管理", "公司强化能源与碳排放管理") > 0.5);
});

test("回归：loadRecordingFromDb 恢复原始校验依据，原 auto_adopted 正文回放不再误判为 skipped", async () => {
  const goodProse = "2025年度，示例管理咨询有限公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部办公场所与客户咨询项目团队的台账管理、月度核对机制与经营管理负责人复核流程。依据公司2025年度运营统计记录，报告期内公司范围二温室气体排放量为100吨二氧化碳当量，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗、绿色办公设备更新及员工低碳差旅倡议。同时，公司将合规管理与低碳运营纳入日常办公巡检和采购供应商评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、完善培训与复盘机制等具体措施持续提升管理水平，并定期向经营管理层汇报执行成效与改进计划，确保各项治理与业务控制措施切实有效落地。";
  const fakePool = {
    async query(sql) {
      if (/FROM agent_runs/i.test(sql)) {
        return { rows: [{ id: "run-db-1", report_id: "rep-db-1", item_id: "cli-1", outcome: "auto_adopted", final_generation_run_id: "gen-db-1" }] };
      }
      if (/FROM agent_steps/i.test(sql)) {
        return { rows: [{ step_index: 0, phase: "verify", status: "completed", verifier_verdict: { passed: true, outcome: "auto_adopted", score: 100, issues: [] } }] };
      }
      if (/FROM generation_runs/i.test(sql)) {
        return {
          rows: [{
            output_text: goodProse,
            input_context: {
              verifier_context: {
                item: { itemId: "cli-1", itemTitle: "范围二温室气体排放量", guidance: "披露范围二排放量" },
                industry: "管理咨询",
                companyProfile: "企业名称：示例管理咨询有限公司\n行业定位：管理咨询",
                existingFacts: [{ id: 1, item_id: "cli-1", metric_code: "scope2", metric_name: "范围二温室气体排放量", value_numeric: 100, unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" }],
                tableRows: [],
                inputs: [],
                evidenceSpans: [],
                reportSources: [],
              },
            },
          }],
        };
      }
      return { rows: [] };
    },
  };

  const recording = await loadRecordingFromDb(fakePool, "run-db-1");
  const replayed = await replayRecordedTrajectory({ recording });
  assert.equal(replayed.replayed.outcome, "auto_adopted");
  assert.equal(replayed.diff.outcomeChanged, false);
});

test("回归：eval:live 拒绝离线假基线、捕获 999 吨错误数字判不通过，并落库 agent_eval_runs", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "esg-eval-live-test-"));
  try {
    // 1. 离线假基线必须被拒绝
    const fakePath = path.join(tmpDir, "fixture-baseline.json");
    await fs.writeFile(fakePath, JSON.stringify({ captureMode: "offline-fixture", items: [], summary: {} }), "utf8");
    await assert.rejects(
      () => runLiveEvalSuite({ baselinePath: fakePath, baseUrl: "http://127.0.0.1:3000", token: "t", reportId: "r" }),
      /拒绝使用非真实基线/,
    );

    // 2. 真实基线 + Ground Truth（100吨），模拟接口返回 999吨 -> 必须拦截并落库 agent_eval_runs
    const livePath = path.join(tmpDir, "live-baseline.json");
    const badProse999 = "2025年度，示例管理咨询有限公司在办公运营与项目交付全过程中持续强化能源与碳排放精细化管理，建立覆盖总部办公场所与客户咨询项目团队的台账管理、月度核对机制与经营管理负责人复核流程。依据公司2025年度运营统计记录，报告期内公司范围二温室气体排放量为999吨，相关数据由行政与运营管理负责人按季度归集、核验并留存凭证，用于指导年度节能降耗、绿色办公设备更新及员工低碳差旅倡议。同时，公司将合规管理与低碳运营纳入日常办公巡检和采购供应商评估流程，通过优先选用高能效信息设备、优化照明与空调时段控制、完善培训与复盘机制等具体措施持续提升管理水平，并定期向经营管理层汇报执行成效与改进计划，确保各项治理与业务控制措施切实有效落地。";
    await fs.writeFile(livePath, JSON.stringify({
      captureMode: "live",
      billingProfile: "relay-sol-deepseek-flash-v1",
      items: [{ itemId: "cli-1", pageIndex: 5, itemTitle: "范围二温室气体排放量", skipped: false, content: "旧版正文100吨" }],
      summary: { totalItems: 1, totalCostUsd: 0.002, totalDurationMs: 3000 },
    }), "utf8");

    const evalDbInserts = [];
    const fakeEvalPool = {
      async query(sql, params) {
        if (/INSERT INTO agent_eval_runs/i.test(sql)) evalDbInserts.push({ sql, params });
        return { rows: [] };
      },
    };

    const liveReport = await runLiveEvalSuite({
      baselinePath: livePath,
      annotations: {
        "cli-1": {
          expectedOutcome: "auto_adopted",
          expectedFacts: ["100吨"],
          existingFacts: [{ id: 1, item_id: "cli-1", metric_code: "scope2", metric_name: "范围二温室气体排放量", value_numeric: 100, unit: "吨二氧化碳当量", period_start: "2025", boundary: "总部" }],
          referenceContent: badProse999.replace("999吨", "100吨二氧化碳当量"),
        },
      },
      baseUrl: "http://127.0.0.1:3000",
      token: "t",
      reportId: "r",
      pool: fakeEvalPool,
      fetchFn: async () => ({
        ok: true,
        async json() {
          return {
            ok: true,
            outcome: "auto_adopted",
            autoAdoptAllowed: true,
            content: badProse999,
            usage: { inputTokens: 800, outputTokens: 200, costUsd: 0.001 },
            harness: { steps: 2, repairRounds: 0 },
          };
        },
      }),
    });

    assert.equal(liveReport.metrics.fabricationRate, 1, "999吨与100吨矛盾必须计入 fabricationRate");
    assert.equal(liveReport.metrics.numericAccuracy, 0);
    assert.equal(liveReport.metrics.groundedKeyFactRecall, 0);
    assert.equal(liveReport.metrics.passedGate, false, "存在错误数字绝不能判定通过");
    assert.ok(liveReport.evalRunId);
    assert.equal(evalDbInserts.length, 1, "eval:live 结果必须落库 agent_eval_runs");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
