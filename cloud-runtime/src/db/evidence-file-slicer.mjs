import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  DEFAULT_MAX_BINARY_BYTES,
  EXTENSION_POINTS,
  SUPPORTED_EXTENSIONS,
  InvalidEvidenceSourceError,
  UnsupportedEvidenceSourceError,
  assessEvidenceParseQuality,
  sliceParsedParagraphs,
  sliceReportSource,
  sourceIdentity,
} from "./evidence-slicer.mjs";

export const BINARY_EXTENSIONS = new Set(["pdf", "docx", "xlsx"]);
const PARSER_SCRIPT = fileURLToPath(new URL("./evidence-binary-parser.py", import.meta.url));
const DEFAULT_TIMEOUT_MS = 45_000;

export class BinaryEvidenceParserError extends Error {
  constructor(message, cause = null) {
    super(message);
    this.name = "BinaryEvidenceParserError";
    this.code = "BINARY_PARSER_FAILED";
    this.cause = cause;
  }
}

function binaryBase64From(source) {
  const candidate = source?.file_data_base64
    ?? source?.fileDataBase64
    ?? source?.content_base64
    ?? source?.contentBase64
    ?? source?.data_base64
    ?? source?.dataBase64
    ?? "";
  const value = String(candidate || "").trim();
  if (!value) return "";
  return value.startsWith("data:") ? value.slice(value.indexOf(",") + 1) : value;
}

async function readBinarySource(source, maxBytes) {
  const encoded = binaryBase64From(source);
  if (encoded) {
    const bytes = Buffer.from(encoded, "base64");
    // Re-encode to reject malformed base64 that Buffer silently tolerates.
    if (bytes.length === 0 || bytes.toString("base64").replace(/=+$/u, "") !== encoded.replace(/\s+/gu, "").replace(/=+$/u, "")) {
      throw new InvalidEvidenceSourceError("二进制资料的 base64 内容无效");
    }
    if (bytes.length > maxBytes) throw new InvalidEvidenceSourceError(`二进制资料超过 ${maxBytes} 字节上限`);
    return bytes;
  }
  const localPath = source?.file_path ?? source?.local_path ?? source?.filePath ?? source?.path;
  if (!localPath) {
    const error = new InvalidEvidenceSourceError("PDF/DOCX/XLSX dry-run 需要 file_path/local_path 或 file_data_base64；拒绝使用无定位的 extracted_text");
    error.code = "MISSING_BINARY";
    throw error;
  }
  const resolved = path.resolve(String(localPath));
  const metadata = await stat(resolved).catch(error => {
    const wrapped = new InvalidEvidenceSourceError(`读取二进制资料失败：${error.message}`);
    wrapped.code = "BINARY_FILE_NOT_FOUND";
    throw wrapped;
  });
  if (!metadata.isFile()) throw new InvalidEvidenceSourceError(`资料路径不是文件：${resolved}`);
  if (metadata.size > maxBytes) throw new InvalidEvidenceSourceError(`二进制资料超过 ${maxBytes} 字节上限`);
  return readFile(resolved);
}

function runPythonParser(bytes, extension, options = {}) {
  const python = String(options.pythonBin || process.env.PYTHON_BIN || process.env.PYTHON_EXECUTABLE || "python3");
  const timeoutMs = Math.max(1_000, Number(options.parserTimeoutMs || DEFAULT_TIMEOUT_MS));
  const encoded = bytes.toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn(python, [PARSER_SCRIPT, "--format", extension], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
      const error = new BinaryEvidenceParserError(`二进制解析超过 ${timeoutMs}ms，已跳过 ${extension} 资料`);
      error.code = "BINARY_PARSER_TIMEOUT";
      finishReject(error);
    }, timeoutMs);
    const finishResolve = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const finishReject = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => finishReject(new BinaryEvidenceParserError(`启动二进制解析器失败：${error.message}`, error)));
    child.on("close", code => {
      if (settled) return;
      if (code !== 0) {
        finishReject(new BinaryEvidenceParserError(`二进制解析器退出码 ${code}：${stderr.trim() || "无错误输出"}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.units) || !Array.isArray(parsed.warnings)) {
          throw new Error("解析器返回结构不完整");
        }
        finishResolve(parsed);
      } catch (error) {
        finishReject(new BinaryEvidenceParserError(`二进制解析器返回非法 JSON：${error.message}`));
      }
    });
    child.stdin.end(encoded);
  });
}

/**
 * Slice one text or binary report source locally. Binary formats require the
 * original bytes so that the returned evidence has trustworthy coordinates.
 * This function does not perform any database I/O.
 */
export async function sliceReportSourceFile(source, options = {}) {
  const { extension } = sourceIdentity(source);
  if (SUPPORTED_EXTENSIONS.has(extension)) {
    const spans = sliceReportSource(source, options);
    const warnings = [];
    return { spans, warnings, quality: assessEvidenceParseQuality({ source, spans, warnings }) };
  }
  if (!BINARY_EXTENSIONS.has(extension) || !EXTENSION_POINTS.has(extension)) throw new UnsupportedEvidenceSourceError(extension);
  const requestedMaxBytes = Number(options.maxBinaryBytes || DEFAULT_MAX_BINARY_BYTES);
  const maxBytes = Number.isFinite(requestedMaxBytes) && requestedMaxBytes > 0 ? requestedMaxBytes : DEFAULT_MAX_BINARY_BYTES;
  const bytes = await readBinarySource(source, maxBytes);
  const parsed = await runPythonParser(bytes, extension, options);
  const spans = parsed.ok === false && parsed.units.length === 0
    ? []
    : sliceParsedParagraphs(source, parsed.units, extension, options);
  const parserError = parsed.error || null;
  return { spans, warnings: parsed.warnings, parserError, quality: assessEvidenceParseQuality({ source, spans, warnings: parsed.warnings, error: parserError }) };
}

export async function sliceReportSourceFiles(sources, options = {}) {
  const all = [];
  const warnings = [];
  const quality = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const identity = sourceIdentity(source);
    try {
      const result = await sliceReportSourceFile(source, options);
      all.push(...result.spans);
      quality.push({ source_id: identity.sourceId, ...result.quality });
      for (const warning of result.warnings || []) warnings.push({ source_id: identity.sourceId, warning });
      if (result.parserError) warnings.push({ source_id: identity.sourceId, warning: result.parserError });
    } catch (error) {
      warnings.push({ source_id: identity.sourceId, warning: error.code || "SOURCE_SKIPPED", detail: error.message });
      quality.push({ source_id: identity.sourceId, ...assessEvidenceParseQuality({ source, spans: [], warnings: [error.code || "SOURCE_SKIPPED"], error }) });
    }
  }
  all.sort((a, b) => String(a.report_source_id).localeCompare(String(b.report_source_id)) || a.segment_index - b.segment_index);
  return { spans: all, warnings, quality };
}
