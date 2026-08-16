#!/usr/bin/env node
// 诊断4：探测当前页面上所有 toast 元素的真实状态（类名/矩形/标记）。
import { launch, loadConfig } from "./hiesg-content-agent.mjs";

async function main() {
  const config = await loadConfig({ fromPage: 11, toPage: 11 });
  const context = await launch(config);
  const page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0];
  const state = await page.evaluate(() => {
    const visible = (el) => { try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch { return false; } };
    const pick = (selector) => [...document.querySelectorAll(selector)].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        cls: String(el.className || "").slice(0, 60),
        text: String(el.innerText || "").trim().slice(0, 40),
        visible: visible(el),
        rect: { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) },
        seen: el.hasAttribute("data-hiesg-seen"),
        parent: el.parentElement ? `${el.parentElement.tagName}.${String(el.parentElement.className || "").slice(0, 30)}` : "",
        display: getComputedStyle(el).display,
        opacity: getComputedStyle(el).opacity
      };
    });
    return {
      elMessage: pick(".el-message"),
      anyMessage: pick("[class*='message']"),
      url: location.href.slice(0, 80)
    };
  }).catch((e) => ({ error: String(e).slice(0, 150) }));
  console.log(JSON.stringify(state, null, 1));
  process.exit(0);
}

main().catch((error) => { console.error(String(error && error.stack || error)); process.exit(1); });
