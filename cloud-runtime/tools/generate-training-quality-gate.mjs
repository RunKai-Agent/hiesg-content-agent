#!/usr/bin/env node

// Read-only MinerU/training-data quality gate.  It consumes the previously
// generated risk queue and corpus-contract JSON.  It deliberately has no
// PostgreSQL, MinerU API, filesystem mutation (apart from explicit reports),
// or enterprise-identity inference.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TRAINING_QUALITY_GATE_VERSION = "training-quality-gate-v1";

const RISK_LAYERS = Object.freeze({
  blocked: "blocked",
  ocr: "ocr_pending",
  review: "manual_review",
});

const CODE_COUNTER_PAIRS = Object.freeze([
  ["page_without_text", "pages_without_text"],
  ["table_payload_missing", "table_payload_missing"],
  ["image_caption_missing", "image_caption_empty"],
  ["summary_partial", "summary_partial"],
  ["summary_failed", "summary_failed"],
]);

const exists = async file => Boolean(await fs.stat(file).catch(() => null));
const text = value => typeof value === "string" ? value.trim() : "";
const asArray = value => Array.isArray(value) ? value : [];

async function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(await fs.readFile(file, "utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function countBy(items, selector) {
  const counts = {};
  for (const item of items) {
    const key = selector(item);
    if (key) counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function hasForbiddenIdentityFields(value) {
  return value && typeof value === "object" && !Array.isArray(value) && (Object.hasOwn(value, "company_id") || Object.hasOwn(value, "report_id"));
}

function safeRiskQueue(queue) {
  if (!queue || queue.schema_version !== "mineru-risk-queue-v1" || queue.read_only !== true) return false;
  if (!Array.isArray(queue.items)) return false;
  return queue.items.every(item => {
    if (!item || typeof item !== "object") return false;
    if (!Object.hasOwn(RISK_LAYERS, text(item.status))) return false;
    if (!text(item.risk_code)) return false;
    if (hasForbiddenIdentityFields(item)) return false;
    return typeof item.report_key === "string" || item.report_key === null || item.report_key === undefined;
  });
}

function contractConsistency(queue, contract) {
  const counters = contract?.counters;
  if (!counters || typeof counters !== "object") return { ok: false, reasons: ["contract counters missing"] };
  const reasons = [];
  if (asArray(contract?.errors).length) reasons.push(`contract errors=${contract.errors.length}`);
  if (Number.isInteger(counters.report_dirs) && Number.isInteger(queue.report_count) && counters.report_dirs !== queue.report_count) {
    reasons.push(`report count mismatch: queue=${queue.report_count}, contract=${counters.report_dirs}`);
  }
  const itemCodeCounts = countBy(queue.items, item => text(item.risk_code));
  for (const [riskCode, counterName] of CODE_COUNTER_PAIRS) {
    if (!Number.isInteger(counters[counterName])) continue;
    const actual = itemCodeCounts[riskCode] || 0;
    if (actual !== counters[counterName]) reasons.push(`${riskCode} mismatch: queue=${actual}, contract=${counters[counterName]}`);
  }
  return { ok: reasons.length === 0, reasons };
}

function layerForStatus(status) {
  return RISK_LAYERS[status] || null;
}

function reportLayer(items) {
  if (items.some(item => item.status === "blocked")) return "blocked";
  if (items.some(item => item.status === "ocr")) return "ocr_pending";
  if (items.some(item => item.status === "review")) return "manual_review";
  return "clean_candidate";
}

function reportDecision(layer) {
  if (layer === "blocked" || layer === "unknown_unreviewed") return "block";
  if (layer === "clean_candidate") return "pass";
  return "hold";
}

function summarizeReport(reportKey, items) {
  const layer = reportLayer(items);
  const riskCodes = countBy(items, item => text(item.risk_code));
  const riskIds = items.map(item => text(item.risk_id)).filter(Boolean);
  const sourceFiles = [...new Set(items.flatMap(item => [item.source_file, ...asArray(item.source_files)]).map(text).filter(Boolean))].sort();
  return {
    report_key: reportKey,
    layer,
    mineru_gate: reportDecision(layer),
    trainable: layer === "clean_candidate",
    clean_span_candidate: layer !== "blocked",
    risk_count: items.length,
    risk_codes: riskCodes,
    risk_ids: riskIds,
    source_files: sourceFiles,
  };
}

function unknownReport(count, reason) {
  return {
    report_key: null,
    layer: "unknown_unreviewed",
    mineru_gate: "block",
    trainable: false,
    clean_span_candidate: false,
    risk_count: 0,
    risk_codes: {},
    risk_ids: [],
    source_files: [],
    unobserved_count: count,
    reason,
  };
}

function summarizeLayers(reports, items) {
  const reportLayers = { blocked: 0, ocr_pending: 0, manual_review: 0, clean_candidate: 0, unknown_unreviewed: 0 };
  for (const report of reports) reportLayers[report.layer] = (reportLayers[report.layer] || 0) + (report.unobserved_count || 1);
  const riskItems = { blocked: 0, ocr_pending: 0, manual_review: 0 };
  for (const item of items) riskItems[layerForStatus(item.status)] += 1;
  return { reports: reportLayers, risk_items: riskItems };
}

export async function buildTrainingQualityGate(riskQueuePath, contractPath, options = {}) {
  const queueFile = path.resolve(riskQueuePath);
  const contractFile = path.resolve(contractPath);
  if (!(await exists(queueFile))) throw new Error(`risk queue not found: ${queueFile}`);
  if (!(await exists(contractFile))) throw new Error(`corpus contract not found: ${contractFile}`);
  const queueRead = await readJson(queueFile);
  if (!queueRead.ok) throw new Error(`risk queue JSON invalid: ${queueRead.error.message}`);
  const contractRead = await readJson(contractFile);
  if (!contractRead.ok) throw new Error(`corpus contract JSON invalid: ${contractRead.error.message}`);
  const queue = queueRead.value;
  const contract = contractRead.value;
  if (!safeRiskQueue(queue)) throw new Error("risk queue must be read-only MinerU queue without forbidden identity fields");

  const items = asArray(queue.items);
  const grouped = new Map();
  const unscoped = [];
  for (const item of items) {
    const reportKey = text(item.report_key);
    if (!reportKey) unscoped.push(item);
    else {
      if (!grouped.has(reportKey)) grouped.set(reportKey, []);
      grouped.get(reportKey).push(item);
    }
  }
  const reports = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([reportKey, reportItems]) => summarizeReport(reportKey, reportItems));
  if (unscoped.length) reports.push({ ...summarizeReport(null, unscoped), layer: "blocked", mineru_gate: "block", trainable: false, clean_span_candidate: false, reason: "risk item has no report storage locator" });

  const contractCheck = contractConsistency(queue, contract);
  const observedReportCount = grouped.size;
  const expectedReportCount = Number.isInteger(contract?.counters?.report_dirs) ? contract.counters.report_dirs : (Number.isInteger(queue.report_count) ? queue.report_count : null);
  // A null/unscoped risk is not evidence that a report was observed.  Keep it
  // outside the observed count so missing coverage cannot silently pass.
  const unobservedCount = expectedReportCount === null ? 0 : Math.max(0, expectedReportCount - observedReportCount);
  if (unobservedCount) reports.push(unknownReport(unobservedCount, "报告总数高于风险队列中带 report_key 的报告数；未观察报告不得默认安全"));

  const layers = summarizeLayers(reports, items);
  const forbiddenItems = items.filter(hasForbiddenIdentityFields).length;
  const actualStatusCounts = { blocked: 0, ocr: 0, review: 0 };
  for (const item of items) actualStatusCounts[item.status] += 1;
  const declaredStatusCounts = queue.counts?.by_status;
  const statusCountsConsistent = declaredStatusCounts && typeof declaredStatusCounts === "object" && Object.keys(actualStatusCounts).every(status => declaredStatusCounts[status] === actualStatusCounts[status]) && Number.isInteger(queue.risk_count) && queue.risk_count === items.length;
  const qualityChecks = {
    risk_queue_safe: safeRiskQueue(queue) && forbiddenItems === 0,
    risk_queue_counts_consistent: Boolean(statusCountsConsistent),
    contract_consistent: contractCheck.ok,
    contract_errors_absent: asArray(contract?.errors).length === 0,
    unobserved_reports_not_trainable: true,
  };
  const hasBlocked = layers.reports.blocked > 0;
  const hasPending = layers.reports.ocr_pending > 0 || layers.reports.manual_review > 0 || layers.reports.unknown_unreviewed > 0;
  const overallDecision = !qualityChecks.risk_queue_safe || !qualityChecks.risk_queue_counts_consistent || !qualityChecks.contract_consistent ? "blocked" : (hasBlocked || hasPending ? "hold" : "candidate");
  return {
    schema_version: TRAINING_QUALITY_GATE_VERSION,
    generated_at: options.generatedAt || new Date().toISOString(),
    read_only: true,
    overall_decision: overallDecision,
    policy: {
      blocked_report_is_not_trainable: true,
      ocr_or_review_risk_is_not_trainable_until_resolved: true,
      clean_span_candidate_requires_rights_semantic_and_qa_gates: true,
      unobserved_reports_are_not_trainable: true,
      company_identity_must_come_from_controlled_metadata: true,
    },
    inputs: {
      risk_queue: queueFile,
      corpus_contract: contractFile,
      risk_queue_schema_version: queue.schema_version,
      corpus_root: contract?.root || null,
    },
    quality_checks: qualityChecks,
    quality_check_reasons: contractCheck.reasons,
    layers,
    report_count_expected: expectedReportCount,
    report_count_observed_with_risk_locator: observedReportCount,
    risk_count: items.length,
    reports,
  };
}

export async function writeTrainingQualityGate(riskQueuePath, contractPath, options = {}) {
  const gate = await buildTrainingQualityGate(riskQueuePath, contractPath, options);
  if (options.jsonPath) await fs.writeFile(path.resolve(options.jsonPath), `${JSON.stringify(gate, null, 2)}\n`, "utf8");
  if (options.jsonlPath) {
    const lines = gate.reports.map(report => JSON.stringify(report));
    await fs.writeFile(path.resolve(options.jsonlPath), lines.length ? `${lines.join("\n")}\n` : "", "utf8");
  }
  return gate;
}

function parseArgs(argv) {
  const args = [...argv];
  let riskQueue = null;
  let contract = null;
  let jsonPath = null;
  let jsonlPath = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--risk-queue") riskQueue = args[++index];
    else if (args[index] === "--contract") contract = args[++index];
    else if (args[index] === "--json") jsonPath = args[++index];
    else if (args[index] === "--jsonl") jsonlPath = args[++index];
  }
  return { riskQueue, contract, jsonPath, jsonlPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { riskQueue, contract, jsonPath, jsonlPath } = parseArgs(process.argv.slice(2));
  if (!riskQueue || !contract) {
    console.error("Usage: node generate-training-quality-gate.mjs --risk-queue <risk-queue.json> --contract <contract.json> [--json <output.json>] [--jsonl <output.jsonl>]");
    process.exitCode = 2;
  } else {
    try {
      const gate = await writeTrainingQualityGate(riskQueue, contract, {
        jsonPath: jsonPath || `${riskQueue}.training-quality-gate.json`,
        jsonlPath: jsonlPath || `${riskQueue}.training-quality-gate.jsonl`,
      });
      console.log(JSON.stringify({ schema_version: gate.schema_version, overall_decision: gate.overall_decision, report_count_expected: gate.report_count_expected, report_count_observed_with_risk_locator: gate.report_count_observed_with_risk_locator, risk_count: gate.risk_count, layers: gate.layers, quality_checks: gate.quality_checks, read_only: gate.read_only }, null, 2));
    } catch (error) {
      console.error(`[FAIL] training quality gate: ${error.message}`);
      process.exitCode = 2;
    }
  }
}
