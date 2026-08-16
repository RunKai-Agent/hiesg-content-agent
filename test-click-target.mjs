#!/usr/bin/env node
// 诊断2：按钮状态 + 点击坐标命中检测 + 事件是否到达按钮 + 快速轮询 toast/弹层。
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
    const btn = card.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐表格模板\\s*$`) });
    if (await btn.count().catch(() => 0)) { target = card; break; }
  }
  if (!target) throw new Error("未找到含模板按钮的卡片");

  // 1) 按钮完整状态 + 命中检测
  const probe = await target.evaluate((element) => {
    const tidy = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
    const nodes = [...element.querySelectorAll("button, a, .el-link, span")]
      .map((node) => ({ node, text: tidy(node.innerText || node.textContent) }))
      .filter((item) => /咨询顾问推荐表格模板/.test(item.text));
    const node = nodes[0]?.node;
    if (!node) return { found: false };
    const rect = node.getBoundingClientRect();
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    const topAtPoint = document.elementFromPoint(cx, cy);
    const chain = [];
    for (let cur = topAtPoint; cur && chain.length < 5; cur = cur.parentElement) {
      chain.push(`${cur.tagName.toLowerCase()}.${(cur.className || "").toString().slice(0, 40)}`);
    }
    return {
      found: true,
      tag: node.tagName.toLowerCase(),
      cls: (node.className || "").toString().slice(0, 60),
      text: tidy(node.innerText),
      disabled: node.disabled === true || node.getAttribute("aria-disabled") === "true",
      inDisabledBtn: !!node.closest("button[disabled], .is-disabled"),
      rect: { x: Math.round(cx), y: Math.round(cy), w: Math.round(rect.width), h: Math.round(rect.height) },
      topAtPointIsSelfOrChild: topAtPoint === node || node.contains(topAtPoint),
      topChain: chain,
      cardClass: (element.className || "").toString().slice(0, 60)
    };
  }).catch((e) => ({ found: false, error: String(e).slice(0, 100) }));
  console.log("[按钮状态]", JSON.stringify(probe, null, 1));

  // 2) 在按钮上挂捕获监听，看点击事件是否到达 + 快速轮询 toast/弹层变化
  await target.evaluate((element) => {
    window.__clickLog = [];
    const nodes = [...element.querySelectorAll("button, a, .el-link, span")];
    for (const node of nodes) {
      node.addEventListener("click", (event) => {
        window.__clickLog.push({ tag: node.tagName, text: String(node.innerText || node.textContent).trim().slice(0, 20), trusted: event.isTrusted, ts: Date.now() });
      }, { capture: true });
      node.addEventListener("mousedown", () => {
        window.__clickLog.push({ phase: "mousedown", tag: node.tagName, text: String(node.innerText || node.textContent).trim().slice(0, 20), ts: Date.now() });
      }, { capture: true });
    }
  }).catch(() => {});

  const button = target.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*咨询顾问推荐表格模板\\s*$`) }).first();
  await button.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
  await button.click({ force: true, timeout: 5000 });
  console.log("已点击，开始 8 秒快速轮询（200ms 间隔）……");

  for (let round = 0; round < 40; round += 1) {
    const state = await page.evaluate(() => {
      const visible = (el) => { try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch { return false; } };
      const toast = [...document.querySelectorAll(".el-message, .el-notification, [class*='message']")].filter(visible)
        .map((el) => String(el.innerText || "").trim().slice(0, 60));
      const visibleOverlays = [...document.querySelectorAll(".el-overlay-dialog, .el-overlay, [class*='drawer']")].filter(visible)
        .map((el) => ({ cls: (el.className || "").toString().slice(0, 50), text: String(el.innerText || "").trim().slice(0, 60) }));
      const visTables = [...document.querySelectorAll("table")].filter(visible).length;
      return { toast, visibleOverlays, visTables };
    }).catch(() => null);
    if (state && (state.toast.length || state.visibleOverlays.length || state.visTables > 0)) {
      console.log(`round ${round}: ${JSON.stringify(state)}`);
    }
    await sleep(200);
  }

  const clickLog = await page.evaluate(() => window.__clickLog || []).catch(() => []);
  console.log("[点击事件日志]", JSON.stringify(clickLog, null, 1));
  console.log("诊断完成，浏览器保持打开");
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
