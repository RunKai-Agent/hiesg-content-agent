import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { mineruEvidenceConfig } from "../config/mineru-evidence.config.mjs";
import { sliceParsedParagraphs, sliceReportSource, sourceIdentity } from "./evidence-slicer.mjs";

// This adapter is intentionally local-only.  It consumes MinerU's downloaded
// full.md/content_list artifacts and never calls MinerU or a database.
export const MINERU_ADAPTER_VERSION = "mineru-local-v1";
const CONTENT_LIST_CANDIDATES = mineruEvidenceConfig.contentListCandidates;

export class MineruEvidenceAdapterError extends Error {
  constructor(message, code = "MINERU_OUTPUT_INVALID", cause = null) {
    super(message);
    this.name = "MineruEvidenceAdapterError";
    this.code = code;
    this.cause = cause;
  }
}

const textOf = value => String(value ?? "");
const cleanText = value => textOf(value)
  .replace(/<!--\s*image[^>]*-->/giu, " ")
  .replace(/<br\s*\/?>/giu, " ")
  .replace(/<[^>]+>/gu, " ")
  .replace(/&nbsp;/giu, " ")
  .replace(/&amp;/giu, "&")
  .replace(/&lt;/giu, "<")
  .replace(/&gt;/giu, ">")
  .replace(/&quot;/giu, '"')
  .replace(/&#39;|&apos;/giu, "'")
  .replace(/[ \t\f\v\r\n]+/gu, " ")
  .trim();

const markdownHeading = value => {
  const match = textOf(value).match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/u);
  return match ? cleanText(match[1]) : "";
};

const isFiniteNumber = value => typeof value === "number" && Number.isFinite(value);

function hashBytes(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sourceHashOf(source) {
  for (const key of ["source_hash", "sourceHash", "source_sha256", "sourceSha256", "file_hash", "fileHash", "file_sha256", "fileSha256"]) {
    const value = textOf(source?.[key]).trim();
    if (/^[0-9a-f]{64}$/iu.test(value)) return value.toLowerCase();
    if (value) return value;
  }
  return "";
}

function outputRootOf(source, options) {
  const candidate = options.outputDir
    ?? options.mineruOutputDir
    ?? source?.mineru_output_dir
    ?? source?.mineruOutputDir
    ?? source?.mineru_dir
    ?? source?.mineruDir;
  return candidate ? path.resolve(String(candidate)) : "";
}

async function readArtifact(filePath, label, required = false) {
  if (!filePath) {
    if (required) throw new MineruEvidenceAdapterError(`缺少 MinerU ${label} 文件路径`);
    return null;
  }
  try {
    const bytes = await fs.readFile(filePath);
    return { path: filePath, bytes, text: bytes.toString("utf8"), sha256: hashBytes(bytes) };
  } catch (error) {
    if (!required && error?.code === "ENOENT") return null;
    throw new MineruEvidenceAdapterError(`读取 MinerU ${label} 失败：${error.message}`, "MINERU_OUTPUT_READ_FAILED", error);
  }
}

async function locateArtifacts(source, options) {
  const root = outputRootOf(source, options);
  const fullMdCandidate = options.fullMdPath
    ?? options.full_md_path
    ?? source?.mineru_full_md_path
    ?? source?.mineruFullMdPath
    ?? (root ? path.join(root, "full.md") : "");
  const fullMdPath = fullMdCandidate ? path.resolve(String(fullMdCandidate)) : "";
  const explicitContentListPath = options.contentListPath
    ?? options.content_list_path
    ?? source?.mineru_content_list_path
    ?? source?.mineruContentListPath;
  let contentListPath = explicitContentListPath ? path.resolve(String(explicitContentListPath)) : "";
  if (!contentListPath && root) {
    for (const candidate of CONTENT_LIST_CANDIDATES) {
      const candidatePath = path.join(root, candidate);
      try {
        await fs.access(candidatePath);
        contentListPath = candidatePath;
        break;
      } catch {
        // Try the next MinerU naming variant.
      }
    }
    if (!contentListPath) {
      const entries = await fs.readdir(root).catch(() => []);
      const generated = entries
        .filter(name => /(?:^|_)content_list(?:_v2)?\.json$/iu.test(name))
        .sort((a, b) => a.localeCompare(b));
      if (generated.length) contentListPath = path.join(root, generated[0]);
    }
  }
  const fullMd = await readArtifact(fullMdPath, "full.md");
  const contentList = await readArtifact(contentListPath, "content_list", false);
  return { fullMd, contentList, root };
}

function tableRowsToText(value) {
  const raw = textOf(value);
  const rows = raw.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/giu) || [];
  if (!rows.length) return cleanText(raw);
  return rows.map(row => {
    const cells = row.match(/<(?:td|th)\b[^>]*>[\s\S]*?<\/(?:td|th)>/giu) || [];
    return cells.map(cell => cleanText(cell)).filter(Boolean).join("；");
  }).filter(Boolean).join("\n");
}

function contentListItems(parsed) {
  if (Array.isArray(parsed)) return parsed;
  for (const key of ["content_list", "contentList", "data", "items", "blocks"]) {
    if (Array.isArray(parsed?.[key])) return parsed[key];
  }
  throw new MineruEvidenceAdapterError("MinerU content_list 必须是数组或包含数组字段", "MINERU_OUTPUT_INVALID");
}

function blockType(block) {
  return textOf(block?.type ?? block?.block_type ?? block?.blockType).toLowerCase();
}

function blockPage(block) {
  if (isFiniteNumber(block?.page_idx) && block.page_idx >= 0) return { pageNumber: Math.floor(block.page_idx) + 1, pageIndex: Math.floor(block.page_idx) };
  if (isFiniteNumber(block?.pageIndex) && block.pageIndex >= 0) return { pageNumber: Math.floor(block.pageIndex) + 1, pageIndex: Math.floor(block.pageIndex) };
  if (isFiniteNumber(block?.page_number) && block.page_number > 0) return { pageNumber: Math.floor(block.page_number), pageIndex: Math.floor(block.page_number) - 1 };
  if (isFiniteNumber(block?.pageNumber) && block.pageNumber > 0) return { pageNumber: Math.floor(block.pageNumber), pageIndex: Math.floor(block.pageNumber) - 1 };
  return { pageNumber: null, pageIndex: null };
}

function isHeading(block, text) {
  const type = blockType(block);
  if (["title", "heading", "header", "section", "section_header"].some(value => type.includes(value))) return true;
  if (Number.isInteger(block?.text_level) && block.text_level > 0) return true;
  if (Number.isInteger(block?.textLevel) && block.textLevel > 0) return true;
  return Boolean(markdownHeading(text));
}

function blockText(block) {
  const type = blockType(block);
  const tableBody = block?.table_body ?? block?.tableBody ?? block?.html;
  if (type.includes("table") || tableBody) return tableRowsToText(tableBody ?? block?.text ?? block?.content);
  return cleanText(block?.text ?? block?.content ?? block?.markdown ?? block?.value);
}

function isTable(block, text) {
  const type = blockType(block);
  return type.includes("table") || Boolean(block?.table_body ?? block?.tableBody ?? block?.table_id ?? block?.tableId) || /<table\b/iu.test(textOf(block?.html ?? ""));
}

function unitsFromContentList(parsed, source, sourceHash, warnings) {
  const blocks = contentListItems(parsed);
  const units = [];
  let sectionHeading = "";
  let tableIndex = 0;
  blocks.forEach((block, blockIndex) => {
    if (!block || typeof block !== "object") {
      warnings.push(`content_list_block_${blockIndex + 1}_invalid`);
      return;
    }
    const text = blockText(block);
    if (!text) return;
    if (isHeading(block, text)) {
      sectionHeading = markdownHeading(text) || text;
      return;
    }
    const table = isTable(block, text);
    if (table) tableIndex += 1;
    const page = blockPage(block);
    const tableId = table
      ? textOf(block.table_id ?? block.tableId ?? block.id).trim() || `table_${tableIndex}`
      : "";
    const locator = {
      source_coordinate: "mineru_content_list",
      block_index: blockIndex,
      page_idx: page.pageIndex,
      bbox: Array.isArray(block.bbox) ? block.bbox : (block.bounding_box ?? block.boundingBox ?? null),
      content_list_type: blockType(block) || "text",
      source_hash: sourceHash || null,
      mineru_adapter_version: MINERU_ADAPTER_VERSION,
    };
    if (table) {
      locator.table_index = tableIndex;
      locator.table_id = tableId;
      if (block.table_caption || block.tableCaption) locator.table_caption = cleanText(block.table_caption ?? block.tableCaption);
    }
    units.push({
      text,
      page_number: page.pageNumber,
      table_reference: table ? tableId : null,
      evidence_type: table ? "report_source_table" : "report_source_text",
      section_heading: sectionHeading,
      locator,
    });
  });
  if (!units.length) warnings.push("content_list_no_extractable_blocks");
  return units;
}

function decorateSpans(spans, source, sourceHash, artifacts, coordinate) {
  return spans.map(span => ({
    ...span,
    locator: {
      ...span.locator,
      source_coordinate: coordinate === "mineru_full_md" ? "mineru_full_md" : span.locator.source_coordinate,
      source_hash: sourceHash || null,
      mineru_full_md_sha256: artifacts.fullMd?.sha256 || null,
      mineru_content_list_sha256: artifacts.contentList?.sha256 || null,
      mineru_coordinate_source: coordinate,
    },
  }));
}

function summaryFor(spans) {
  return {
    total: spans.length,
    text: spans.filter(span => span.evidence_type === "report_source_text").length,
    table: spans.filter(span => span.evidence_type === "report_source_table").length,
    pages: [...new Set(spans.map(span => span.page_number).filter(page => Number.isInteger(page)))].sort((a, b) => a - b),
  };
}

/**
 * Convert a downloaded MinerU output directory to an evidence_spans preview.
 * The function is always read-only; `apply` is rejected rather than silently
 * writing to a database.  `content_list` is preferred for page/table coords,
 * while full.md is a no-page-coordinate fallback.
 */
export async function previewMineruEvidence(source, options = {}) {
  const effectiveOptions = { ...mineruEvidenceConfig, ...options };
  const result = {
    ok: false,
    dry_run: true,
    adapter_version: MINERU_ADAPTER_VERSION,
    source_id: sourceIdentity(source || {}).sourceId,
    report_id: sourceIdentity(source || {}).reportId,
    source_hash: sourceHashOf(source),
    spans: [],
    warnings: [],
    artifacts: { full_md_sha256: null, content_list_sha256: null },
    summary: summaryFor([]),
  };
  if (effectiveOptions.apply) {
    result.error = { code: "MINERU_WRITE_DISABLED", message: "MinerU 适配器只生成 dry-run 预览，不支持数据库写入" };
    return result;
  }
  try {
    const artifacts = await locateArtifacts(source || {}, effectiveOptions);
    result.artifacts = {
      full_md_sha256: artifacts.fullMd?.sha256 || null,
      content_list_sha256: artifacts.contentList?.sha256 || null,
      full_md_path: artifacts.fullMd?.path || null,
      content_list_path: artifacts.contentList?.path || null,
    };
    if (!result.source_hash) {
      const sourcePath = source?.file_path ?? source?.local_path ?? source?.filePath ?? source?.path;
      if (sourcePath) {
        try { result.source_hash = hashBytes(await fs.readFile(path.resolve(String(sourcePath)))); }
        catch { result.warnings.push("source_hash_unavailable"); }
      } else result.warnings.push("source_hash_missing");
    }
    if (!artifacts.fullMd && !artifacts.contentList) throw new MineruEvidenceAdapterError("MinerU 输出中缺少 full.md 和 content_list.json", "MINERU_OUTPUT_MISSING");

    let spans = [];
    let usedCoordinateSource = "mineru_content_list";
    if (artifacts.contentList) {
      let parsed;
      try { parsed = JSON.parse(artifacts.contentList.text); }
      catch (error) {
        result.warnings.push(`content_list_invalid_json:${error.message}`);
        throw new MineruEvidenceAdapterError("MinerU content_list JSON 无法解析，拒绝生成预览", "MINERU_OUTPUT_INVALID", error);
      }
      const units = unitsFromContentList(parsed, source, result.source_hash, result.warnings);
      if (units.length) spans = sliceParsedParagraphs(source, units, sourceIdentity(source).extension || "pdf", effectiveOptions);
      else if (artifacts.fullMd) result.warnings.push("fallback_to_full_md_without_page_coordinates");
    }
    if (!spans.length && artifacts.fullMd) {
      usedCoordinateSource = "mineru_full_md";
      result.warnings.push("content_list_missing_page_coordinates");
      const markdownSource = {
        ...source,
        file_name: "full.md",
        file_type: "md",
        extracted_text: artifacts.fullMd.text,
      };
      spans = sliceReportSource(markdownSource, effectiveOptions).map(span => ({
        ...span,
        locator: {
          ...span.locator,
          source_file_name: textOf(source?.file_name ?? source?.fileName),
          source_file_type: sourceIdentity(source).extension || "",
        },
      }));
    }
    result.spans = decorateSpans(spans, source, result.source_hash, artifacts, usedCoordinateSource);
    result.summary = summaryFor(result.spans);
    result.ok = true;
    return result;
  } catch (error) {
    result.ok = false;
    result.spans = [];
    result.summary = summaryFor([]);
    result.error = { code: error.code || "MINERU_OUTPUT_INVALID", message: error.message };
    return result;
  }
}

export const adaptMineruEvidence = previewMineruEvidence;
