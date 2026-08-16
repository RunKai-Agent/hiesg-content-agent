#!/usr/bin/env node
// 诊断9：面板打开时点击另一张卡片的案例按钮，判断是新建面板还是复用旧面板。
import { launch, loadConfig, navigateToPage } from "./hiesg-content-agent.mjs";
import { enterReport } from "./hiesg-card-templates.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const config = await loadConfig({ fromPage: 11, toPage: 11 });
  const context = await launch(config);
  let page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0];
  page = await enterReport(context, page, config, 300000);
  if (!page) throw new Error("等待进入报告编辑页超时");
  await navigateToPage(page, config, 11);
  await sleep(2000);

  const cards = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" });

  // 步骤1：点第 5 张卡的案例按钮，等面板出现，给面板节点打标记
  const card5 = cards.nth(4);
  await card5.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐优秀案例\\s*$`) }).first().click({ force: true, timeout: 5000 });
  await sleep(2500);
  await page.evaluate(() => {
    for (const root of document.querySelectorAll(".yy-excellent-case_readonly")) root.setAttribute("data-hiesg-marked", "p5");
  }).catch(() => {});
  const afterFirst = await page.evaluate(() => {
    const roots = [...document.querySelectorAll(".yy-excellent-case_readonly")];
    return roots.map((r) => ({ marked: r.getAttribute("data-hiesg-marked"), display: getComputedStyle(r).display, tabs: [...r.querySelectorAll(".yy-excellent-case_tab")].length }));
  }).catch(() => []);
  console.log("[第一次点击后]", JSON.stringify(afterFirst));

  // 步骤2：点第 1 张卡的案例按钮
  const card1 = cards.nth(0);
  await card1.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐优秀案例\\s*$`) }).first().click({ force: true, timeout: 5000 });
  await sleep(2500);
  const afterSecond = await page.evaluate(() => {
    const roots = [...document.querySelectorAll(".yy-excellent-case_readonly")];
    return roots.map((r) => {
      const rect = r.getBoundingClientRect();
      return {
        marked: r.getAttribute("data-hiesg-marked"),
        display: getComputedStyle(r).display,
        inlineDisplay: r.style.display || "(空)",
        visible: rect.width > 0 && rect.height > 0,
        tabs: [...r.querySelectorAll(".yy-excellent-case_tab")].length,
        detailHead: String(r.querySelector(".yy-excellent-case_details")?.textContent || "").trim().slice(0, 30)
      };
    });
  }).catch(() => []);
  console.log("[第二次点击后]", JSON.stringify(afterSecond, null, 1));
  console.log("诊断完成，浏览器保持打开");
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
