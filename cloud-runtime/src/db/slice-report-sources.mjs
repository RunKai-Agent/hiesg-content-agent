import fs from "node:fs/promises";
import path from "node:path";
import {
  InvalidEvidenceSourceError,
  UnsupportedEvidenceSourceError,
} from "./evidence-slicer.mjs";
import { sliceReportSourceFile } from "./evidence-file-slicer.mjs";

// 默认只读取 JSONL、切片并写出 JSONL，不连接数据库。
// --apply 会先按 report_sources.id 从数据库重新读取权威内容，再在一个事务中幂等写入 evidence_spans。
const args = process.argv.slice(2);
const argValue = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const hasFlag = name => args.includes(name);
const inputFile = argValue("--input");
const outputFile = argValue("--out");
const apply = hasFlag("--apply");
const maxSegmentChars = Number(argValue("--max-segment-chars") || 1800);
const minSegmentChars = Number(argValue("--min-segment-chars") || 4);
const pythonBin = argValue("--python");

if (!inputFile) {
  console.error("用法：node slice-report-sources.mjs --input <report_sources.jsonl> [--out <evidence_spans.jsonl>] [--python <python>] [--apply]");
  process.exit(2);
}

const readJsonl = async file => {
  const raw = await fs.readFile(path.resolve(file), "utf8");
  const errors = [];
  const rows = [];
  raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).forEach((line, index) => {
    try { rows.push(JSON.parse(line)); }
    catch (error) { errors.push(`第 ${index + 1} 行 JSON 无法解析：${error.message}`); }
  });
  if (errors.length) throw new Error(errors.join("\n"));
  return rows;
};

const writeJsonl = async (file, rows) => {
  const resolved = path.resolve(file);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, rows.map(row => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""), "utf8");
  return resolved;
};

const uuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(String(value || ""));
const identityOf = row => String(row?.id || row?.source_id || row?.sourceId || row?.report_source_id || "").trim();

const processSources = async sources => {
  const spans = [];
  const skipped = [];
  const failures = [];
  const seen = new Set();
  for (const source of sources) {
    const sourceId = identityOf(source);
    if (sourceId && seen.has(sourceId)) {
      skipped.push({ source_id: sourceId, reason: "duplicate_source_id_in_input" });
      continue;
    }
    if (sourceId) seen.add(sourceId);
    try {
      const parsed = await sliceReportSourceFile(source, { maxSegmentChars, minSegmentChars, pythonBin });
      if (!parsed.spans.length) skipped.push({ source_id: sourceId, reason: "empty_or_below_minimum_text", warnings: parsed.warnings || [] });
      spans.push(...parsed.spans);
      for (const warning of parsed.warnings || []) skipped.push({ source_id: sourceId, reason: "parser_warning", warning });
    } catch (error) {
      const reason = error instanceof UnsupportedEvidenceSourceError ? "unsupported_source_type" : error instanceof InvalidEvidenceSourceError ? "invalid_source" : "slice_failed";
      skipped.push({ source_id: sourceId, reason, extension: error.extension || source?.file_type || source?.fileType || "", message: error.message });
      if (!(error instanceof UnsupportedEvidenceSourceError)) failures.push({ source_id: sourceId, message: error.message });
    }
  }
  return { spans, skipped, failures };
};

const inputSources = await readJsonl(inputFile);
let result = await processSources(inputSources);
console.log(`[EVIDENCE] 已读取 ${inputSources.length} 条 report_sources 记录`);
console.log(`[EVIDENCE] 可生成 ${result.spans.length} 条证据切片，跳过 ${result.skipped.length} 条，错误 ${result.failures.length} 条`);
if (result.skipped.some(row => row.reason === "parser_warning")) console.log("[EVIDENCE] 部分资料存在解析提示；无可靠定位的页面/段落已跳过，不会伪造证据坐标。");

if (outputFile) {
  const resolved = await writeJsonl(outputFile, result.spans);
  console.log(`[EVIDENCE] 已写出 ${resolved}`);
}

if (result.failures.length) {
  console.error("[EVIDENCE] 存在不可忽略的输入错误，停止后续写入：", result.failures);
  process.exitCode = 1;
} else if (apply) {
  const ids = [...new Set(inputSources.map(identityOf).filter(Boolean))];
  if (!ids.length || ids.some(id => !uuid(id))) {
    console.error("[EVIDENCE] --apply 要求所有 source_id 都是合法 UUID；仅生成 JSONL 时可使用任意本地 ID。");
    process.exitCode = 1;
  } else {
    const { default: POOL } = await import("./pool.mjs");
    const client = await POOL.connect();
    try {
      // 使用数据库中的 report_id/user_id/file_type/extracted_text，防止输入 JSONL 伪造归属或文本。
      const authoritative = await client.query(
        "SELECT id, report_id, user_id, file_name, file_type, extracted_text FROM report_sources WHERE id = ANY($1::uuid[])",
        [ids],
      );
      const found = new Map(authoritative.rows.map(row => [String(row.id), row]));
      const missing = ids.filter(id => !found.has(id));
      if (missing.length) throw new Error(`数据库中不存在 ${missing.length} 条 report_sources：${missing.slice(0, 5).join(", ")}`);
      const authoritativeSources = ids.map(id => found.get(id));
      result = await processSources(authoritativeSources);
      if (result.failures.length) throw new Error(`数据库权威资料切片失败：${JSON.stringify(result.failures.slice(0, 5))}`);
      await client.query("BEGIN");
      for (const span of result.spans) {
        await client.query(
          `INSERT INTO evidence_spans
             (record_id, report_source_id, user_id, report_id, segment_index, page_number, table_reference, section_heading, evidence_type, excerpt, locator, content_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           ON CONFLICT (report_source_id, segment_index, content_hash) DO UPDATE SET
             user_id = EXCLUDED.user_id,
             report_id = EXCLUDED.report_id,
             page_number = EXCLUDED.page_number,
             table_reference = EXCLUDED.table_reference,
             section_heading = EXCLUDED.section_heading,
             evidence_type = EXCLUDED.evidence_type,
             excerpt = EXCLUDED.excerpt,
             locator = EXCLUDED.locator`,
          [null, span.report_source_id, span.user_id, span.report_id, span.segment_index, span.page_number, span.table_reference, span.section_heading, span.evidence_type, span.excerpt, JSON.stringify(span.locator), span.content_hash],
        );
      }
      await client.query("COMMIT");
      console.log(`[EVIDENCE] 已幂等写入或更新 ${result.spans.length} 条 evidence_spans`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error(`[EVIDENCE] 写入失败，已回滚：${error.message}`);
      process.exitCode = 1;
    } finally {
      client.release();
      await POOL.end();
    }
  }
}
