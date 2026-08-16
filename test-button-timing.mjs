#!/usr/bin/env node
// 深度诊断：force:true 点击模板按钮后，内容到底出现在哪里（弹层/iframe/新标签页）。
import { launch, loadConfig, navigateToPage } from "./hiesg-content-agent.mjs";
import { enterReport } from "./hiesg-card-templates.mjs";
import fs from "node:fs/promises";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DIAG = `
(label) => {
  const tidy = (v) => String(v ?? "").replace(/[\\u00a0\\u200b-\\u200d\\ufeff]/g, " ").replace(/\\s+/g, " ").trim();
  const allOverlays = [...document.querySelectorAll(".el-dialog__wrapper, .el-drawer__wrapper, [role='dialog']")];
  const overlays = allOverlays.map((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      cls: (el.className || "").toString().slice(0, 60),
      visibleRect: rect.width > 0 && rect.height > 0,
      display: style.display,
      visibility: style.visibility,
      title: tidy(el.querySelector(".el-dialog__title, .el-drawer__title, [class*='title']")?.textContent || ""),
      textHead: tidy(el.innerText || "").slice(0, 80),
      tables: el.querySelectorAll("table").length,
      imgs: el.querySelectorAll("img").length
    };
  });
  const iframes = [...document.querySelectorAll("iframe")].map((f) => {
    const rect = f.getBoundingClientRect();
    return { src: (f.src || "").slice(0, 80), w: Math.round(rect.width), h: Math.round(rect.height) };
  });
  const visTables = [...document.querySelectorAll("table")].filter((t) => { const r = t.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length;
  return { overlays, iframes, visTables, url: location.href.slice(0, 90) };
}`;

async function main() {
  const config = await loadConfig({ fromPage: 11, toPage: 11 });
  const context = await launch(config);
  let page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0];
  page = await enterReport(context, page, config, 300000);
  if (!page) throw new Error("等待进入报告编辑页超时");
  await navigateToPage(page, config, 11);
  await sleep(2500);

  const cards = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" });
  const total = await cards.count();
  console.log(`第 11 页披露卡片数: ${total}`);

  // 找一张带"咨询顾问推荐表格模板"按钮的卡片
  let target = null;
  let targetLabel = "咨询顾问推荐表格模板";
  for (let i = 0; i < total; i += 1) {
    const card = cards.nth(i);
    const btn = card.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐表格模板\\s*$`) });
    if (await btn.count().catch(() => 0)) { target = card; break; }
  }
  if (!target) throw new Error("未找到含模板按钮的卡片");
  const info = await target.evaluate((el) => String(el.innerText || "").match(/披露项[：:]\s*(\S+)/)?.[1] || "");
  console.log(`目标卡片披露项: ${info.slice(0, 30)}`);

  const before = await page.evaluate(`(${DIAG})('${targetLabel}')`).catch(() => null);
  console.log("[点击前]", JSON.stringify(before, null, 1));
  await page.screenshot({ path: "diag-before.png" }).catch(() => {});

  const tabsBefore = new Set(context.pages());
  const button = target.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐表格模板\\s*$`) }).first();
  await button.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
  await button.click({ force: true, timeout: 5000 });
  console.log("force 点击完成，等待 6 秒……");
  await sleep(6000);

  const after = await page.evaluate(`(${DIAG})('${targetLabel}')`).catch(() => null);
  console.log("[点击后]", JSON.stringify(after, null, 1));
  await page.screenshot({ path: "diag-after.png" }).catch(() => {});

  const newTabs = context.pages().filter((tab) => !tabsBefore.has(tab));
  for (const tab of newTabs) {
    console.log(`[新标签] ${tab.url().slice(0, 90)}`);
    const tabText = await tab.evaluate(() => String(document.body.innerText || "").slice(0, 150)).catch(() => "");
    console.log(`[新标签文本] ${tabText.replace(/\s+/g, " ")}`);
    await tab.screenshot({ path: "diag-newtab.png" }).catch(() => {});
  }

  // 顺带测试"上年填报"按钮
  const prevBtn = target.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*上年填报\\s*$`) }).first();
  if (await prevBtn.count().catch(() => 0)) {
    await prevBtn.click({ force: true, timeout: 4000 }).catch((e) => console.log("上年填报点击失败:", String(e).split("\n")[0]));
    await sleep(5000);
    const prevAfter = await page.evaluate(`(${DIAG})('上年填报')`).catch(() => null);
    console.log("[上年填报后]", JSON.stringify(prevAfter, null, 1));
    await page.screenshot({ path: "diag-prevyear.png" }).catch(() => {});
  }
  console.log("诊断完成，浏览器保持打开");
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
