// Task 1：建立 100 份原始 PDF 的直用注册表。
// 权威源为 report_manifest.jsonl，但 SHA-256 与字节数一律重新计算，不信任清单自述。
// 用法：node build-report-source-registry.mjs [--source-dir <dir>] [--out <file>] [--limit N]

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

function argValue(flag, fallback = "") {
  const index = process.argv.indexOf(flag);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const DEFAULT_SOURCE = path.join(
  repoRoot,
  "ESG_DeepResearch_Package_2026-08-29/ESG报告采集器/ESG报告采集器/esg_report_crawler/data-100-20260830-v2"
);
const sourceDir = path.resolve(argValue("--source-dir", DEFAULT_SOURCE));
const outFile = path.resolve(argValue("--out", path.join(repoRoot, "tasks/mainline-20260831/data/report-source-registry.jsonl")));
const limitRaw = Number(argValue("--limit", "0"));
const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 0;

const manifestPath = path.join(sourceDir, "manifests/report_manifest.jsonl");
const summaryPath = path.join(sourceDir, "summary.csv");

if (!fs.existsSync(manifestPath)) {
  console.error(`[REGISTRY] 找不到 manifest：${manifestPath}`);
  process.exit(2);
}

const raw = await fsp.readFile(manifestPath, "utf8");
const manifest = raw
  .split(/\r?\n/u)
  .map(line => line.trim())
  .filter(Boolean)
  .map((line, index) => {
    try { return JSON.parse(line); }
    catch (error) { throw new Error(`manifest 第 ${index + 1} 行无法解析：${error.message}`); }
  });

const text = value => String(value ?? "").trim();

// 清单里的 local_path 是 Windows 反斜杠写法，统一成正斜杠以保证 Linux 部署可用。
function toPosixRelative(value) {
  return text(value).replace(/\\/gu, "/").replace(/^\.\//u, "");
}

async function sha256Of(filePath) {
  const hash = crypto.createHash("sha256");
  const handle = await fsp.open(filePath, "r");
  try {
    const stream = handle.createReadStream();
    for await (const chunk of stream) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

const targets = limit ? manifest.slice(0, limit) : manifest;
const rows = [];
const problems = [];
const summaryIndex = new Map();

// RFC4180 解析：字段可能被双引号包裹，且内部可含逗号、换行和转义双引号。
// 早期版本直接按逗号切分，遇到含逗号的字段会整体错位，导致误报「未命中 CSV」。
function parseCsvLine(line) {
  const cells = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') { current += '"'; i += 1; }
        else inQuotes = false;
      } else current += char;
    } else if (char === '"') inQuotes = true;
    else if (char === ",") { cells.push(current); current = ""; }
    else current += char;
  }
  cells.push(current);
  return cells.map(cell => cell.trim());
}

if (fs.existsSync(summaryPath)) {
  const csv = await fsp.readFile(summaryPath, "utf8");
  const lines = csv.replace(/^﻿/u, "").split(/\r?\n/u).filter(Boolean);
  const header = parseCsvLine(lines[0]);
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const record = {};
    header.forEach((key, index) => { record[key] = cells[index] ?? ""; });
    if (record.sha256) summaryIndex.set(text(record.sha256).toLowerCase(), record);
  }
  console.log(`[REGISTRY] summary.csv 数据行 ${lines.length - 1} 条，已建索引 ${summaryIndex.size} 条`);
}

console.log(`[REGISTRY] manifest 记录 ${manifest.length} 条，本次处理 ${targets.length} 条`);
console.log(`[REGISTRY] 源目录：${sourceDir}`);

let processed = 0;
for (const record of targets) {
  processed += 1;
  const relative = toPosixRelative(record.local_path);
  const absolute = path.join(sourceDir, relative);
  const declaredSha = text(record.sha256).toLowerCase();
  const declaredBytes = Number(record.bytes ?? 0);

  const row = {
    report_source_id: `RS-${declaredSha.slice(0, 16)}`,
    company_id: text(record.company_id),
    company_name: text(record.company_name),
    industry: text(record.industry),
    market: text(record.market),
    region: text(record.region),
    report_year: text(record.report_year),
    source_type: text(record.source_type),
    file_name: path.posix.basename(relative),
    relative_path: relative,
    source_dir_marker: path.basename(sourceDir),
    content_type: text(record.content_type),
    quality_score: Number(record.quality_score ?? 0),
    quality_evidence: text(record.quality_evidence),
    source_url: text(record.source_url || record.final_url),
    downloaded_at: text(record.downloaded_at),
    declared_usage_status: text(record.usage_status),
    declared_sha256: declaredSha,
    declared_bytes: declaredBytes,
  };

  if (!fs.existsSync(absolute)) {
    row.exists_on_disk = false;
    row.actual_bytes = 0;
    row.actual_sha256 = "";
    row.size_match = false;
    row.sha_match = false;
    problems.push(`文件缺失：${relative}`);
  } else {
    const stat = await fsp.stat(absolute);
    row.exists_on_disk = true;
    row.actual_bytes = stat.size;
    row.actual_sha256 = await sha256Of(absolute);
    row.size_match = stat.size === declaredBytes;
    row.sha_match = row.actual_sha256 === declaredSha;
    if (!row.size_match) problems.push(`字节数不符：${relative}（清单 ${declaredBytes}，实际 ${stat.size}）`);
    if (!row.sha_match) problems.push(`SHA-256 不符：${relative}`);
  }

  const csvRow = summaryIndex.get(declaredSha);
  row.in_summary_csv = Boolean(csvRow);

  // 主线 v2：不再以许可证复核、release gate 或 MinerU 状态阻断检索与训练。
  // 原 usage_status 仅保留为诊断字段，不参与准入判断。
  row.content_layer = "corporate_report";
  row.retrieval_policy = "retrieval_allowed";
  row.training_policy = "style_candidate";
  row.parser_route = "native_pdf_or_lightweight_page_text";
  row.mineru_dependent = false;
  row.ingested_at = new Date().toISOString();

  rows.push(row);
  if (processed % 20 === 0) console.log(`[REGISTRY] 已校验 ${processed}/${targets.length}`);
}

const uniqueCompanies = new Set(rows.map(row => row.company_id)).size;
const uniqueSha = new Set(rows.map(row => row.actual_sha256).filter(Boolean)).size;
const existsCount = rows.filter(row => row.exists_on_disk).length;
const shaMatchCount = rows.filter(row => row.sha_match).length;
const sizeMatchCount = rows.filter(row => row.size_match).length;
const inCsvCount = rows.filter(row => row.in_summary_csv).length;

function tally(key) {
  const map = new Map();
  for (const row of rows) map.set(row[key] || "(空)", (map.get(row[key] || "(空)") || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

await fsp.mkdir(path.dirname(outFile), { recursive: true });
await fsp.writeFile(outFile, rows.map(row => JSON.stringify(row)).join("\n") + "\n", "utf8");

console.log("\n================ 校验结果 ================");
console.log(`注册表行数        : ${rows.length}`);
console.log(`文件存在          : ${existsCount}/${rows.length}`);
console.log(`SHA-256 匹配      : ${shaMatchCount}/${rows.length}`);
console.log(`字节数匹配        : ${sizeMatchCount}/${rows.length}`);
console.log(`唯一公司          : ${uniqueCompanies}`);
console.log(`唯一 SHA-256      : ${uniqueSha}`);
console.log(`命中 summary.csv  : ${inCsvCount}/${rows.length}`);
console.log("\n行业分布：");
for (const [key, value] of tally("industry")) console.log(`  ${key}: ${value}`);
console.log("市场分布：");
for (const [key, value] of tally("market")) console.log(`  ${key}: ${value}`);
console.log("报告年度：");
for (const [key, value] of tally("report_year")) console.log(`  ${key}: ${value}`);
const totalBytes = rows.reduce((sum, row) => sum + (row.actual_bytes || 0), 0);
console.log(`\n总体积：${totalBytes} 字节（${(totalBytes / 1024 ** 3).toFixed(2)} GB）`);

if (problems.length) {
  console.log(`\n发现 ${problems.length} 个问题：`);
  for (const problem of problems.slice(0, 40)) console.log(`  - ${problem}`);
  if (problems.length > 40) console.log(`  ... 其余 ${problems.length - 40} 条已省略`);
} else {
  console.log("\n未发现问题。");
}

console.log(`\n[REGISTRY] 已写出：${outFile}`);

const pass = rows.length === 100 && existsCount === 100 && shaMatchCount === 100
  && sizeMatchCount === 100 && uniqueCompanies === 100 && uniqueSha === 100;
console.log(pass ? "[REGISTRY] 验收：通过（100/100/100/100/100/100）" : "[REGISTRY] 验收：未通过");
process.exitCode = pass ? 0 : 1;
