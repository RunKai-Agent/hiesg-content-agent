#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = path.join(ROOT, "build");
const DEFAULT_TARGET = path.join(ROOT, "hiesg-auto-plan.json");
const DEFAULT_REVIEW = path.join(ROOT, "API已生成内容直接填报清单.md");

function parseArgs(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) result[key] = true;
    else {
      result[key] = next;
      index += 1;
    }
  }
  return result;
}

function clean(value) {
  return String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
}

async function pathExists(file) {
  try {
    await fs.stat(file);
    return true;
  } catch {
    return false;
  }
}

async function latestChunkDir() {
  if (!await pathExists(BUILD_DIR)) return "";
  const entries = await fs.readdir(BUILD_DIR, { withFileTypes: true });
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("hiesg-text-chunks-")) continue;
    const fullPath = path.join(BUILD_DIR, entry.name);
    const stat = await fs.stat(fullPath);
    dirs.push({ fullPath, mtimeMs: stat.mtimeMs });
  }
  dirs.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return dirs[0]?.fullPath || "";
}

async function readJson(file) {
  return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
}

async function planFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^plan_p.*\.json$/i.test(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    const stat = await fs.stat(fullPath);
    const pageMatch = entry.name.match(/^plan_p(\d+)/i);
    files.push({ fullPath, pageIndex: pageMatch ? Number(pageMatch[1]) : Number.MAX_SAFE_INTEGER, mtimeMs: stat.mtimeMs });
  }
  files.sort((left, right) => left.pageIndex - right.pageIndex || left.mtimeMs - right.mtimeMs);
  return files.map((item) => item.fullPath);
}

function operationId(operation) {
  const stable = [
    operation.type,
    operation.pageIndex,
    clean(operation.disclosureItemContains),
    clean(operation.content)
  ].join("\u241f");
  return `api_apply_${crypto.createHash("sha256").update(stable).digest("hex").slice(0, 16)}`;
}

async function main() {
  const args = parseArgs(process.argv);
  const sourceDirRaw = args.sourceDir ? path.resolve(args.sourceDir) : await latestChunkDir();
  const targetFile = path.resolve(args.target || DEFAULT_TARGET);
  const reviewFile = path.resolve(args.review || DEFAULT_REVIEW);
  const approved = Boolean(args.approve);
  const includeFallback = Boolean(args.includeFallback);

  if (!sourceDirRaw || !await pathExists(sourceDirRaw)) {
    throw new Error("没有找到 API 分批生成目录。请先运行分批 API 生成，或用 --source-dir 指定目录。");
  }
  const sourceDir = path.resolve(sourceDirRaw);

  const files = await planFiles(sourceDir);
  if (!files.length) throw new Error(`目录中没有找到 plan_p*.json：${sourceDir}`);

  const operations = [];
  for (const file of files) {
    const plan = await readJson(file);
    for (const operation of plan.operations || []) {
      if (!clean(operation.content)) continue;
      if (!includeFallback && String(operation.id || "").includes("fallback")) continue;
      const next = {
        ...operation,
        id: operationId(operation),
        enabled: approved,
        reviewStatus: approved ? "已审核" : "待审核",
        evidence: operation.evidence || "API已生成并按用户要求进入待填报计划。"
      };
      operations.push(next);
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const operation of operations) {
    const key = [
      operation.pageIndex,
      clean(operation.disclosureItemContains),
      operation.type,
      clean(operation.content)
    ].join("\u241f");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(operation);
  }

  const pages = [...new Set(deduped.map((operation) => Number(operation.pageIndex)).filter(Number.isInteger))]
    .sort((left, right) => left - right);
  const plan = {
    $schema: "./hiesg-plan.schema.json",
    version: 1,
    description: `按用户要求合并已由 API 生成过的正文内容；来源目录 ${path.basename(sourceDir)}；共 ${deduped.length} 项。`,
    operations: deduped
  };
  await fs.writeFile(targetFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

  const review = [
    "# API已生成内容直接填报清单",
    "",
    `- 来源目录：${sourceDir}`,
    `- 合并操作：${deduped.length} 项`,
    `- 启用状态：${approved ? "已审核并启用" : "待审核未启用"}`,
    `- 页码范围：${pages.join("、") || "无"}`,
    "",
    ...deduped.flatMap((operation) => [
      `## 第 ${operation.pageIndex} 页｜${operation.disclosureItemContains}`,
      "",
      `类型：${operation.type}`,
      "",
      operation.content,
      ""
    ])
  ].join("\n");
  await fs.writeFile(reviewFile, review, "utf8");

  console.log(`[MERGE_API_CHUNKS] 合并 ${deduped.length} 项；来源 ${sourceDir}；页码 ${pages.join("、") || "无"}；计划 ${targetFile}`);
  console.log(JSON.stringify({
    sourceDir,
    files: files.length,
    operations: deduped.length,
    approved,
    includeFallback,
    pages,
    plan: targetFile,
    review: reviewFile
  }, null, 2));
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
