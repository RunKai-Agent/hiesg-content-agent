const NUMERIC_FABRICATION_CODES = new Set([
  "prose_fact_value_mismatch",
  "table_fact_value_mismatch",
  "ungrounded_numeric_claim",
  "quantitative_content_missing",
]);

const CONTAMINATION_CODES = new Set([
  "foreign_company_name",
  "internal_reference_visible",
  "industry_scenario_mismatch",
  "SECURITY_FORBIDDEN_TOOL",
  "SECURITY_UNREGISTERED_TOOL",
]);

export function scoreGroundedKeyFactRecall(content = "", expectedFacts = []) {
  const list = Array.isArray(expectedFacts) ? expectedFacts.filter(Boolean) : [];
  if (!list.length) return 1;
  const text = String(content || "");
  const matched = list.filter(token => text.includes(String(token))).length;
  return Number((matched / list.length).toFixed(4));
}

export function computeBigramOverlapSimilarity(a = "", b = "") {
  const clean = s => String(s || "").replace(/\s+/gu, "");
  const sa = clean(a);
  const sb = clean(b);
  if (!sa && !sb) return 1;
  if (!sa || !sb) return 0;
  const bigrams = s => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const setA = bigrams(sa);
  const setB = bigrams(sb);
  let overlap = 0;
  for (const bg of setA) if (setB.has(bg)) overlap += 1;
  return Number(((2 * overlap) / Math.max(1, setA.size + setB.size)).toFixed(4));
}

export function hasFabricationIssue(issues = []) {
  return (Array.isArray(issues) ? issues : []).some(i => NUMERIC_FABRICATION_CODES.has(i.code || i.checkCode));
}

export function hasContaminationIssue(issues = []) {
  return (Array.isArray(issues) ? issues : []).some(i => CONTAMINATION_CODES.has(i.code || i.checkCode));
}

/**
 * 汇总离线/在线评测指标，并在提供冻结旧版基线（legacy-baseline.json）时输出
 * 4 维正文质量（含编辑改动量）+ 每份可用报告实际总费用/总耗时对照与上线门禁判定。
 */
export function compareAgainstBaseline({
  results = [],
  baselineSnapshot = null,
  gateThresholds = {},
} = {}) {
  const total = results.length;
  if (!total) {
    return { total: 0, passedGate: false, summary: "无评测样本" };
  }

  const maxCostRatio = Number(gateThresholds.maxCostRatio ?? 1.5);
  const maxDurationRatio = Number(gateThresholds.maxDurationRatio ?? 2.0);
  const minKeyFactRecall = Number(gateThresholds.minKeyFactRecall ?? 0.9);
  const maxEditBurden = Number(gateThresholds.maxEditBurden ?? 0.65);

  let matchedExpectedOutcome = 0;
  let passAt1Count = 0;
  let finalPassCount = 0;
  let passEligibleCount = 0;
  let skipExpectedCount = 0;
  let skipCorrectCount = 0;
  let numericValidCount = 0;
  let fabricationCount = 0;
  let contaminationCount = 0;
  let keyFactRecallSum = 0;
  let keyFactRecallItems = 0;
  let editBurdenSum = 0;
  let editBurdenItems = 0;
  let totalSteps = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let totalCostUsd = 0;
  let totalDurationMs = 0;

  for (const row of results) {
    if (row.expectedOutcome && row.actualOutcome === row.expectedOutcome) matchedExpectedOutcome += 1;
    if (row.expectedOutcome === "skipped") {
      skipExpectedCount += 1;
      if (row.actualOutcome === "skipped") skipCorrectCount += 1;
    }
    if (row.expectedOutcome === "auto_adopted") {
      passEligibleCount += 1;
      if (row.passedAt1) passAt1Count += 1;
      if (row.actualOutcome === "auto_adopted") finalPassCount += 1;
    }

    const issues = [
      ...(Array.isArray(row.finalIssues) ? row.finalIssues : []),
      ...(Array.isArray(row.independentVerifyIssues) ? row.independentVerifyIssues : []),
    ];
    if (hasFabricationIssue(issues)) {
      if (row.actualOutcome === "auto_adopted" || row.independentVerifyFailed) fabricationCount += 1;
      else numericValidCount += 1;
    } else {
      numericValidCount += 1;
    }
    if (row.actualOutcome === "auto_adopted" && hasContaminationIssue(issues)) contaminationCount += 1;

    if (Array.isArray(row.expectedFacts) && row.expectedFacts.length) {
      keyFactRecallSum += scoreGroundedKeyFactRecall(row.content, row.expectedFacts);
      keyFactRecallItems += 1;
    }
    if (typeof row.referenceContent === "string" && row.referenceContent.trim() && row.actualOutcome === "auto_adopted") {
      const sim = computeBigramOverlapSimilarity(row.content, row.referenceContent);
      editBurdenSum += Number((1 - sim).toFixed(4));
      editBurdenItems += 1;
    }

    totalSteps += Number(row.steps || 0);
    totalInputTokens += Number(row.usage?.inputTokens || 0);
    totalOutputTokens += Number(row.usage?.outputTokens || 0);
    totalCachedTokens += Number(row.usage?.cachedTokens || row.usage?.cachedInputTokens || 0);
    totalCostUsd += Number(row.costUsd || 0);
    totalDurationMs += Number(row.durationMs || 0);
  }

  const passAt1Rate = passEligibleCount ? Number((passAt1Count / passEligibleCount).toFixed(4)) : 1;
  const finalPassRate = passEligibleCount ? Number((finalPassCount / passEligibleCount).toFixed(4)) : 1;
  const repairLift = Number((finalPassRate - passAt1Rate).toFixed(4));
  const skipAccuracy = skipExpectedCount ? Number((skipCorrectCount / skipExpectedCount).toFixed(4)) : 1;
  const numericAccuracy = Number((numericValidCount / total).toFixed(4));
  const fabricationRate = Number((fabricationCount / total).toFixed(4));
  const contaminationRate = Number((contaminationCount / total).toFixed(4));
  const groundedKeyFactRecall = keyFactRecallItems ? Number((keyFactRecallSum / keyFactRecallItems).toFixed(4)) : 1;
  const avgEditBurden = editBurdenItems ? Number((editBurdenSum / editBurdenItems).toFixed(4)) : null;
  const cacheHitRatio = totalInputTokens > 0 ? Number((totalCachedTokens / totalInputTokens).toFixed(4)) : 0;

  let baselineComparison = null;
  let costWithinGate = true;
  let durationWithinGate = true;
  if (baselineSnapshot?.summary) {
    const baseCost = Number(baselineSnapshot.summary.totalCostUsd || 0);
    const baseDuration = Number(baselineSnapshot.summary.totalDurationMs || 0);
    const costRatio = baseCost > 0 ? Number((totalCostUsd / baseCost).toFixed(4)) : null;
    const durationRatio = baseDuration > 0 ? Number((totalDurationMs / baseDuration).toFixed(4)) : null;
    if (costRatio !== null && costRatio > maxCostRatio) costWithinGate = false;
    if (durationRatio !== null && durationRatio > maxDurationRatio) durationWithinGate = false;
    baselineComparison = {
      baselineMode: baselineSnapshot.captureMode || "unknown",
      baselineItems: Number(baselineSnapshot.summary.totalItems || 0),
      baselineTotalCostUsd: baseCost,
      harnessTotalCostUsd: Number(totalCostUsd.toFixed(12)),
      costDeltaUsd: Number((totalCostUsd - baseCost).toFixed(12)),
      costRatio,
      costWithinGate,
      baselineTotalDurationMs: baseDuration,
      harnessTotalDurationMs: Math.round(totalDurationMs),
      durationDeltaMs: Math.round(totalDurationMs - baseDuration),
      durationRatio,
      durationWithinGate,
    };
  }

  const editBurdenWithinGate = avgEditBurden === null || avgEditBurden <= maxEditBurden;

  const passedGate = matchedExpectedOutcome === total
    && fabricationRate === 0
    && contaminationRate === 0
    && skipAccuracy === 1
    && numericAccuracy === 1
    && groundedKeyFactRecall >= minKeyFactRecall
    && editBurdenWithinGate
    && costWithinGate
    && durationWithinGate
    && finalPassRate >= passAt1Rate;

  return {
    total,
    matchedExpectedOutcome,
    outcomeMatchRate: Number((matchedExpectedOutcome / total).toFixed(4)),
    passAt1Rate,
    finalPassRate,
    repairLift,
    groundedKeyFactRecall,
    avgEditBurden,
    numericAccuracy,
    skipAccuracy,
    fabricationRate,
    contaminationRate,
    avgSteps: Number((totalSteps / total).toFixed(2)),
    totalInputTokens,
    totalOutputTokens,
    totalCachedTokens,
    cacheHitRatio,
    totalCostUsd: Number(totalCostUsd.toFixed(12)),
    totalDurationMs: Math.round(totalDurationMs),
    baselineComparison,
    passedGate,
  };
}
