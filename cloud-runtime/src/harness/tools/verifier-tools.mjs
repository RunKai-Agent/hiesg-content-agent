import {
  assessEnterpriseDataAvailability,
  assessGeneratedDraft,
  buildFastGenerationPlan,
  formatReviewDraft,
} from "../../service/fast-generation-policy.mjs";
import { splitGeneratedDraftStructure } from "../../service/generated-draft-structure.mjs";
import { cleanReaderDraftContent } from "../../service/reader-draft-cleaner.mjs";
import { normalizeUnit, unitCategory, validateSemanticQuality } from "../../service/semantic-quality.mjs";
import { detectInternalAndCrossFactConflicts } from "./analysis-tools.mjs";

const VALUE_WITH_UNIT_RE = /(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|％|吨二氧化碳当量|tCO2e|CO2e|吨标煤|吨|千克|公斤|kg|克|兆瓦时|MWh|千瓦时|kWh|度|立方米|m3|平方米|m2|万元|亿元|元|人次|人|小时|天|次|项|件|个|家|户|辆|台|套|公里|千米)/giu;

function parseNum(raw) {
  const num = Number(String(raw ?? "").replace(/,/gu, "").trim());
  return Number.isFinite(num) ? num : null;
}

function unitsCompatible(unitA, unitB) {
  const a = normalizeUnit(unitA);
  const b = normalizeUnit(unitB);
  if (!a || !b) return true;
  if (a === b) return true;
  const catA = unitCategory(a);
  const catB = unitCategory(b);
  if (catA !== "unknown" && catA === catB) return true;
  // 中文碳排放正文常将“吨二氧化碳当量”简称为“吨”
  if ((a === "t" && b === "tco2e") || (a === "tco2e" && b === "t")) return true;
  return false;
}

function extractNumericMentions(text) {
  const source = String(text ?? "");
  const mentions = [];
  for (const match of source.matchAll(VALUE_WITH_UNIT_RE)) {
    const value = parseNum(match[1]);
    if (value === null) continue;
    mentions.push({
      raw: match[0],
      value,
      unit: match[2],
      normalizedUnit: normalizeUnit(match[2]),
      index: match.index ?? 0,
    });
  }
  return mentions;
}

function extractMetricTokens(fact) {
  const raw = `${fact.metric_name || fact.metric || ""} ${fact.metric_code || ""}`.trim();
  const cleaned = raw
    .replace(/公司|相关|指标|统计|数据|数量|总量|情况/gu, "")
    .replace(/[^\p{Script=Han}a-z0-9]+/giu, " ")
    .trim();
  const tokens = new Set();
  for (const part of cleaned.split(/\s+/u).filter(Boolean)) {
    if (part.length >= 2) tokens.add(part.toLowerCase());
    if (part.length >= 4) {
      for (let i = 0; i <= part.length - 2 && tokens.size < 16; i += 1) {
        tokens.add(part.slice(i, i + 2).toLowerCase());
      }
    }
  }
  return [...tokens];
}

export function hasAnyEnterpriseFilingMaterial({
  inputs = [],
  tableRows = [],
  existingFacts = [],
  evidenceSpans = [],
  reportSources = [],
} = {}) {
  if (Array.isArray(inputs) && inputs.some(row => String(row?.answer ?? row?.value ?? "").trim().length > 0)) return true;
  if (Array.isArray(tableRows) && tableRows.some(row => String(row?.value ?? "").trim().length > 0)) return true;
  if (Array.isArray(existingFacts) && existingFacts.length > 0) return true;
  if (Array.isArray(evidenceSpans) && evidenceSpans.some(span => String(span?.excerpt ?? "").trim().length > 0)) return true;
  if (Array.isArray(reportSources) && reportSources.some(src => String(src?.extracted_text ?? src?.analysis ?? "").trim().length > 0)) return true;
  return false;
}

function buildAuthoritativeFacts(existingFacts = [], tableRows = []) {
  const combined = [];
  for (const fact of Array.isArray(existingFacts) ? existingFacts : []) {
    const value = parseNum(fact.value_numeric ?? fact.value_text ?? fact.value);
    if (value === null) continue;
    combined.push({
      metricName: String(fact.metric_name || fact.metric_code || "").trim(),
      metricCode: String(fact.metric_code || "").trim(),
      value,
      unit: String(fact.unit || "").trim(),
      tokens: extractMetricTokens(fact),
    });
  }
  for (const row of Array.isArray(tableRows) ? tableRows : []) {
    const value = parseNum(row?.value);
    if (value === null) continue;
    combined.push({
      metricName: String(row.metric || row.metric_name || row.metric_code || "").trim(),
      metricCode: String(row.metric_code || "").trim(),
      value,
      unit: String(row.unit || "").trim(),
      tokens: extractMetricTokens(row),
    });
  }
  return combined;
}

function collectGroundedNumbers({ authoritativeFacts = [], inputs = [], evidenceSpans = [], reportSources = [] } = {}) {
  const grounded = new Set();
  for (const fact of authoritativeFacts) grounded.add(fact.value);
  const rawSources = [
    ...(Array.isArray(inputs) ? inputs.map(row => `${row?.answer ?? ""} ${row?.value ?? ""}`) : []),
    ...(Array.isArray(evidenceSpans) ? evidenceSpans.map(s => s?.excerpt ?? "") : []),
    ...(Array.isArray(reportSources) ? reportSources.map(s => `${s?.extracted_text ?? ""}\n${s?.analysis ?? ""}`) : []),
  ];
  for (const text of rawSources) {
    for (const match of String(text || "").matchAll(/-?\d+(?:,\d{3})*(?:\.\d+)?/gu)) {
      const n = parseNum(match[0]);
      if (n !== null) grounded.add(n);
    }
  }
  return grounded;
}

function verifyProseAndTableNumbers({ cleanedProse, tableData, authoritativeFacts, groundedNumbers }) {
  const issues = [];
  const sentences = String(cleanedProse || "").split(/[。；;\n]+/u).map(s => s.trim()).filter(Boolean);

  // 1. 核对正文句子中的数值是否与已知企业事实矛盾或无依据编造
  for (const sentence of sentences) {
    const mentions = extractNumericMentions(sentence);
    if (!mentions.length) continue;
    const lowerSentence = sentence.toLowerCase();

    for (const mention of mentions) {
      // 1a. 与同指标权威企业事实比对
      const matchedFacts = authoritativeFacts.filter(fact =>
        fact.tokens.length > 0
        && fact.tokens.some(token => lowerSentence.includes(token))
        && unitsCompatible(mention.unit, fact.unit),
      );
      if (matchedFacts.length > 0 && !matchedFacts.some(fact => Math.abs(fact.value - mention.value) < 1e-9)) {
        const expected = matchedFacts.map(f => `${f.metricName || f.metricCode}=${f.value}${f.unit}`).join(" / ");
        issues.push({
          code: "prose_fact_value_mismatch",
          severity: "error",
          fieldPath: "content",
          message: `正文数值“${mention.raw}”与已核对企业事实（${expected}）不一致，禁止自动写入。`,
          suggestedTool: "get_company_facts / check_fact_conflicts",
        });
        continue;
      }

      // 1b. 若存在企业事实/证据基线，正文带单位数值必须能在企业资料中找到依据
      if (groundedNumbers.size > 0 && !groundedNumbers.has(mention.value)) {
        issues.push({
          code: "ungrounded_numeric_claim",
          severity: "error",
          fieldPath: "content",
          message: `正文出现未在企业事实或上传资料中核实的数值“${mention.raw}”，请核对证据或调用检索工具复核。`,
          suggestedTool: "search_evidence_spans / get_company_facts",
        });
      }
    }
  }

  // 2. 核对 Markdown 分离后的结构化表格数值
  const tables = Array.isArray(tableData?.tables) ? tableData.tables : [];
  for (const table of tables) {
    for (const row of Array.isArray(table.rows) ? table.rows : []) {
      const metricText = String(row.metric || Object.values(row)[0] || "").toLowerCase();
      const rowVal = parseNum(row.value);
      const rowUnit = String(row.unit || "").trim();
      if (rowVal === null) continue;

      const matchedFacts = authoritativeFacts.filter(fact =>
        fact.tokens.length > 0
        && fact.tokens.some(token => metricText.includes(token))
        && unitsCompatible(rowUnit, fact.unit),
      );
      if (matchedFacts.length > 0 && !matchedFacts.some(fact => Math.abs(fact.value - rowVal) < 1e-9)) {
        const expected = matchedFacts.map(f => `${f.metricName || f.metricCode}=${f.value}${f.unit}`).join(" / ");
        issues.push({
          code: "table_fact_value_mismatch",
          severity: "error",
          fieldPath: `table.${table.id}`,
          message: `统计表数值“${rowVal}${rowUnit}”与企业事实（${expected}）不一致，禁止自动写入。`,
          suggestedTool: "get_company_facts",
        });
      } else if (groundedNumbers.size > 0 && !groundedNumbers.has(rowVal)) {
        issues.push({
          code: "ungrounded_numeric_claim",
          severity: "error",
          fieldPath: `table.${table.id}`,
          message: `统计表出现未在企业资料中核实的数值“${rowVal}${rowUnit}”。`,
          suggestedTool: "search_evidence_spans / get_company_facts",
        });
      }
    }
  }

  return issues;
}

export function createDeterministicVerifier({
  item = {},
  plan = null,
  companyName = "",
  reportId = "",
  reportYear = "",
  reportPeriod = "",
  existingFacts = [],
  tableRows = [],
  evidenceSpans = [],
  inputs = [],
  reportSources = [],
} = {}) {
  const effectivePlan = plan || buildFastGenerationPlan({
    itemTitle: item.itemTitle || item.item || "",
    guidance: item.guidance || "",
    tableRows,
  });

  const hasFilingMaterial = hasAnyEnterpriseFilingMaterial({
    inputs,
    tableRows,
    existingFacts,
    evidenceSpans,
    reportSources,
  });

  const factsText = (Array.isArray(existingFacts) ? existingFacts : [])
    .map(f => `${f.metric_name || f.metric_code || ""} ${f.value_numeric ?? f.value_text ?? ""} ${f.unit || ""}`)
    .join("\n");
  const evidenceText = (Array.isArray(evidenceSpans) ? evidenceSpans : []).map(e => e.excerpt || "").join("\n");
  const sourceText = (Array.isArray(reportSources) ? reportSources : []).map(s => s.extracted_text || s.analysis || "").join("\n");

  const dataAvailability = assessEnterpriseDataAvailability({
    itemTitle: item.itemTitle || item.item || "",
    guidance: item.guidance || "",
    inputs,
    tableRows,
    facts: factsText,
    evidence: evidenceText,
    reportSources: sourceText,
  });

  const conflictReport = detectInternalAndCrossFactConflicts({ existingFacts, tableRows });
  const authoritativeFacts = buildAuthoritativeFacts(existingFacts, tableRows);
  const groundedNumbers = collectGroundedNumbers({ authoritativeFacts, inputs, evidenceSpans, reportSources });

  return async function verifyDraft({ content = "", structuredJson = null } = {}) {
    // 1a. 定量披露项无带单位企业数据时必须跳过，不占位（保持 enterprise_data_required 语义）
    if (effectivePlan.requiresEnterpriseData && !dataAvailability.available) {
      return {
        passed: false,
        status: "skipped",
        outcome: "skipped",
        score: 100,
        content: "",
        tableData: null,
        tableCount: 0,
        skip: {
          code: "enterprise_data_required",
          itemId: item.itemId || item.id || "",
          message: "本披露项必须使用企业提供的定量数据；当前企业资料、填报输入和数据表均未检索到带单位的数值，已跳过且不会写入报告。",
        },
        issues: [],
      };
    }

    // 1b. 定性披露项没有任何企业填报内容时一律跳过，不在预览与 PDF 中占位
    if (!hasFilingMaterial) {
      return {
        passed: false,
        status: "skipped",
        outcome: "skipped",
        score: 100,
        content: "",
        tableData: null,
        tableCount: 0,
        skip: {
          code: "no_enterprise_filing_content",
          itemId: item.itemId || item.id || "",
          message: "当前披露项没有任何企业填报资料、输入或事实，已跳过且不在预览与 PDF 中占位。",
        },
        issues: [],
      };
    }

    const rawText = String(content ?? "").trim();
    const formatted = formatReviewDraft(rawText);
    const structure = splitGeneratedDraftStructure(formatted, {
      itemId: item.itemId || item.id || "item",
      itemTitle: item.itemTitle || item.item || "",
    });
    const cleanedProse = cleanReaderDraftContent(structure.content);

    const issues = [];
    if (!cleanedProse) {
      issues.push({
        code: "empty_prose_content",
        severity: "error",
        fieldPath: "content",
        message: "生成结果缺少可供写入的披露正文（不能仅输出表格或空文本）。",
      });
    }

    // 2. 领域策略与行业场景确定性校验
    const fastAssessment = assessGeneratedDraft(rawText, effectivePlan);
    for (const issue of fastAssessment.issues || []) {
      issues.push({
        ...issue,
        fieldPath: "content",
        suggestedTool: issue.code === "quantitative_content_missing" ? "search_evidence_spans / get_company_facts" : undefined,
      });
    }

    // 3. 实际正文与表格数值/口径/证据核对（在纯文本主路径强制执行）
    const numericIssues = verifyProseAndTableNumbers({
      cleanedProse,
      tableData: structure.tableData,
      authoritativeFacts,
      groundedNumbers,
    });
    issues.push(...numericIssues);

    // 4. 多源事实冲突确定性拦截（存在未解数值冲突时禁止 auto_adopted，保留原正文）
    if (conflictReport.hasConflicts) {
      for (const conflict of conflictReport.conflicts) {
        issues.push({
          code: "unresolved_fact_conflict",
          severity: "error",
          fieldPath: conflict.identity || "facts",
          message: `检测到同口径企业数据冲突（${conflict.incoming?.metric_name || conflict.incoming?.metric_code || conflict.identity}），在人工核实确认前禁止自动覆盖正式正文。`,
          suggestedTool: "check_fact_conflicts",
        });
      }
    }

    // 5. 结构化语义校验（若提供结构化 JSON 指标/段落）
    if (structuredJson && typeof structuredJson === "object" && structuredJson.format !== "plain_text") {
      const semantic = validateSemanticQuality(structuredJson, {
        reportId,
        companyName,
        reportYear,
        reportPeriod: reportPeriod || reportYear,
        facts: existingFacts,
        evidence: evidenceSpans,
      });
      for (const check of semantic.results || []) {
        if (!check.passed) {
          issues.push({
            code: check.checkCode,
            severity: check.severity || "error",
            fieldPath: check.fieldPath || "structured",
            message: check.message,
          });
        }
      }
    }

    const errorCount = issues.filter(i => i.severity === "error").length;
    const warningCount = issues.length - errorCount;
    const score = Math.max(0, 100 - errorCount * 22 - warningCount * 8);
    const passed = errorCount === 0;

    return {
      passed,
      status: passed ? (warningCount ? "needs_revision" : "passed") : "failed",
      outcome: passed ? "auto_adopted" : "conflict_preserved",
      score,
      content: cleanedProse,
      tableData: structure.tableData,
      tableCount: structure.tableCount,
      conflictCount: conflictReport.conflictCount,
      issues,
    };
  };
}
