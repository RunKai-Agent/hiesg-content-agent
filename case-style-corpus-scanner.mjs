#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { acquirePage, launch, loadConfig, navigateToPage } from "./hiesg-content-agent.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(ROOT, "hiesg-case-style-corpus.json");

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

async function readJson(file, fallback) {
  try {
    return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function closeCases(page) {
  const visibleClose = page.locator(".el-dialog__headerbtn:visible,.el-drawer__close-btn:visible").last();
  if (await visibleClose.count()) {
    await visibleClose.click().catch(() => {});
    await page.waitForTimeout(300);
    return;
  }
  await page.keyboard.press("Escape").catch(() => {});
  await page.waitForTimeout(300);
}

async function scanCurrentTopic(page, pageIndex) {
  const section = clean(await page.evaluate(() => {
    const selected = document.querySelector(".el-tree-node.is-current > .el-tree-node__content");
    return selected?.innerText || selected?.textContent || "未命名栏目";
  }));
  const disclosures = await page.locator(".el-card.yy-card").evaluateAll((cards) => cards.map((card) => {
    const text = (card.innerText || "").replace(/\r/g, "");
    return text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1]?.replace(/\s+/g, " ").trim() || "";
  }).filter(Boolean));
  const button = page.getByRole("button", { name: "查看优秀案例", exact: true }).first();
  if (!(await button.count())) {
    console.log(`[CASE_STYLE ${pageIndex}] ${section}：无议题优秀案例入口。`);
    return { pageIndex, section, disclosures, cases: [], status: "no_entry" };
  }
  await button.click();
  await page.waitForTimeout(800);
  const tabs = page.getByRole("tab");
  const tabCount = await tabs.count();
  if (!tabCount) {
    await closeCases(page);
    console.log(`[CASE_STYLE ${pageIndex}] ${section}：案例区为空。`);
    return { pageIndex, section, disclosures, cases: [], status: "empty" };
  }
  const cases = [];
  for (let index = 0; index < tabCount; index += 1) {
    const tab = tabs.nth(index);
    const name = clean(await tab.innerText()) || `案例${index + 1}`;
    await tab.click();
    await page.waitForTimeout(350);
    const descriptions = await page.evaluate(() => [...document.querySelectorAll("textarea[readonly]")]
      .filter((item) => item.offsetParent !== null)
      .map((item) => (item.value || "").replace(/\s+/g, " ").trim())
      .filter(Boolean));
    cases.push({ name, descriptions });
  }
  await closeCases(page);
  const paragraphs = cases.reduce((sum, item) => sum + item.descriptions.length, 0);
  console.log(`[CASE_STYLE ${pageIndex}] ${section}：${cases.length} 个案例，${paragraphs} 段文字。`);
  return { pageIndex, section, disclosures, cases, status: "ok" };
}

async function main() {
  const args = parseArgs(process.argv);
  const fromPage = Number(args.fromPage || 1);
  const toPage = Number(args.toPage || fromPage);
  if (!Number.isInteger(fromPage) || !Number.isInteger(toPage) || fromPage < 1 || fromPage > toPage) {
    throw new Error("页码范围无效。");
  }
  const existing = await readJson(OUTPUT, { version: 1, topics: [] });
  const byPage = new Map((existing.topics || []).map((item) => [Number(item.pageIndex), item]));
  const config = await loadConfig({ fromPage, toPage });
  const context = await launch(config);
  try {
    const page = await acquirePage(context, config);
    for (let pageIndex = fromPage; pageIndex <= toPage; pageIndex += 1) {
      if (!args.force && byPage.get(pageIndex)?.status === "ok") {
        console.log(`[CASE_STYLE ${pageIndex}] 已复用案例风格缓存。`);
        continue;
      }
      await navigateToPage(page, config, pageIndex);
      await page.waitForTimeout(Math.max(500, config.navigationDelayMs));
      const topic = await scanCurrentTopic(page, pageIndex);
      byPage.set(pageIndex, { ...topic, capturedAt: new Date().toISOString() });
      const document = {
        version: 1,
        capturedAt: new Date().toISOString(),
        source: "HiESG登录后可见的议题优秀案例；仅提取写作结构和语气，不复制原文或案例事实",
        topics: [...byPage.values()].sort((left, right) => left.pageIndex - right.pageIndex)
      };
      await fs.writeFile(OUTPUT, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    }
  } finally {
    await context.close();
  }
  const finalDocument = await readJson(OUTPUT, { topics: [] });
  const covered = (finalDocument.topics || []).filter((item) => item.status === "ok").length;
  console.log(`案例风格库已更新：已覆盖 ${covered} 页。`);
  console.log(`案例风格库：${OUTPUT}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
