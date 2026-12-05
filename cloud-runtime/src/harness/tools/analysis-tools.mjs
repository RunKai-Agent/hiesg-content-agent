import { detectFactConflicts } from "../../service/fact-conflict.mjs";
import { assessEnterpriseDataAvailability } from "../../service/fast-generation-policy.mjs";

export function detectInternalAndCrossFactConflicts({ existingFacts = [], tableRows = [], candidateFacts = [] } = {}) {
  const normalizedTableFacts = (Array.isArray(tableRows) ? tableRows : [])
    .filter(row => row && (row.metric || row.metric_code) && row.value !== undefined && String(row.value).trim() !== "")
    .map(row => ({
      item_id: row.item_id || row.itemId || "",
      metric_code: row.metric_code || row.metricCode || row.metric || "",
      metric_name: row.metric || row.metric_name || "",
      value_text: String(row.value ?? "").trim(),
      unit: String(row.unit ?? "").trim(),
      boundary: String(row.boundary ?? row.scope ?? "").trim(),
      period_start: String(row.period_start ?? row.period ?? "").trim(),
      period_end: String(row.period_end ?? "").trim(),
      source_locator: "report_tables",
    }));

  const crossCheck = detectFactConflicts({
    existingFacts,
    incomingFacts: [...normalizedTableFacts, ...(Array.isArray(candidateFacts) ? candidateFacts : [])],
  });

  // 同时检测 existingFacts 内部同口径不同数值的冲突
  const internalConflicts = [];
  const seen = [];
  for (const fact of Array.isArray(existingFacts) ? existingFacts : []) {
    if (seen.length) {
      const probe = detectFactConflicts({ existingFacts: seen, incomingFacts: [fact] });
      if (probe.conflicts.length) internalConflicts.push(...probe.conflicts);
    }
    seen.push(fact);
  }

  const allConflicts = [...crossCheck.conflicts, ...internalConflicts];
  return {
    hasConflicts: allConflicts.length > 0,
    conflictCount: allConflicts.length,
    conflicts: allConflicts,
    duplicates: crossCheck.duplicates,
  };
}

export function createAnalysisTools({
  item = {},
  existingFacts = [],
  tableRows = [],
  inputs = [],
  reportSources = [],
  evidenceSpans = [],
} = {}) {
  return [
    {
      name: "check_fact_conflicts",
      description: "检测企业事实库、当前填报数据表及候选数值之间是否存在同指标同口径的数值冲突。",
      tier: "analyze",
      trustLevel: "trusted_verifier",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          candidateFacts: {
            type: "array",
            description: "可选，待核验的候选事实数组",
          },
        },
      },
      async handler({ candidateFacts = [] } = {}) {
        return detectInternalAndCrossFactConflicts({ existingFacts, tableRows, candidateFacts });
      },
    },
    {
      name: "check_data_availability",
      description: "检查当前披露项在企业资料、填报输入、事实库和数据表中是否具备带单位的企业定量数据。",
      tier: "analyze",
      trustLevel: "trusted_verifier",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          extraQuery: { type: "string", maxLength: 200, description: "可选补充关键词" },
        },
      },
      async handler({ extraQuery = "" } = {}) {
        const factsText = (Array.isArray(existingFacts) ? existingFacts : [])
          .map(f => `${f.metric_name || f.metric_code || ""} ${f.value_numeric ?? f.value_text ?? ""} ${f.unit || ""}`)
          .join("\n");
        const evidenceText = (Array.isArray(evidenceSpans) ? evidenceSpans : []).map(e => e.excerpt || "").join("\n");
        const sourceText = (Array.isArray(reportSources) ? reportSources : []).map(s => s.extracted_text || s.analysis || "").join("\n");
        return assessEnterpriseDataAvailability({
          itemTitle: `${item.itemTitle || item.item || ""} ${extraQuery}`.trim(),
          guidance: item.guidance || "",
          inputs,
          tableRows,
          facts: factsText,
          evidence: evidenceText,
          reportSources: sourceText,
        });
      },
    },
  ];
}
