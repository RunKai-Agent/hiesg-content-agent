#!/usr/bin/env node
// 诊断披露卡片的 DOM：找出“优秀模板/咨询顾问推荐”等入口的真实元素结构。
import { launch, loadConfig, navigateToPage, isReportEditor, clickTargetReport } from "./hiesg-content-agent.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const config = await loadConfig({ fromPage: 11, toPage: 11 });
  const context = await launch(config);
  let page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0];

  // 宽松就绪判断：URL 是 appPage 且页面上出现披露卡片或目录树
  const softReady = async (candidate) => {
    try {
      if (!candidate.url().includes("/#/reportApp/esgReport/appPage")) return false;
      return (await candidate.locator(".el-card.yy-card, .el-tree").count().catch(() => 0)) > 0;
    } catch { return false; }
  };

  // 先看现有标签页里有没有可用的编辑器
  for (let round = 0; round < 3 && !(await softReady(page)); round += 1) {
    const candidates = context.pages().filter((item) => {
      try { return item.url().includes("/#/reportApp/esgReport/appPage"); } catch { return false; }
    });
    page = candidates[candidates.length - 1] || page;
    if (await softReady(page)) break;
    // 都不可用：回列表页重新点击
    await page.goto(`${config.reportUrl.split("/#/")[0]}/#/reportApp/esgReport/landingPage`, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    await sleep(2000);
    const opened = await clickTargetReport(page, config).catch(() => null);
    if (opened) { page = opened; break; }
    for (let i = 0; i < 10; i += 1) {
      await sleep(1500);
      const late = context.pages().filter((item) => { try { return item.url().includes("/#/reportApp/esgReport/appPage"); } catch { return false; } });
      if (late.length && await softReady(late[late.length - 1])) { page = late[late.length - 1]; break; }
    }
  }
  console.log("就绪 URL:", page.url());
  console.log("编辑器状态:", await isReportEditor(page).catch(() => false));

  await navigateToPage(page, config, 11);
  await sleep(800);
  const card = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" }).first();

  const dump = await card.evaluate((element) => {
    const tidy = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    const clickable = [];
    for (const node of [...element.querySelectorAll("*")]) {
      const text = tidy(node.textContent || "");
      if (!text || text.length > 30) continue;
      const isClickable =
        ["BUTTON", "A"].includes(node.tagName)
        || node.classList.contains("el-button")
        || node.classList.contains("el-link")
        || node.getAttribute("yy:cursor") === "pointer"
        || node.getAttribute("role") === "button"
        || node.hasAttribute("onclick");
      if (!isClickable) continue;
      if (clickable.some((item) => item.text === text)) continue;
      clickable.push({
        text,
        tag: node.tagName,
        classes: node.className && typeof node.className === "string" ? node.className.slice(0, 60) : "",
        cursor: node.getAttribute("yy:cursor") || ""
      });
    }
    return { innerText: element.innerText, clickable };
  });
  console.log("=== 卡片全文 ===");
  console.log(dump.innerText);
  console.log("=== 可点击元素 ===");
  for (const item of dump.clickable) console.log(`[${item.tag}] "${item.text}" class="${item.classes}" cursor=${item.cursor}`);
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
