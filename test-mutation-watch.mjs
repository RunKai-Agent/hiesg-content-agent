#!/usr/bin/env node
// 诊断5：MutationObserver 观察“咨询顾问推荐优秀案例”按钮点击后的响应。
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
  await sleep(2500);

  const cards = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" });
  const total = await cards.count();
  let target = null;
  for (let i = 0; i < total; i += 1) {
    const card = cards.nth(i);
    const btn = card.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐优秀案例\\s*$`) });
    if (await btn.count().catch(() => 0)) { target = card; break; }
  }
  if (!target) throw new Error("未找到含优秀案例按钮的卡片");

  await page.evaluate(() => {
    window.__mutations = [];
    window.__observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          window.__mutations.push({
            tag: node.tagName.toLowerCase(),
            cls: String(node.className && node.className.baseVal !== undefined ? node.className.baseVal : node.className || "").slice(0, 70),
            text: String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
            parent: node.parentElement ? `${node.parentElement.tagName.toLowerCase()}.${String(node.parentElement.className || "").slice(0, 40)}` : ""
          });
        }
      }
    });
    window.__observer.observe(document.body, { childList: true, subtree: true });
  }).catch(() => {});

  const button = target.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐优秀案例\\s*$`) }).first();
  await button.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
  await button.click({ force: true, timeout: 5000 });
  console.log("已点击优秀案例按钮，观察 5 秒……");
  await sleep(5000);

  const result = await page.evaluate(() => {
    window.__observer.disconnect();
    const fresh = window.__mutations.filter((m) => m.text || /message|toast|notice|dialog|drawer|overlay|msg|tip|popper/.test(m.cls));
    const uniq = [];
    const seen = new Set();
    for (const m of fresh) {
      const key = `${m.tag}|${m.cls}|${m.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uniq.push(m);
    }
    return uniq.slice(0, 30);
  }).catch(() => []);
  console.log("[新增元素]", JSON.stringify(result, null, 1));
  await page.screenshot({ path: "diag-case.png" }).catch(() => {});
  console.log("诊断完成，浏览器保持打开");
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
