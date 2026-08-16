#!/usr/bin/env node
// 用提取器的原始标签检测逻辑验证当前卡片，定位为何运行时抓不到模板按钮。
import { launch, loadConfig } from "./hiesg-content-agent.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const config = await loadConfig({ fromPage: 11, toPage: 11 });
  const context = await launch(config);
  const page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0];
  console.log("URL:", page.url());
  let cardCount = 0;
  for (let i = 0; i < 15 && !cardCount; i += 1) {
    await sleep(1000);
    cardCount = await page.locator(".el-card.yy-card").filter({ hasText: "披露项：" }).count().catch(() => 0);
  }
  console.log("等待后卡片数:", cardCount);
  const card = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" }).first();

  // 1) 提取器的原始检测（querySelectorAll button/a/span/.el-link）
  const labelsRaw = await card.evaluate((element) => {
    const seen = new Set();
    const results = [];
    for (const node of [...element.querySelectorAll("button, a, span, .el-link")]) {
      const text = String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 14 || !/模板|咨询|上年|推荐|参考|案例|优秀/.test(text)) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      results.push(text);
    }
    return results.slice(0, 4);
  });
  console.log("原始检测 labels:", JSON.stringify(labelsRaw));

  // 2) 对照：所有 button 的完整文本（不过滤）
  const allButtons = await card.evaluate((element) =>
    [...element.querySelectorAll("button")].map((node) =>
      String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim()
    ).filter(Boolean)
  );
  console.log("全部 button 文本:", JSON.stringify(allButtons));
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
