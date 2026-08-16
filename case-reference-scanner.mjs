#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { acquirePage, launch, loadConfig, navigateToPage } from "./hiesg-content-agent.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.join(ROOT, "case-references");
const MANIFEST_FILE = path.join(ROOT, "hiesg-case-reference.json");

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

function safeName(value) {
  return clean(value).replace(/[<>:"/\\|?*\x00-\x1F]/g, "-").replace(/\s+/g, "-").slice(0, 70) || "case";
}

function extensionFor(mimeType, url) {
  const fromUrl = path.extname(new URL(url, "https://www.hiesg.com").pathname).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"].includes(fromUrl)) return fromUrl;
  if (mimeType.includes("jpeg")) return ".jpg";
  if (mimeType.includes("gif")) return ".gif";
  if (mimeType.includes("bmp")) return ".bmp";
  if (mimeType.includes("webp")) return ".webp";
  return ".png";
}

async function saveImage(page, source, targetBase) {
  if (source.startsWith("data:")) {
    const match = source.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!match) throw new Error("无法解析案例图片 data URL。");
    const mimeType = match[1] || "image/png";
    const buffer = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]));
    const file = `${targetBase}${extensionFor(mimeType, "image.png")}`;
    await fs.writeFile(file, buffer);
    return { file, mimeType, bytes: buffer.length };
  }
  const response = await page.context().request.get(source, { timeout: 45000 });
  if (!response.ok()) throw new Error(`案例图片下载失败：HTTP ${response.status()}`);
  const mimeType = response.headers()["content-type"] || "image/png";
  const buffer = await response.body();
  const file = `${targetBase}${extensionFor(mimeType, source)}`;
  await fs.writeFile(file, buffer);
  return { file, mimeType, bytes: buffer.length };
}

async function main() {
  const args = parseArgs(process.argv);
  const pageIndex = Number(args.pageIndex);
  const disclosureItem = clean(args.disclosureItem);
  if (!Number.isInteger(pageIndex) || pageIndex < 1) throw new Error("--page-index 必须为正整数。");
  if (!disclosureItem) throw new Error("缺少 --disclosure-item。");
  const config = await loadConfig({ fromPage: pageIndex, toPage: pageIndex });
  const context = await launch(config);
  try {
    const page = await acquirePage(context, config);
    await navigateToPage(page, config, pageIndex);
    const section = clean(await page.evaluate(() => {
      const selected = document.querySelector(".el-tree-node.is-current > .el-tree-node__content");
      return selected?.innerText || selected?.textContent || "未命名栏目";
    }));
    const actualItems = await page.locator(".el-card.yy-card").evaluateAll((cards) => cards.map((card) => {
      const text = (card.innerText || "").replace(/\r/g, "");
      return text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1]?.replace(/\s+/g, " ").trim() || "";
    }).filter(Boolean));
    const matchingItems = actualItems.filter((item) => item === disclosureItem || item.includes(disclosureItem) || disclosureItem.includes(item));
    if (matchingItems.length !== 1) throw new Error(`目标披露项匹配数量为 ${matchingItems.length}，要求恰好为1。当前页披露项：${actualItems.join("｜")}`);
    const matchedDisclosureItem = matchingItems[0];

    const button = page.getByRole("button", { name: "查看优秀案例", exact: true }).first();
    if (!(await button.count())) throw new Error("当前页面未提供“查看优秀案例”。");
    await button.click();
    await page.waitForTimeout(Math.max(600, config.navigationDelayMs));
    const tabs = page.getByRole("tab");
    const tabCount = await tabs.count();
    if (!tabCount) throw new Error("优秀案例区域已打开，但未识别到案例页签。");

    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    const runDir = path.join(OUTPUT_DIR, `p${String(pageIndex).padStart(2, "0")}-${Date.now()}`);
    await fs.mkdir(runDir, { recursive: true });
    const cases = [];
    const downloaded = new Set();
    for (let tabIndex = 0; tabIndex < tabCount; tabIndex += 1) {
      const tab = tabs.nth(tabIndex);
      const name = clean(await tab.innerText()) || `案例${tabIndex + 1}`;
      await tab.click();
      await page.waitForTimeout(450);
      const content = await page.evaluate(() => ({
        descriptions: [...document.querySelectorAll("textarea[readonly]")]
          .filter((item) => item.offsetParent !== null)
          .map((item) => (item.value || "").trim())
          .filter(Boolean),
        images: [...document.querySelectorAll("img.el-image__inner")]
          .filter((item) => item.offsetParent !== null && item.naturalWidth >= 240 && item.naturalHeight >= 180)
          .map((item) => ({ src: item.currentSrc || item.src, width: item.naturalWidth, height: item.naturalHeight }))
      }));
      const images = [];
      for (let imageIndex = 0; imageIndex < content.images.length; imageIndex += 1) {
        const image = content.images[imageIndex];
        if (!image.src || downloaded.has(image.src)) continue;
        downloaded.add(image.src);
        const targetBase = path.join(runDir, `${String(tabIndex + 1).padStart(2, "0")}-${safeName(name)}-${String(imageIndex + 1).padStart(2, "0")}`);
        const saved = await saveImage(page, image.src, targetBase);
        images.push({ ...saved, width: image.width, height: image.height });
        console.log(`  已保存 ${name} 图片：${saved.file}`);
      }
      cases.push({ name, descriptions: content.descriptions, images });
      console.log(`${name}：说明 ${content.descriptions.length} 条，案例图片 ${images.length} 张。`);
    }
    const guidance = await page.locator(".el-card.yy-card").evaluateAll((cards, expected) => {
      for (const card of cards) {
        const text = (card.innerText || "").replace(/\r/g, "");
        const item = text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1]?.replace(/\s+/g, " ").trim() || "";
        if (item !== expected) continue;
        return text.match(/填报指引[：:]\s*([\s\S]*?)(?=\n(?:新建文本|新建管理表|上传流程图|上年填报|咨询顾问推荐)|$)/)?.[1]?.trim() || "";
      }
      return "";
    }, matchedDisclosureItem);
    const manifest = {
      version: 1,
      capturedAt: new Date().toISOString(),
      pageIndex,
      section,
      disclosureItem,
      guidance,
      source: "HiESG 登录后可见的优秀案例，仅用于内部结构参考",
      outputDir: runDir,
      cases
    };
    await fs.writeFile(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const imageCount = cases.reduce((sum, item) => sum + item.images.length, 0);
    console.log(`优秀案例扫描完成：${cases.length} 个案例页签，保存 ${imageCount} 张参考图片。`);
    console.log(`案例清单：${MANIFEST_FILE}`);
    console.log("参考文件不会直接上传；后续只提取结构特征并生成原创图表。 ");
  } finally {
    await context.close();
  }
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
