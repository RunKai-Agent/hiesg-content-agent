#!/usr/bin/env node

// Read-only risk queue for MinerU output.  This module never opens a database,
// changes files below the corpus root, or attempts to call the MinerU API.
// Its output is a review/OCR/blocking work queue, not an evidence table.
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";

export const MINERU_RISK_QUEUE_VERSION = "mineru-risk-queue-v1";

const TEXT_TYPES = new Set(["text", "title", "paragraph", "page_header", "page_number"]);
const LAYOUT_TYPES = new Set(["header", "footer", "page_footer", "aside_text", "page_aside_text", "page_footnote"]);
const CONTENT_LIST_RE = /(?:^|_)content_list(?:_v2)?\.json$/iu;

const exists = async file => Boolean(await fs.stat(file).catch(() => null));
const asArray = value => Array.isArray(value) ? value : [];
const text = value => typeof value === "string" ? value.trim() : "";
const isFiniteNumber = value => typeof value === "number" && Number.isFinite(value);

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(full);
  }
  return files;
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function relativePath(root, target) {
  if (!target || !isWithin(root, target)) return null;
  return path.relative(root, target).split(path.sep).join("/") || ".";
}

async function readJson(file) {
  try {
    return { ok: true, value: JSON.parse(await fs.readFile(file, "utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function blockType(block) {
  return text(block?.type).toLowerCase();
}

function blockText(block) {
  if (typeof block?.text === "string") return block.text.trim();
  if (typeof block?.content === "string") return block.content.trim();
  const content = block?.content;
  if (Array.isArray(content?.paragraph_content)) return content.paragraph_content.map(row => text(row?.content)).join(" ").trim();
  if (Array.isArray(content?.title_content)) return content.title_content.map(row => text(row?.content)).join(" ").trim();
  return "";
}

function tablePayload(block) {
  const content = block?.content || {};
  return text(block?.table_body ?? block?.html ?? content?.html ?? content?.table_body);
}

function imagePath(block) {
  const content = block?.content || {};
  return text(block?.img_path ?? block?.image_path ?? content?.image_source?.path);
}

function hasCaption(block) {
  const caption = block?.image_caption ?? block?.table_caption ?? block?.content?.image_caption ?? block?.content?.table_caption;
  if (typeof caption === "string") return Boolean(caption.trim());
  if (Array.isArray(caption)) return caption.some(item => text(item?.text ?? item?.content ?? item));
  return Boolean(caption && typeof caption === "object" && text(caption.text ?? caption.content));
}

function validBbox(bbox) {
  return Array.isArray(bbox) && bbox.length === 4 && bbox.every(isFiniteNumber) && bbox[2] >= bbox[0] && bbox[3] >= bbox[1];
}

function excerpt(value, max = 180) {
  const normalized = text(value).replace(/\s+/gu, " ");
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function contentListMode(file) {
  return file.toLowerCase().endsWith("_content_list_v2.json") ? "v2" : "flat";
}

function chooseContentList(files, mode) {
  const candidates = files.filter(file => CONTENT_LIST_RE.test(path.basename(file)) && contentListMode(file) === mode);
  candidates.sort((a, b) => {
    const score = file => path.basename(file).toLowerCase().startsWith("full_") ? 0 : 1;
    return score(a) - score(b) || a.localeCompare(b);
  });
  return candidates[0] || null;
}

function stableRiskId(risk) {
  const stable = {
    report_key: risk.report_key,
    source_file: risk.source_file,
    risk_code: risk.risk_code,
    page_number: risk.page_number,
    page_number_source: risk.page_number_source,
    block_index: risk.locator?.block_index ?? null,
    table_id: risk.locator?.table_id ?? null,
    image_path: risk.locator?.image_path ?? null,
    detail: risk.details?.reason ?? risk.details?.message ?? null,
  };
  return `mrq_${crypto.createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 20)}`;
}

function riskBase({ reportKey, sourceFile, status, riskCode, action, pageNumber = null, pageNumberSource = "missing", locator = {}, details = {} }) {
  return {
    risk_id: null,
    status,
    risk_code: riskCode,
    action,
    report_key: reportKey ?? null,
    source_file: sourceFile ?? null,
    page_number: Number.isInteger(pageNumber) && pageNumber > 0 ? pageNumber : null,
    page_number_source: pageNumberSource === "page_idx" || pageNumberSource === "v2_page_index" ? pageNumberSource : "missing",
    locator: {
      source_mode: text(locator.source_mode) || null,
      block_index: Number.isInteger(locator.block_index) && locator.block_index >= 0 ? locator.block_index : null,
      block_type: text(locator.block_type) || null,
      bbox: validBbox(locator.bbox) ? locator.bbox : null,
      table_id: text(locator.table_id) || null,
      image_path: text(locator.image_path) || null,
    },
    details,
  };
}

function riskKey(item) {
  return JSON.stringify([
    item.report_key,
    item.risk_code,
    item.page_number,
    item.page_number_source,
    item.locator?.block_type,
    item.locator?.table_id,
    item.locator?.image_path,
    item.locator?.block_index,
    item.details?.reason,
  ]);
}

function addRisk(items, seen, risk) {
  const key = riskKey(risk);
  const existing = seen.get(key);
  if (existing) {
    if (risk.source_file && !existing.source_files.includes(risk.source_file)) existing.source_files.push(risk.source_file);
    if (risk.locator?.source_mode && !existing.locator.source_modes.includes(risk.locator.source_mode)) existing.locator.source_modes.push(risk.locator.source_mode);
    return existing;
  }
  const normalized = {
    ...risk,
    source_files: risk.source_file ? [risk.source_file] : [],
    locator: {
      ...risk.locator,
      source_modes: risk.locator?.source_mode ? [risk.locator.source_mode] : [],
    },
  };
  delete normalized.locator.source_mode;
  normalized.risk_id = stableRiskId(normalized);
  seen.set(key, normalized);
  items.push(normalized);
  return normalized;
}

function reportKeyFor(root, reportDir) {
  return relativePath(root, reportDir);
}

function pageInfo(mode, pageIdxOrBlock) {
  if (mode === "v2") return { pageNumber: pageIdxOrBlock + 1, pageNumberSource: "v2_page_index" };
  if (Number.isInteger(pageIdxOrBlock) && pageIdxOrBlock >= 0) return { pageNumber: pageIdxOrBlock + 1, pageNumberSource: "page_idx" };
  return { pageNumber: null, pageNumberSource: "missing" };
}

async function inspectBlock({ root, reportDir, reportKey, sourceFile, mode, block, blockIndex, pageIndex, items, seen }) {
  const type = blockType(block);
  const page = pageInfo(mode, mode === "v2" ? pageIndex : block?.page_idx);
  const common = {
    reportKey,
    sourceFile: relativePath(root, sourceFile),
    pageNumber: page.pageNumber,
    pageNumberSource: page.pageNumberSource,
    locator: {
      source_mode: mode,
      block_index: blockIndex,
      block_type: type,
      bbox: block?.bbox,
      table_id: block?.table_id ?? block?.content?.table_id,
      image_path: imagePath(block),
    },
  };
  if (mode === "flat" && page.pageNumber === null) {
    addRisk(items, seen, riskBase({ ...common, status: "blocked", riskCode: "missing_page_number", action: "阻断证据入库并补齐可信页码", details: { reason: "flat content block lacks non-negative integer page_idx", text_excerpt: excerpt(blockText(block)) } }));
  }
  if (!validBbox(block?.bbox)) {
    addRisk(items, seen, riskBase({ ...common, status: "blocked", riskCode: "invalid_bbox", action: "阻断证据入库并人工核验版面坐标", details: { reason: "bbox is missing or invalid", text_excerpt: excerpt(blockText(block)) } }));
  }
  if (type === "table" && !tablePayload(block)) {
    addRisk(items, seen, riskBase({ ...common, status: "ocr", riskCode: "table_payload_missing", action: "进入表格 OCR/人工复核队列", details: { reason: "table has no structured payload; image-only table must not train as numeric fact", text_excerpt: excerpt(blockText(block)) } }));
  }
  if (type === "image" && !hasCaption(block)) {
    addRisk(items, seen, riskBase({ ...common, status: "review", riskCode: "image_caption_missing", action: "人工确认图片语义后再决定是否纳入检索", details: { reason: "image caption is empty", text_excerpt: excerpt(blockText(block)) } }));
  }
  const asset = imagePath(block);
  if ((type === "image" || type === "table") && asset && !asset.startsWith("http")) {
    if (!await exists(path.resolve(reportDir, asset))) {
      addRisk(items, seen, riskBase({ ...common, status: "blocked", riskCode: "image_asset_missing", action: "阻断证据入库并补齐原始图片资源", details: { reason: "relative image asset is missing", asset_path: asset } }));
    }
  }
  if (type && !TEXT_TYPES.has(type) && !LAYOUT_TYPES.has(type) && !["table", "image", "chart", "equation", "equation_interline"].includes(type)) {
    addRisk(items, seen, riskBase({ ...common, status: "review", riskCode: "unknown_block_type", action: "人工确认块类型和训练用途", details: { reason: `unrecognized MinerU block type: ${type}`, text_excerpt: excerpt(blockText(block)) } }));
  }
}

async function inspectReport(root, reportDir, files, items, seen) {
  const reportKey = reportKeyFor(root, reportDir);
  const reportFiles = files.filter(file => path.dirname(file) === reportDir);
  const fullMd = reportFiles.find(file => path.basename(file).toLowerCase() === "full.md");
  if (!fullMd) {
    addRisk(items, seen, riskBase({ reportKey, status: "blocked", riskCode: "full_md_missing", action: "阻断证据入库并补齐 full.md", details: { reason: "MinerU report directory has no full.md" } }));
  } else if (!(await fs.readFile(fullMd, "utf8")).trim()) {
    addRisk(items, seen, riskBase({ reportKey, sourceFile: relativePath(root, fullMd), status: "blocked", riskCode: "full_md_empty", action: "阻断证据入库并重新解析原文件", details: { reason: "full.md is empty" } }));
  }

  const flat = chooseContentList(reportFiles, "flat");
  const v2 = chooseContentList(reportFiles, "v2");
  if (!flat && !v2) {
    addRisk(items, seen, riskBase({ reportKey, sourceFile: fullMd ? relativePath(root, fullMd) : null, status: "blocked", riskCode: "content_list_missing", action: "阻断证据入库并获取带页码坐标的 content_list", details: { reason: "no flat or v2 content list" } }));
    return;
  }

  for (const [file, mode] of [[flat, "flat"], [v2, "v2"]]) {
    if (!file) continue;
    const parsed = await readJson(file);
    const sourceFile = relativePath(root, file);
    if (!parsed.ok) {
      addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "content_list_invalid_json", action: "阻断证据入库并重新生成 content_list", details: { reason: parsed.error.message } }));
      continue;
    }
    if (mode === "flat") {
      if (!Array.isArray(parsed.value)) {
        addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "content_list_invalid_shape", action: "阻断证据入库并修复 content_list 结构", details: { reason: "flat content list must be an array" } }));
        continue;
      }
      for (let index = 0; index < parsed.value.length; index += 1) {
        await inspectBlock({ root, reportDir, reportKey, sourceFile: file, mode, block: parsed.value[index], blockIndex: index, pageIndex: null, items, seen });
      }
    } else {
      if (!Array.isArray(parsed.value)) {
        addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "content_list_invalid_shape", action: "阻断证据入库并修复 content_list_v2 结构", details: { reason: "v2 content list must be a page array" } }));
        continue;
      }
      const flatPageSet = new Set();
      if (flat) {
        const flatParsed = await readJson(flat);
        if (flatParsed.ok && Array.isArray(flatParsed.value)) {
          for (const block of flatParsed.value) if (Number.isInteger(block?.page_idx) && block.page_idx >= 0) flatPageSet.add(block.page_idx);
        }
      }
      if (flat && flatPageSet.size && flatPageSet.size !== parsed.value.length) {
        addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "flat_v2_page_count_mismatch", action: "阻断页码定位并人工核对两套 content_list", details: { reason: "flat page count differs from v2 page count", flat_page_count: flatPageSet.size, v2_page_count: parsed.value.length } }));
      }
      for (let pageIndex = 0; pageIndex < parsed.value.length; pageIndex += 1) {
        const blocks = parsed.value[pageIndex];
        if (!Array.isArray(blocks)) {
          addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "content_page_invalid_shape", action: "阻断证据入库并修复分页 content_list", pageNumber: pageIndex + 1, pageNumberSource: "v2_page_index", details: { reason: "v2 page must be an array" } }));
          continue;
        }
        const hasText = blocks.some(block => TEXT_TYPES.has(blockType(block)) && Boolean(blockText(block)));
        if (!hasText) {
          addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "ocr", riskCode: "page_without_text", action: "进入整页 OCR/人工复核队列，复核前不得进入训练", pageNumber: pageIndex + 1, pageNumberSource: "v2_page_index", details: { reason: blocks.length ? "page has no extractable text block" : "page block array is empty", block_count: blocks.length } }));
        }
        for (let index = 0; index < blocks.length; index += 1) {
          await inspectBlock({ root, reportDir, reportKey, sourceFile: file, mode, block: blocks[index], blockIndex: index, pageIndex, items, seen });
        }
      }
    }
  }
}

async function inspectSummaries(root, files, items, seen) {
  for (const file of files.filter(file => ["summary.json", "recovery_summary.json"].includes(path.basename(file).toLowerCase()))) {
    const parsed = await readJson(file);
    const sourceFile = relativePath(root, file);
    if (!parsed.ok) {
      addRisk(items, seen, riskBase({ sourceFile, status: "blocked", riskCode: "summary_invalid_json", action: "阻断该批次并修复 summary.json", details: { reason: parsed.error.message } }));
      continue;
    }
    if (!Array.isArray(parsed.value?.results)) {
      addRisk(items, seen, riskBase({ sourceFile, status: "blocked", riskCode: "summary_invalid_shape", action: "阻断该批次并修复 summary.json", details: { reason: "summary.results must be an array" } }));
      continue;
    }
    for (const result of parsed.value.results) {
      const outputDirRaw = text(result?.output_dir);
      const outputDir = outputDirRaw ? path.resolve(outputDirRaw) : null;
      const reportKey = outputDir && isWithin(root, outputDir) ? relativePath(root, outputDir) : null;
      const state = text(result?.state).toLowerCase();
      if (state === "partial") {
        const hasMissingParts = Array.isArray(result?.missing_parts);
        addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "summary_partial", action: "阻断整份报告；按 missing_parts 页码范围补解析并复核", details: { state, file: text(result?.file) || null, err_msg: text(result?.err_msg) || null, missing_parts: hasMissingParts ? result.missing_parts : null, missing_parts_present: hasMissingParts } }));
        if (!hasMissingParts) {
          addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "summary_partial_missing_parts", action: "阻断整份报告并补齐缺失分片页码与错误信息", details: { state, file: text(result?.file) || null, reason: "partial result has no missing_parts details" } }));
        }
      } else if (state === "failed") {
        addRisk(items, seen, riskBase({ reportKey, sourceFile, status: "blocked", riskCode: "summary_failed", action: "阻断该报告并重新解析原文件", details: { state, file: text(result?.file) || null, err_msg: text(result?.err_msg) || null } }));
      }
    }
  }
}

function sortItems(items) {
  return items.sort((a, b) => {
    const left = [a.report_key || "", a.page_number ?? Number.MAX_SAFE_INTEGER, a.risk_code, a.source_file || "", a.locator?.block_index ?? Number.MAX_SAFE_INTEGER, a.risk_id];
    const right = [b.report_key || "", b.page_number ?? Number.MAX_SAFE_INTEGER, b.risk_code, b.source_file || "", b.locator?.block_index ?? Number.MAX_SAFE_INTEGER, b.risk_id];
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] < right[i]) return -1;
      if (left[i] > right[i]) return 1;
    }
    return 0;
  });
}

export async function buildMineruRiskQueue(corpusRoot, options = {}) {
  const root = path.resolve(corpusRoot);
  if (!(await exists(root))) throw new Error(`MinerU corpus root not found: ${root}`);
  const files = await walk(root);
  const reportDirs = new Set();
  for (const file of files) {
    const name = path.basename(file).toLowerCase();
    if (name === "full.md" || CONTENT_LIST_RE.test(name)) reportDirs.add(path.dirname(file));
  }
  const items = [];
  const seen = new Map();
  await inspectSummaries(root, files, items, seen);
  for (const reportDir of [...reportDirs].sort()) await inspectReport(root, reportDir, files, items, seen);
  sortItems(items);
  const byStatus = { blocked: 0, ocr: 0, review: 0 };
  const byCode = {};
  for (const item of items) {
    if (Object.hasOwn(byStatus, item.status)) byStatus[item.status] += 1;
    byCode[item.risk_code] = (byCode[item.risk_code] || 0) + 1;
  }
  return {
    schema_version: MINERU_RISK_QUEUE_VERSION,
    generated_at: options.generatedAt || new Date().toISOString(),
    root,
    read_only: true,
    report_count: reportDirs.size,
    risk_count: items.length,
    counts: { by_status: byStatus, by_code: byCode },
    items,
  };
}

export async function writeMineruRiskQueue(corpusRoot, options = {}) {
  const queue = await buildMineruRiskQueue(corpusRoot, options);
  if (options.jsonPath) await fs.writeFile(path.resolve(options.jsonPath), `${JSON.stringify(queue, null, 2)}\n`, "utf8");
  if (options.jsonlPath) {
    const lines = queue.items.map(item => JSON.stringify(item));
    await fs.writeFile(path.resolve(options.jsonlPath), lines.length ? `${lines.join("\n")}\n` : "", "utf8");
  }
  return queue;
}

function parseArgs(argv) {
  const args = [...argv];
  const root = args.shift() || "ESG_DeepResearch_Package_2026-08-29/MinerU解析结果_20260830";
  let jsonPath = null;
  let jsonlPath = null;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") jsonPath = args[++index];
    else if (args[index] === "--jsonl") jsonlPath = args[++index];
  }
  return { root, jsonPath, jsonlPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { root, jsonPath, jsonlPath } = parseArgs(process.argv.slice(2));
  try {
    const queue = await writeMineruRiskQueue(root, {
      jsonPath: jsonPath || `${root}.risk-queue.json`,
      jsonlPath: jsonlPath || `${root}.risk-queue.jsonl`,
    });
    console.log(JSON.stringify({ schema_version: queue.schema_version, root: queue.root, report_count: queue.report_count, risk_count: queue.risk_count, counts: queue.counts, read_only: queue.read_only }, null, 2));
  } catch (error) {
    console.error(`[FAIL] MinerU risk queue: ${error.message}`);
    process.exitCode = 2;
  }
}
