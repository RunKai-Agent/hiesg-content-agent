#!/usr/bin/env node

// Strict, read-only training release gate.  It combines the source-rights,
// duplicate-hash and MinerU quality reports with an explicit candidate/evidence
// manifest.  It never writes PostgreSQL, calls MinerU, uploads files, or copies
// unreviewed candidate fields into the output.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TRAINING_RELEASE_GATE_VERSION = "training-release-gate-v1";

const text = value => value === null || value === undefined ? "" : String(value).trim();
const asArray = value => Array.isArray(value) ? value : [];
const SHA256_RE = /^[a-f0-9]{64}$/iu;
const RELEASE_TYPES = new Set(["rag", "sft"]);

const exists = async file => Boolean(await fs.stat(file).catch(() => null));
const validSha256 = value => SHA256_RE.test(text(value));

function reason(code, message, details = {}) {
  return { code, message, ...details };
}

function normalizeItems(value, keys = ["items", "candidates", "results"]) {
  if (Array.isArray(value)) return value;
  for (const key of keys) if (Array.isArray(value?.[key])) return value[key];
  return [];
}

function indexBy(items, key) {
  return new Map(items.map(item => [text(item?.[key]), item]).filter(([value]) => value));
}

function inputIssues(inputs) {
  const issues = [];
  if (inputs.licenseQueue?.schema_version !== "license-review-queue-v1" || inputs.licenseQueue?.read_only !== true) issues.push("license queue is not a read-only license-review queue");
  if (inputs.duplicateHash?.schema_version !== "duplicate-hash-confirmation-v1" || inputs.duplicateHash?.read_only !== true) issues.push("duplicate summary is not a read-only duplicate-hash summary");
  if (inputs.qualityGate?.schema_version !== "training-quality-gate-v1" || inputs.qualityGate?.read_only !== true) issues.push("quality gate is not a read-only training-quality gate");
  return issues;
}

function duplicateIndex(summary) {
  const index = new Map();
  for (const group of asArray(summary?.groups)) for (const recordId of asArray(group?.record_ids).map(text).filter(Boolean)) index.set(recordId, group);
  return index;
}

function qualityIndex(summary) {
  return indexBy(asArray(summary?.reports), "report_key");
}

function licenseIndex(queue) {
  return indexBy(asArray(queue?.items), "record_id");
}

function nonLicenseSet(queue) {
  return new Set(asArray(queue?.non_license_follow_up).map(item => text(item?.record_id)).filter(Boolean));
}

function checkRights(candidate, licenses, nonLicenses, reasons) {
  const recordId = text(candidate.record_id);
  const queued = licenses.get(recordId);
  if (queued && text(queued.review_status).toLowerCase() !== "approved") reasons.push(reason("license_not_approved", "记录仍在许可证复核队列或复核状态不是 approved", { queue_review_status: text(queued.review_status) || null }));
  if (nonLicenses.has(recordId)) reasons.push(reason("source_follow_up_pending", "记录仍在非许可证 follow-up 队列"));
  const rights = candidate.rights && typeof candidate.rights === "object" ? candidate.rights : candidate;
  if (text(rights.license_status).toLowerCase() !== "approved") reasons.push(reason("license_status_missing_or_pending", "候选记录没有明确的 approved 许可证状态"));
  if (!text(rights.review_id)) reasons.push(reason("rights_review_id_missing", "许可证批准缺少可追溯的复核 ID"));
  const releaseType = text(candidate.release_type).toLowerCase();
  const required = releaseType === "sft"
    ? ["allow_full_text", "allow_training", "allow_derivative"]
    : ["allow_full_text", "allow_retrieval", "allow_embedding"];
  const missing = required.filter(field => rights[field] !== true);
  if (missing.length) reasons.push(reason("rights_scope_not_approved", "许可证未明确批准本次发布用途", { missing_rights: missing }));
}

function checkDuplicate(candidate, duplicates, reasons) {
  const recordId = text(candidate.record_id);
  const group = duplicates.get(recordId);
  if (!group) return;
  if (text(group.canonical_record_id) !== recordId) reasons.push(reason("duplicate_canonical_unconfirmed", "重复哈希组尚未将当前记录确认为 canonical", { duplicate_group: text(group.duplicate_group) || null, canonical_record_id: text(group.canonical_record_id) || null }));
  if (group.sha256_consistent !== true) reasons.push(reason("duplicate_hash_unconfirmed", "重复组 SHA-256 未确认一致"));
  if (group.registry_complete !== true) reasons.push(reason("duplicate_registry_incomplete", "重复组注册表回链不完整"));
}

function checkQuality(candidate, qualityReports, reasons) {
  const reportKey = text(candidate.report_key);
  if (!reportKey) {
    reasons.push(reason("quality_report_key_missing", "候选记录缺少报告存储定位，不能核对 MinerU 质量层"));
    return;
  }
  const report = qualityReports.get(reportKey);
  if (!report) {
    reasons.push(reason("quality_report_missing", "候选报告没有出现在质量门禁报告中"));
    return;
  }
  if (text(report.layer) !== "clean_candidate" || text(report.mineru_gate) !== "pass" || report.trainable !== true) reasons.push(reason("quality_layer_blocked", "报告存在 blocked/OCR/人工复核/未知层风险，不能作为整份训练来源", { quality_layer: text(report.layer) || null, mineru_gate: text(report.mineru_gate) || null }));
}

function checkSourceHash(candidate, reasons) {
  const sourceHash = text(candidate.source_hash).toLowerCase();
  const registeredHash = text(candidate.registry_sha256 ?? candidate.sha256).toLowerCase();
  if (!validSha256(sourceHash) || !validSha256(registeredHash)) reasons.push(reason("source_hash_missing", "候选记录和注册表都必须提供真实的 64 位 SHA-256"));
  else if (sourceHash !== registeredHash) reasons.push(reason("source_hash_mismatch", "候选来源哈希与注册表哈希不一致"));
  if (text(candidate.source_status) !== "downloaded" || text(candidate.exists_on_disk).toLowerCase() !== "yes") reasons.push(reason("source_not_ready", "来源未下载完成或不在受控磁盘上"));
}

function checkEvidence(candidate, reasons) {
  const evidence = asArray(candidate.evidence ?? candidate.evidence_spans);
  if (!evidence.length) {
    reasons.push(reason("evidence_missing", "候选记录没有 evidence/evidence_spans"));
    return;
  }
  const sourceHash = text(candidate.source_hash).toLowerCase();
  let validEvidence = 0;
  for (const [index, item] of evidence.entries()) {
    const prefix = `evidence[${index}]`;
    const evidenceId = text(item?.evidence_id ?? item?.id);
    const evidenceText = text(item?.text ?? item?.content);
    const pageValid = Number.isInteger(item?.page_number) && item.page_number > 0;
    if (!evidenceId) reasons.push(reason("evidence_id_missing", `${prefix} 缺少 evidence_id`));
    if (!evidenceText) reasons.push(reason("evidence_text_missing", `${prefix} 缺少可审计文本片段`));
    if (!pageValid) reasons.push(reason("evidence_page_missing", `${prefix} 缺少可信的 1-based 页码`));
    const evidenceHash = text(item?.source_hash).toLowerCase();
    if (!validSha256(evidenceHash)) reasons.push(reason("evidence_hash_missing", `${prefix} 缺少真实来源 SHA-256`));
    else if (validSha256(sourceHash) && evidenceHash !== sourceHash) reasons.push(reason("evidence_hash_mismatch", `${prefix} 来源哈希与候选文件不一致`));
    else if (evidenceId && evidenceText && pageValid) validEvidence += 1;
  }
  if (!validEvidence) reasons.push(reason("evidence_not_usable", "没有一条 evidence 同时通过页码、文本和哈希检查"));
}

function checkApprovalFields(candidate, reasons) {
  if (text(candidate.release_type).toLowerCase() === "sft") {
    if (text(candidate.review_status).toLowerCase() !== "approved") reasons.push(reason("sft_review_not_approved", "SFT 样本 review_status 必须为 approved"));
    if (text(candidate.validation_status).toLowerCase() !== "passed") reasons.push(reason("sft_validation_not_passed", "SFT 样本 validation_status 必须为 passed"));
    if (text(candidate.publish_status).toLowerCase() !== "approved") reasons.push(reason("sft_publish_not_approved", "SFT 样本 publish_status 必须为 approved"));
    if (!text(candidate.final_text ?? candidate.accepted_text)) reasons.push(reason("sft_final_text_missing", "SFT 样本缺少人工终稿"));
  }
}

function evaluateCandidate(candidate, indexes, globalIssues) {
  const reasons = [];
  const candidateId = text(candidate?.candidate_id ?? candidate?.id ?? candidate?.record_id);
  const recordId = text(candidate?.record_id);
  const releaseType = text(candidate?.release_type).toLowerCase();
  if (!candidateId) reasons.push(reason("candidate_id_missing", "候选记录缺少 candidate_id/record_id"));
  if (!recordId) reasons.push(reason("record_id_missing", "候选记录缺少 record_id"));
  if (!RELEASE_TYPES.has(releaseType)) reasons.push(reason("release_type_invalid", "release_type 必须是 rag 或 sft"));
  if (candidate && typeof candidate === "object" && (Object.hasOwn(candidate, "company_id") || Object.hasOwn(candidate, "report_id"))) reasons.push(reason("forbidden_identity_fields", "放行清单不能携带未经受控绑定的 company_id/report_id"));
  if (globalIssues.length) reasons.push(reason("input_gate_invalid", "来源复核/重复摘要/质量门禁输入不满足只读契约", { details: globalIssues }));
  checkSourceHash(candidate || {}, reasons);
  checkRights(candidate || {}, indexes.licenses, indexes.nonLicenses, reasons);
  checkDuplicate(candidate || {}, indexes.duplicates, reasons);
  checkQuality(candidate || {}, indexes.qualityReports, reasons);
  checkEvidence(candidate || {}, reasons);
  checkApprovalFields(candidate || {}, reasons);
  const blocked = reasons.length > 0;
  return {
    candidate_id: candidateId || null,
    record_id: recordId || null,
    release_type: releaseType || null,
    report_key: text(candidate?.report_key) || null,
    release_decision: blocked ? "blocked" : "release",
    trainable: !blocked,
    source_hash: validSha256(candidate?.source_hash) ? text(candidate.source_hash).toLowerCase() : null,
    evidence_count: asArray(candidate?.evidence ?? candidate?.evidence_spans).length,
    reasons,
  };
}

export function evaluateTrainingReleaseCandidates(inputs, candidates) {
  const globalIssues = inputIssues(inputs || {});
  const candidateList = asArray(candidates);
  const indexes = {
    licenses: licenseIndex(inputs?.licenseQueue),
    nonLicenses: nonLicenseSet(inputs?.licenseQueue),
    duplicates: duplicateIndex(inputs?.duplicateHash),
    qualityReports: qualityIndex(inputs?.qualityGate),
  };
  const results = candidateList.map(candidate => evaluateCandidate(candidate, indexes, globalIssues));
  const releaseCount = results.filter(result => result.release_decision === "release").length;
  const blockedCount = results.length - releaseCount;
  const decision = !results.length || globalIssues.length || blockedCount ? "blocked" : "release";
  const byReason = {};
  for (const result of results) for (const item of result.reasons) byReason[item.code] = (byReason[item.code] || 0) + 1;
  return {
    schema_version: TRAINING_RELEASE_GATE_VERSION,
    generated_at: new Date().toISOString(),
    read_only: true,
    overall_decision: decision,
    policy: {
      no_license_approval_no_release: true,
      no_duplicate_canonical_no_release: true,
      no_clean_mineru_quality_layer_no_release: true,
      no_evidence_or_hash_no_release: true,
      no_candidate_manifest_no_release: true,
    },
    input_gate: { valid: globalIssues.length === 0, issues: globalIssues },
    candidate_count: results.length,
    release_count: releaseCount,
    blocked_count: blockedCount,
    layers: { candidates: { release: releaseCount, blocked: blockedCount } },
    reason_counts: byReason,
    results,
  };
}

async function readCandidates(file) {
  const content = await fs.readFile(file, "utf8");
  try {
    const parsed = JSON.parse(content);
    return normalizeItems(parsed, ["items", "candidates", "results"]);
  } catch {
    return content.split(/\r?\n/u).filter(line => line.trim()).map((line, index) => {
      try { return JSON.parse(line); }
      catch (error) { throw new Error(`candidate JSONL invalid at ${file}:${index + 1}: ${error.message}`); }
    });
  }
}

async function readInput(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { throw new Error(`input JSON invalid: ${file}: ${error.message}`); }
}

function markdown(gate, inputs) {
  const reasons = Object.entries(gate.reason_counts).sort(([, a], [, b]) => b - a).map(([code, count]) => `| ${code} | ${count} |`).join("\n") || "| - | 0 |";
  const rows = gate.results.map(result => `| ${result.candidate_id || "(missing)"} | ${result.record_id || "(missing)"} | ${result.release_type || "(missing)"} | ${result.release_decision} | ${result.reasons.map(item => item.code).join("、") || "-"} |`).join("\n") || "| - | - | - | blocked | candidate manifest empty |";
  return `# 训练数据放行闸门审计结果\n\n- 生成时间：${gate.generated_at}\n- 只读：${gate.read_only ? "是" : "否"}\n- 输入：许可证复核队列、重复哈希摘要、MinerU 训练质量门禁和显式候选清单\n- 输出不写 PostgreSQL、不调用 MinerU API、不上传文件。\n\n## 总览\n\n| 项目 | 数量 |\n|---|---:|\n| 候选总数 | ${gate.candidate_count} |\n| release | ${gate.release_count} |\n| blocked | ${gate.blocked_count} |\n| overall_decision | ${gate.overall_decision} |\n\n## 候选结果\n\n| candidate_id | record_id | release_type | 决策 | 阻断原因 |\n|---|---|---|---|---|\n${rows}\n\n## 原因分布\n\n| 原因代码 | 数量 |\n|---|---:|\n${reasons}\n\n## 放行规则\n\n- 许可证未明确批准本次用途，阻断；\n- duplicate canonical 未确认，阻断；\n- MinerU 报告处于 blocked/OCR/manual/unknown 层，阻断；\n- 缺 evidence、页码、文本片段或真实来源 SHA-256，阻断；\n- 证据哈希与候选文件哈希不一致，阻断；\n- 没有显式候选清单时，不能将“未命中风险队列”视为安全。\n\n输入文件：\n\n- ${inputs.licenseQueuePath || "(in-memory)"}\n- ${inputs.duplicateHashPath || "(in-memory)"}\n- ${inputs.qualityGatePath || "(in-memory)"}\n- ${inputs.candidatesPath || "(in-memory)"}\n`;
}

export async function writeTrainingReleaseGate(inputPaths, outputDir, options = {}) {
  const inputs = {
    licenseQueue: await readInput(inputPaths.licenseQueuePath),
    duplicateHash: await readInput(inputPaths.duplicateHashPath),
    qualityGate: await readInput(inputPaths.qualityGatePath),
  };
  const candidates = await readCandidates(inputPaths.candidatesPath);
  const gate = evaluateTrainingReleaseCandidates(inputs, candidates);
  if (options.generatedAt) gate.generated_at = options.generatedAt;
  const out = path.resolve(outputDir);
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, "training-release-gate.json"), `${JSON.stringify(gate, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(out, "training-release-gate.jsonl"), gate.results.length ? `${gate.results.map(result => JSON.stringify(result)).join("\n")}\n` : "", "utf8");
  await fs.writeFile(path.join(out, "training-release-gate.md"), markdown(gate, inputPaths), "utf8");
  return gate;
}

function parseArgs(argv) {
  const args = [...argv];
  const paths = {};
  let outputDir = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--license-queue") paths.licenseQueuePath = args[++index];
    else if (args[index] === "--duplicate-hash") paths.duplicateHashPath = args[++index];
    else if (args[index] === "--quality-gate") paths.qualityGatePath = args[++index];
    else if (args[index] === "--candidates") paths.candidatesPath = args[++index];
    else if (args[index] === "--out-dir") outputDir = args[++index];
  }
  return { paths, outputDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { paths, outputDir } = parseArgs(process.argv.slice(2));
  if (!paths.licenseQueuePath || !paths.duplicateHashPath || !paths.qualityGatePath || !paths.candidatesPath || !outputDir) {
    console.error("Usage: node validate-training-release-gate.mjs --license-queue <json> --duplicate-hash <json> --quality-gate <json> --candidates <json/jsonl> --out-dir <dir>");
    process.exitCode = 2;
  } else {
    writeTrainingReleaseGate(paths, outputDir).then(gate => {
      console.log(JSON.stringify({ read_only: true, overall_decision: gate.overall_decision, candidate_count: gate.candidate_count, release_count: gate.release_count, blocked_count: gate.blocked_count, reason_counts: gate.reason_counts }, null, 2));
      if (gate.overall_decision === "blocked") process.exitCode = 1;
    }).catch(error => {
      console.error(`[FAIL] training release gate: ${error.message}`);
      process.exitCode = 2;
    });
  }
}
