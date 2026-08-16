#!/usr/bin/env node
// 按引擎真实参数（有头、最大化、about:blank）复现：断开后浏览器是否存活。
import { chromium } from "playwright";
import { spawn } from "node:child_process";

async function probe(port, timeoutMs = 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    return response.ok;
  } catch { return false; } finally { clearTimeout(timer); }
}

const executable = chromium.executablePath();
const PORT = 9333;
const PROFILE = "c:\\Users\\51329\\Documents\\Codex\\2026-08-12\\wo-r\\outputs\\hiesg-content-agent\\.tmp-headful-profile";
spawn(executable, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  "--no-first-run", "--no-default-browser-check", "--start-maximized",
  "--hide-crash-restore-bubble", "--disable-session-crashed-bubble", "about:blank"
], { detached: true, stdio: "ignore" }).unref();

for (let i = 0; i < 80; i += 1) {
  if (await probe(PORT)) break;
  await new Promise((r) => setTimeout(r, 300));
}
console.log("ready:", await probe(PORT));

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
const context = browser.contexts()[0];
console.log("connected, pages:", context.pages().length);
browser.close().catch(() => {});
console.log("close() done");
for (const delay of [2000, 5000, 10000]) {
  await new Promise((r) => setTimeout(r, delay));
  console.log(`alive after ${delay / 1000}s:`, await probe(PORT));
}
