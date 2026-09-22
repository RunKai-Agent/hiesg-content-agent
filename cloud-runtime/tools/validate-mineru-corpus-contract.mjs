#!/usr/bin/env node

// Read-only corpus contract for MinerU output. This intentionally does not
// write evidence_spans or touch PostgreSQL: it verifies that a MinerU result
// has enough provenance for a later, explicitly reviewed ingestion step.
import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] || "ESG_DeepResearch_Package_2026-08-29/MinerU解析结果_20260830");
const warnings = [];
const errors = [];
const counters = {
  summary_files: 0,
  summary_results: 0,
  summary_done: 0,
  summary_partial: 0,
  summary_failed: 0,
  report_dirs: 0,
  report_dirs_with_full_md: 0,
  report_dirs_with_flat_content_list: 0,
  report_dirs_with_v2_content_list: 0,
  flat_blocks: 0,
  v2_blocks: 0,
  pages: 0,
  text_blocks: 0,
  table_blocks: 0,
  image_blocks: 0,
  chart_blocks: 0,
  layout_blocks: 0,
  equation_blocks: 0,
  unknown_blocks: 0,
  image_assets_missing: 0,
  image_caption_empty: 0,
  table_payload_missing: 0,
  pages_without_text: 0,
};

const asArray = value => Array.isArray(value) ? value : [];
const isFiniteNumber = value => typeof value === "number" && Number.isFinite(value);
const fileExists = async file => Boolean(await fs.stat(file).catch(() => null));
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else out.push(full);
  }
  return out;
}

function basenameLower(file) {
  return path.basename(file).toLowerCase();
}

function blockText(block) {
  if (typeof block?.text === "string") return block.text.trim();
  const content = block?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content?.paragraph_content)) return content.paragraph_content.map(row => row?.content || "").join(" ").trim();
  if (Array.isArray(content?.title_content)) return content.title_content.map(row => row?.content || "").join(" ").trim();
  return "";
}

function tablePayload(block) {
  const content = block?.content || block || {};
  return String(
    block?.table_body
      ?? block?.html
      ?? content?.html
      ?? content?.table_body
      ?? "",
  ).trim();
}

function imagePath(block) {
  const content = block?.content || {};
  return String(block?.img_path ?? block?.image_path ?? content?.image_source?.path ?? "").trim();
}

async function inspectBlock(block, pageIdx, source, mode, reportDir) {
  const type = String(block?.type || "").toLowerCase();
  const bbox = block?.bbox;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(isFiniteNumber) || bbox[2] < bbox[0] || bbox[3] < bbox[1]) {
    errors.push(`${path.relative(root, source)}: ${mode} page ${pageIdx + 1} has invalid bbox`);
  }
  if (mode === "flat" && (!Number.isInteger(block?.page_idx) || block.page_idx < 0)) {
    errors.push(`${path.relative(root, source)}: flat content block has invalid page_idx`);
  }

  if (["text", "title", "paragraph", "page_header", "page_number"].includes(type)) counters.text_blocks += 1;
  else if (type === "table") {
    counters.table_blocks += 1;
    if (!tablePayload(block)) counters.table_payload_missing += 1;
  } else if (type === "image") {
    counters.image_blocks += 1;
    const asset = imagePath(block);
    if (asset && !asset.startsWith("http")) {
      if (!await fileExists(path.resolve(reportDir, asset))) counters.image_assets_missing += 1;
    } else if (!asset) counters.image_assets_missing += 1;
    const caption = block?.image_caption ?? block?.content?.image_caption;
    if (!Array.isArray(caption) || caption.length === 0) counters.image_caption_empty += 1;
  } else if (type === "chart") counters.chart_blocks += 1;
  else if (["header", "footer", "page_footer", "aside_text", "page_aside_text", "page_footnote"].includes(type)) counters.layout_blocks += 1;
  else if (["equation", "equation_interline"].includes(type)) counters.equation_blocks += 1;
  else counters.unknown_blocks += 1;
}

function pageTypes(blocks) {
  const types = new Set();
  for (const block of blocks) {
    const type = String(block?.type || "").toLowerCase();
    if (["text", "title", "paragraph", "page_header", "page_number"].includes(type) && blockText(block)) types.add("text");
    else if (type === "table") types.add("table");
    else if (type === "image") types.add("image");
    else if (type === "chart") types.add("chart");
  }
  return types;
}

async function inspectReportDir(reportDir) {
  counters.report_dirs += 1;
  const files = await fs.readdir(reportDir);
  const fullMd = files.find(name => name.toLowerCase() === "full.md");
  const flatName = files.find(name => name.toLowerCase().endsWith("_content_list.json") && !name.toLowerCase().endsWith("_content_list_v2.json"));
  const v2Name = files.find(name => name.toLowerCase().endsWith("_content_list_v2.json"));
  if (fullMd) counters.report_dirs_with_full_md += 1;
  else errors.push(`${path.relative(root, reportDir)}: full.md missing`);
  if (!flatName) warnings.push(`${path.relative(root, reportDir)}: flat content_list.json missing`);
  else counters.report_dirs_with_flat_content_list += 1;
  if (!v2Name) warnings.push(`${path.relative(root, reportDir)}: content_list_v2.json missing`);
  else counters.report_dirs_with_v2_content_list += 1;
  if (!flatName && !v2Name) return;

  const flatPages = new Map();
  if (flatName) {
    const file = path.join(reportDir, flatName);
    let rows;
    try { rows = await readJson(file); }
    catch (error) { errors.push(`${path.relative(root, file)}: invalid JSON (${error.message})`); rows = []; }
    if (!Array.isArray(rows)) errors.push(`${path.relative(root, file)}: expected array`);
    for (const block of asArray(rows)) {
      counters.flat_blocks += 1;
      const pageIdx = Number.isInteger(block?.page_idx) && block.page_idx >= 0 ? block.page_idx : -1;
      if (pageIdx >= 0) {
        if (!flatPages.has(pageIdx)) flatPages.set(pageIdx, []);
        flatPages.get(pageIdx).push(block);
      }
      await inspectBlock(block, Math.max(0, pageIdx), file, "flat", reportDir);
    }
  }

  let v2Pages = [];
  if (v2Name) {
    const file = path.join(reportDir, v2Name);
    try { v2Pages = await readJson(file); }
    catch (error) { errors.push(`${path.relative(root, file)}: invalid JSON (${error.message})`); v2Pages = []; }
    if (!Array.isArray(v2Pages)) errors.push(`${path.relative(root, file)}: expected page-array`);
    for (let pageIdx = 0; pageIdx < asArray(v2Pages).length; pageIdx += 1) {
      const blocks = asArray(v2Pages[pageIdx]);
      counters.pages += 1;
      if (!blocks.length) warnings.push(`${path.relative(root, file)}: empty page ${pageIdx + 1}`);
      const types = pageTypes(blocks);
      if (!types.has("text")) counters.pages_without_text += 1;
      for (const block of blocks) {
        counters.v2_blocks += 1;
        await inspectBlock(block, pageIdx, file, "v2", reportDir);
      }
    }
  }

  if (flatPages.size && v2Pages.length && flatPages.size !== v2Pages.length) {
    warnings.push(`${path.relative(root, reportDir)}: flat page count ${flatPages.size} differs from v2 page count ${v2Pages.length}`);
  }
  if (fullMd) {
    const content = await fs.readFile(path.join(reportDir, fullMd), "utf8");
    if (!content.trim()) errors.push(`${path.relative(root, reportDir)}: full.md is empty`);
    if (counters.table_blocks > 0 && !content.includes("<table") && !content.includes("| ---")) {
      warnings.push(`${path.relative(root, reportDir)}: tables detected in content_list but no obvious table in full.md`);
    }
  }
}

if (!(await fileExists(root))) {
  console.error(`[FAIL] MinerU corpus root not found: ${root}`);
  process.exit(2);
}

const allFiles = await walk(root);
const summaryFiles = allFiles.filter(file => ["summary.json", "recovery_summary.json"].includes(basenameLower(file)));
counters.summary_files = summaryFiles.length;
for (const file of summaryFiles) {
  let summary;
  try { summary = await readJson(file); }
  catch (error) { errors.push(`${path.relative(root, file)}: invalid JSON (${error.message})`); continue; }
  for (const item of asArray(summary?.results)) {
    counters.summary_results += 1;
    const state = String(item?.state || "").toLowerCase();
    if (state === "done") counters.summary_done += 1;
    else if (state === "partial") counters.summary_partial += 1;
    else if (state === "failed") counters.summary_failed += 1;
    else warnings.push(`${path.relative(root, file)}: unknown result state ${state || "(empty)"}`);
    if (state === "partial" && !Array.isArray(item?.missing_parts)) warnings.push(`${path.relative(root, file)}: partial result missing missing_parts details`);
  }
}

const reportDirs = [];
for (const file of allFiles) {
  if (basenameLower(file) !== "full.md") continue;
  reportDirs.push(path.dirname(file));
}
for (const dir of reportDirs) await inspectReportDir(dir);

if (counters.summary_partial || counters.summary_failed) {
  errors.push(`MinerU summary has partial=${counters.summary_partial}, failed=${counters.summary_failed}; do not ingest as complete evidence`);
}

console.log(JSON.stringify({ root, counters, warnings, errors }, null, 2));
if (errors.length) process.exitCode = 1;
