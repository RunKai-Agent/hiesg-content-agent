#!/usr/bin/env node

// Read-only preprocessing reports for source rights and duplicate hashes.
// This module does not delete or edit source material, connect to PostgreSQL,
// call MinerU, upload files, or select a canonical duplicate automatically.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LICENSE_REVIEW_QUEUE_VERSION = "license-review-queue-v1";
export const DUPLICATE_HASH_SUMMARY_VERSION = "duplicate-hash-confirmation-v1";

const text = value => value === null || value === undefined ? "" : String(value).trim();
const asArray = value => Array.isArray(value) ? value : [];
const exists = async file => Boolean(await fs.stat(file).catch(() => null));

const RIGHTS_QUESTIONS = Object.freeze([
  "是否允许商业用途（包括企业客户交付）？",
  "是否允许全文保存、复制和内部检索？",
  "是否允许切片、向量化和生成检索摘要？",
  "是否允许用于 SFT/DPO 或其他模型训练？",
  "是否允许翻译、改写和生成衍生内容？",
  "是否有署名、链接、地域、期限或访问频率限制？",
]);

function parseCsvLine(line) {
  const fields = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(value);
      value = "";
    } else {
      value += character;
    }
  }
  fields.push(value);
  return fields;
}

export function parseCsv(csv) {
  const lines = String(csv || "").replace(/^\uFEFF/u, "").split(/\r?\n/u);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (!lines.length) return [];
  const headers = parseCsvLine(lines.shift()).map((header, index) => text(header) || `column_${index + 1}`);
  return lines.filter(line => line.trim()).map(line => {
    const cells = parseCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""]));
  });
}

function parseFlags(value) {
  return [...new Set(text(value).split("|").map(text).filter(Boolean))];
}

function mergeRows(registryRow, followUpRow) {
  return {
    ...(followUpRow || {}),
    ...(registryRow || {}),
    risk_flags: [...new Set([...parseFlags(followUpRow?.risk_flags), ...parseFlags(registryRow?.risk_flags)])].join("|") || "none",
    priority: text(registryRow?.priority) || text(followUpRow?.priority),
    screening_reason: text(followUpRow?.screening_reason) || text(registryRow?.screening_reason),
    follow_up: text(followUpRow?.follow_up) || text(registryRow?.follow_up),
  };
}

function priorityRank(priority) {
  return { P0: 0, P1: 1, P2: 2, P3: 3 }[text(priority).toUpperCase()] ?? 9;
}

function licenseRequired(row) {
  return parseFlags(row?.risk_flags).includes("license_review");
}

function reviewReason(row) {
  const flags = parseFlags(row.risk_flags);
  const reasons = [];
  if (flags.includes("license_review")) reasons.push("license_review");
  if (flags.includes("explanatory_or_entry_page")) reasons.push("entry_or_explanatory_page");
  if (text(row.source_status) !== "downloaded" || text(row.exists_on_disk).toLowerCase() !== "yes") reasons.push("source_not_locally_available");
  return reasons.join("|") || "license_review";
}

function licenseAction(row) {
  const flags = parseFlags(row.risk_flags);
  if (flags.includes("explanatory_or_entry_page")) return "核实入口页与正式正文的许可边界；入口说明不得替代标准正文";
  return "核实商业使用、全文保存、切片/向量化、模型训练和衍生内容授权";
}

export function buildLicenseReviewQueue(registryRecords, followUpRecords, options = {}) {
  const registry = new Map(asArray(registryRecords).map(row => [text(row.record_id), row]).filter(([id]) => id));
  const followUp = new Map(asArray(followUpRecords).map(row => [text(row.record_id), row]).filter(([id]) => id));
  const ids = new Set([...registry.keys(), ...followUp.keys()]);
  const licenseItems = [];
  const nonLicenseFollowUp = [];
  for (const id of ids) {
    const row = mergeRows(registry.get(id), followUp.get(id));
    if (licenseRequired(row)) {
      const sourceAvailable = text(row.source_status) === "downloaded" && text(row.exists_on_disk).toLowerCase() === "yes";
      licenseItems.push({
        record_id: id,
        filename: text(row.filename) || null,
        source_category: text(row.source_category) || null,
        relative_path: text(row.relative_path) || null,
        source_url: text(row.source_url) || null,
        file_kind: text(row.file_kind) || null,
        source_scope: text(row.source_scope) || null,
        source_status: text(row.source_status) || null,
        exists_on_disk: text(row.exists_on_disk) || null,
        asset_role: text(row.asset_role) || null,
        evidence_tier: text(row.evidence_tier) || null,
        recommended_use: text(row.recommended_use) || null,
        legal_force: text(row.legal_force) || null,
        priority: text(row.priority) || null,
        risk_flags: text(row.risk_flags) || "license_review",
        sha256: text(row.sha256) || null,
        review_status: "pending",
        review_reason: reviewReason(row),
        blocking_effect: sourceAvailable ? "hold_until_rights_review" : "blocked_missing_source",
        safe_use_before_clearance: sourceAvailable ? "不得将全文用于商业训练；仅保留受控元数据和待审状态" : "仅保留元数据和来源链接；不得进入正文 RAG 或训练",
        recommended_resolution: licenseAction(row),
        screening_reason: text(row.screening_reason) || null,
        follow_up: text(row.follow_up) || null,
        license_questions: [...RIGHTS_QUESTIONS],
      });
    } else if (followUp.has(id)) {
      nonLicenseFollowUp.push({
        record_id: id,
        filename: text(row.filename) || null,
        source_category: text(row.source_category) || null,
        relative_path: text(row.relative_path) || null,
        source_status: text(row.source_status) || null,
        exists_on_disk: text(row.exists_on_disk) || null,
        priority: text(row.priority) || null,
        risk_flags: text(row.risk_flags) || null,
        screening_reason: text(row.screening_reason) || null,
        follow_up: text(row.follow_up) || null,
        decision: "hold_non_license_follow_up",
      });
    }
  }
  licenseItems.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || text(a.source_category).localeCompare(text(b.source_category)) || a.record_id.localeCompare(b.record_id));
  nonLicenseFollowUp.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.record_id.localeCompare(b.record_id));
  return {
    schema_version: LICENSE_REVIEW_QUEUE_VERSION,
    generated_at: options.generatedAt || new Date().toISOString(),
    read_only: true,
    selection_rule: "risk_flags contains license_review after registry/follow_up merge",
    item_count: licenseItems.length,
    non_license_follow_up_count: nonLicenseFollowUp.length,
    items: licenseItems,
    non_license_follow_up: nonLicenseFollowUp,
  };
}

function dedupe(values) {
  return [...new Set(values.map(text).filter(Boolean))];
}

export function buildDuplicateHashSummary(registryRecords, duplicateCandidates, options = {}) {
  const registry = new Map(asArray(registryRecords).map(row => [text(row.record_id), row]).filter(([id]) => id));
  const candidateRows = asArray(duplicateCandidates);
  const groups = new Map();
  const add = (row, source) => {
    const id = text(row.record_id);
    const hash = text(row.sha256).toLowerCase();
    const group = text(row.duplicate_group) || (hash ? `sha256:${hash}` : "unassigned_hash_candidate");
    if (!id && !hash) return;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ ...row, record_id: id, sha256: hash, _source: source });
  };
  for (const row of candidateRows) add(row, "duplicate_candidates");
  for (const row of registryRecords) if (parseFlags(row.risk_flags).includes("duplicate_candidate") || text(row.duplicate_group)) add(row, "document_registry_screened");

  const summaryGroups = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, rows]) => {
    const recordIds = dedupe(rows.map(row => row.record_id));
    const records = recordIds.map(id => registry.get(id)).filter(Boolean);
    const hashes = dedupe([...rows.map(row => row.sha256), ...records.map(row => row.sha256)]).map(hash => hash.toLowerCase());
    const sizes = dedupe([...rows.map(row => row.actual_bytes), ...records.map(row => row.actual_bytes)]);
    const missingRegistry = recordIds.filter(id => !registry.has(id));
    const missingHash = recordIds.filter(id => !text(registry.get(id)?.sha256) && !text(rows.find(row => row.record_id === id)?.sha256));
    const sha256Consistent = hashes.length === 1 && /^[a-f0-9]{64}$/u.test(hashes[0]);
    const sizeConsistent = sizes.length === 1 && Boolean(sizes[0]);
    let decision = "hold_for_manual_canonical_selection";
    if (!sha256Consistent) decision = "blocked_hash_conflict";
    else if (missingRegistry.length || missingHash.length || !sizeConsistent) decision = "blocked_metadata_incomplete";
    return {
      duplicate_group: group,
      record_ids: recordIds,
      record_count: recordIds.length,
      filenames: dedupe(records.map(row => row.filename).concat(rows.map(row => row.filename))),
      source_categories: dedupe(records.map(row => row.source_category).concat(rows.map(row => row.source_category))),
      sha256_values: hashes,
      sha256_consistent: sha256Consistent,
      actual_bytes_values: sizes,
      actual_bytes_consistent: sizeConsistent,
      registry_complete: missingRegistry.length === 0,
      missing_registry_record_ids: missingRegistry,
      missing_hash_record_ids: missingHash,
      canonical_record_id: null,
      decision,
      training_action: "在人工选定 canonical 前，不重复向量化或导出训练样本",
      confirmation_questions: [
        "两条记录是否确实为同一原始文件，而非同内容不同授权来源？",
        "哪条记录作为 canonical，另一条是否保留为别名映射？",
        "canonical 记录的许可、版本、来源和适用范围是否最完整？",
      ],
    };
  });
  return {
    schema_version: DUPLICATE_HASH_SUMMARY_VERSION,
    generated_at: options.generatedAt || new Date().toISOString(),
    read_only: true,
    group_count: summaryGroups.length,
    candidate_record_count: dedupe(candidateRows.map(row => row.record_id)).length,
    confirmed_hash_groups: summaryGroups.filter(group => group.sha256_consistent).length,
    groups: summaryGroups,
  };
}

function csvEscape(value) {
  const string = Array.isArray(value) ? value.join("|") : value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/u.test(string) ? `"${string.replaceAll('"', '""')}"` : string;
}

function toCsv(rows, headers) {
  return `${headers.join(",")}\n${rows.map(row => headers.map(header => csvEscape(row[header])).join(",")).join("\n")}\n`;
}

const LICENSE_HEADERS = ["record_id", "filename", "source_category", "relative_path", "source_url", "source_status", "exists_on_disk", "evidence_tier", "recommended_use", "legal_force", "priority", "risk_flags", "sha256", "review_status", "review_reason", "blocking_effect", "safe_use_before_clearance", "recommended_resolution", "screening_reason", "follow_up", "license_questions"];
const FOLLOW_UP_HEADERS = ["record_id", "filename", "source_category", "relative_path", "source_status", "exists_on_disk", "priority", "risk_flags", "screening_reason", "follow_up", "decision"];
const DUPLICATE_HEADERS = ["duplicate_group", "record_ids", "record_count", "filenames", "source_categories", "sha256_values", "sha256_consistent", "actual_bytes_values", "actual_bytes_consistent", "registry_complete", "missing_registry_record_ids", "missing_hash_record_ids", "canonical_record_id", "decision", "training_action"];

function summaryMarkdown(licenseQueue, duplicateSummary, inputDir) {
  const licenseDownloaded = licenseQueue.items.filter(item => item.blocking_effect === "hold_until_rights_review").length;
  const licenseMissing = licenseQueue.items.length - licenseDownloaded;
  const duplicateBlocked = duplicateSummary.groups.filter(group => group.decision.startsWith("blocked_")).length;
  return `# 资料来源复核与重复哈希确认摘要\n\n- 输入目录：\`${inputDir}\`\n- 生成时间：${licenseQueue.generated_at}\n- 本报告只读，不删除或修改原始资料，不写生产数据库。\n\n## 许可证复核队列\n\n| 项目 | 数量 | 处理要求 |\n|---|---:|---|\n| 许可证复核记录 | ${licenseQueue.item_count} | 全部保持 pending，未核验前不得用于商业全文训练 |\n| 已下载但待权利核验 | ${licenseDownloaded} | 核实商业使用、全文保存、切片/向量和 SFT/DPO 权限 |\n| 未下载/仅元数据 | ${licenseMissing} | 只保留元数据和链接，不作为正文 RAG/训练材料 |\n| 非许可证 follow-up | ${licenseQueue.non_license_follow_up_count} | 单独补正文、入口或访问问题，不混入许可结论 |\n\n许可证复核不等于授权批准。每条记录的商业用途、全文保存、检索摘要、模型训练、衍生内容和署名/期限限制都必须逐项留痕。\n\n## 重复哈希确认\n\n| 项目 | 数量 | 处理要求 |\n|---|---:|---|\n| 重复候选组 | ${duplicateSummary.group_count} | 仅确认候选关系 |\n| 候选记录 | ${duplicateSummary.candidate_record_count} | 按记录 ID 留存 |\n| SHA-256 一致组 | ${duplicateSummary.confirmed_hash_groups} | 仍需人工选择 canonical |\n| 资料/哈希不完整或冲突组 | ${duplicateBlocked} | 阻断向量化，先补齐元数据 |\n\n**不得自动指定 canonical。** 即使 SHA-256 一致，也要确认是否为同一授权来源、哪条记录的版本/许可/适用范围最完整，再建立别名映射。\n\n## 推荐顺序\n\n1. 先处理 P0/P1 的许可证复核记录，并将结论写入独立治理字段。\n2. 对 blocked_missing_source 和非许可证 follow-up 先补齐正文或保留链接状态。\n3. 对重复组完成 canonical 人工选择后，再只向量化一份原始内容。\n4. 通过许可、现行版本、企业范围、证据定位和人工 QA 后，才可进入 RAG/SFT。\n`;
}

async function readJsonl(file) {
  const content = await fs.readFile(file, "utf8");
  const rows = [];
  for (const [index, line] of content.split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); }
    catch (error) { throw new Error(`invalid JSONL at ${file}:${index + 1}: ${error.message}`); }
  }
  return rows;
}

export async function writeSourceReviewArtifacts(inputDir, outputDir, options = {}) {
  const sourceDir = path.resolve(inputDir);
  const outDir = path.resolve(outputDir);
  const registryPath = path.join(sourceDir, "document_registry_screened.jsonl");
  const followUpPath = path.join(sourceDir, "follow_up_queue.csv");
  const duplicatePath = path.join(sourceDir, "duplicate_candidates.csv");
  for (const file of [registryPath, followUpPath, duplicatePath]) if (!(await exists(file))) throw new Error(`required preprocessing file not found: ${file}`);
  const registry = await readJsonl(registryPath);
  const followUp = parseCsv(await fs.readFile(followUpPath, "utf8"));
  const duplicateCandidates = parseCsv(await fs.readFile(duplicatePath, "utf8"));
  const licenseReview = buildLicenseReviewQueue(registry, followUp, options);
  const duplicateHash = buildDuplicateHashSummary(registry, duplicateCandidates, options);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "license-review-queue.json"), `${JSON.stringify(licenseReview, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(outDir, "license-review-queue.csv"), toCsv(licenseReview.items, LICENSE_HEADERS), "utf8");
  await fs.writeFile(path.join(outDir, "non-license-follow-up.csv"), toCsv(licenseReview.non_license_follow_up, FOLLOW_UP_HEADERS), "utf8");
  await fs.writeFile(path.join(outDir, "duplicate-hash-confirmation.json"), `${JSON.stringify(duplicateHash, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(outDir, "duplicate-hash-confirmation.csv"), toCsv(duplicateHash.groups, DUPLICATE_HEADERS), "utf8");
  await fs.writeFile(path.join(outDir, "source-review-summary.md"), summaryMarkdown(licenseReview, duplicateHash, sourceDir), "utf8");
  return { input_dir: sourceDir, output_dir: outDir, license_review: licenseReview, duplicate_hash: duplicateHash };
}

function parseArgs(argv) {
  const args = [...argv];
  let inputDir = null;
  let outputDir = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--input-dir") inputDir = args[++index];
    else if (args[index] === "--output-dir") outputDir = args[++index];
  }
  return { inputDir, outputDir };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { inputDir, outputDir } = parseArgs(process.argv.slice(2));
  if (!inputDir || !outputDir) {
    console.error("Usage: node generate-source-review-queue.mjs --input-dir <13_数据库预处理> --output-dir <output-dir>");
    process.exitCode = 2;
  } else {
    try {
      const result = await writeSourceReviewArtifacts(inputDir, outputDir);
      console.log(JSON.stringify({
        read_only: true,
        input_dir: result.input_dir,
        output_dir: result.output_dir,
        license_review_count: result.license_review.item_count,
        non_license_follow_up_count: result.license_review.non_license_follow_up_count,
        duplicate_group_count: result.duplicate_hash.group_count,
        confirmed_hash_groups: result.duplicate_hash.confirmed_hash_groups,
      }, null, 2));
    } catch (error) {
      console.error(`[FAIL] source review queue: ${error.message}`);
      process.exitCode = 2;
    }
  }
}
