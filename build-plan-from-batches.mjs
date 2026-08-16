#!/usr/bin/env node
// 从 full-rewrite/batches-v2 的定稿批次重建 hiesg-auto-plan.json。
// key「页码-卡片序号」映射扫描缓存 hiesg-pages.json 中对应披露项；
// 全部生成 append_text，配合覆盖重写（--force / GUI 覆盖模式）即整段替换网页现有正文。

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PAGES_FILE = path.join(ROOT, "hiesg-pages.json");
const BATCH_DIR = path.join(ROOT, "full-rewrite", "batches-v2");
const TARGET_FILE = path.join(ROOT, "hiesg-auto-plan.json");
const BACKUP_DIR = path.join(ROOT, "backups");
const PLACEHOLDER_RE = /(请替换|请填写|待核验|待补充|示例文字|TBD|TODO)/i;
const MAX_CONTENT = 2000;

function clean(value) {
  return String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
}

const pages = JSON.parse((await fs.readFile(PAGES_FILE, "utf8")).replace(/^\uFEFF/, ""));

const batchFiles = (await fs.readdir(BATCH_DIR))
  .filter((name) => name.toLowerCase().endsWith(".json"))
  .sort();
const contents = new Map();
for (const name of batchFiles) {
  const items = JSON.parse((await fs.readFile(path.join(BATCH_DIR, name), "utf8")).replace(/^\uFEFF/, ""));
  if (!Array.isArray(items)) throw new Error(`${name} 不是批次数组。`);
  for (const item of items) {
    const key = clean(item.key);
    const content = String(item.content ?? "").trim();
    if (!/^\d+-\d+$/.test(key)) throw new Error(`${name}：key「${key}」应为「页码-序号」。`);
    if (!content) throw new Error(`${name}/${key}：content 为空。`);
    if (content.length > MAX_CONTENT) throw new Error(`${name}/${key}：正文 ${content.length} 字，超过 ${MAX_CONTENT} 字上限。`);
    if (PLACEHOLDER_RE.test(content)) throw new Error(`${name}/${key}：正文仍含占位或待核验文字。`);
    if (contents.has(key)) throw new Error(`${name}/${key}：key 与其他批次重复。`);
    contents.set(key, content);
  }
}

const operations = [];
for (const page of pages.pages || []) {
  (page.cards || []).forEach((card, index) => {
    const key = `${page.pageIndex}-${index + 1}`;
    const content = contents.get(key);
    if (content === undefined) return;
    contents.delete(key);
    const hash = crypto.createHash("sha256").update(`${key}\u241f${page.pageIndex}\u241f${card.item}`).digest("hex").slice(0, 14);
    operations.push({
      id: `rewrite_${hash}`,
      enabled: true,
      pageIndex: page.pageIndex,
      sectionContains: String(page.section),
      disclosureItemContains: card.item,
      type: "append_text",
      content,
      reviewStatus: "已审核",
      evidence: `正文来自 full-rewrite/batches-v2 定稿批次（key ${key}）；覆盖重写模式下整段替换网页现有内容。`,
      notes: "批次 key 与扫描缓存披露项一一对应；网页卡片顺序变动时请先重新扫描再构建。"
    });
  });
}
if (contents.size) {
  throw new Error(`以下批次 key 在扫描缓存中找不到对应卡片：${[...contents.keys()].join("、")}`);
}

try {
  await fs.access(TARGET_FILE);
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const backupDir = path.join(BACKUP_DIR, stamp);
  await fs.mkdir(backupDir, { recursive: true });
  await fs.copyFile(TARGET_FILE, path.join(backupDir, "hiesg-auto-plan.json"));
  console.log(`旧计划已备份：${path.join(backupDir, "hiesg-auto-plan.json")}`);
} catch {
  // 首次构建时目标不存在，无需备份
}

const plan = {
  $schema: "./hiesg-plan.schema.json",
  version: 1,
  description: `由 full-rewrite/batches-v2（${batchFiles.length} 个批次文件）构建；共 ${operations.length} 项，覆盖第 ${Math.min(...operations.map((o) => o.pageIndex))}–${Math.max(...operations.map((o) => o.pageIndex))} 页；覆盖重写模式下整段替换网页现有正文。`,
  operations
};
await fs.writeFile(TARGET_FILE, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
console.log(`已构建 ${operations.length} 项：${TARGET_FILE}`);
