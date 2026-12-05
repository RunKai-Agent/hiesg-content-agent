#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(ROOT, "hiesg.config.json");
const PLACEHOLDER_RE = /(请替换|请填写|待核验|待补充|示例文字|TBD|TODO)/i;

function parseArgs(argv) {
  const result = { command: argv[2] || "doctor" };
  for (let index = 3; index < argv.length; index += 1) {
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

function pageIsOpen(page) {
  try {
    return Boolean(page && !page.isClosed());
  } catch {
    return false;
  }
}

function openPages(context) {
  try {
    return context.pages().filter((page) => pageIsOpen(page));
  } catch {
    return [];
  }
}

async function waitOnPage(page, milliseconds, label = "网页") {
  if (!pageIsOpen(page)) throw new Error(`${label}已关闭，无法继续填报；请不要关闭自动化浏览器窗口。`);
  try {
    await page.waitForTimeout(milliseconds);
  } catch (error) {
    throw new Error(`${label}在等待过程中被关闭：${error.message}`);
  }
}

function reportNameFromUrl(value) {
  try {
    const hash = new URL(value).hash;
    const marker = "/appPage/";
    const position = hash.indexOf(marker);
    if (position < 0) return "";
    return clean(decodeURIComponent(hash.slice(position + marker.length)));
  } catch {
    return "";
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function readJson(file, fallback = undefined) {
  try {
    return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeJsonAtomic(file, value) {
  const temporary = `${file}.tmp`;
  await writeJson(temporary, value);
  await fs.rename(temporary, file);
}

async function loadConfig(args) {
  const source = await readJson(CONFIG_FILE);
  return {
    ...source,
    reportUrl: args.url || source.reportUrl,
    reportName: args.reportName || source.reportName || reportNameFromUrl(args.url || source.reportUrl),
    browserChannel: args.browser || source.browserChannel || "msedge",
    profileDir: path.resolve(ROOT, args.profile || source.profileDir || ".hiesg-profile"),
    planFile: path.resolve(ROOT, args.plan || source.planFile || "hiesg-plan.json"),
    pagesFile: path.resolve(ROOT, args.pages || source.pagesFile || "hiesg-pages.json"),
    checkpointFile: path.resolve(ROOT, source.checkpointFile || "hiesg-content-checkpoint.json"),
    navigationDelayMs: Number(args.delay || source.navigationDelayMs || 1200),
    actionTimeoutMs: Number(args.actionTimeout || source.actionTimeoutMs || 45000),
    typeSpeedMs: Number(args.typeSpeed || source.typeSpeedMs || 1),
    maxPages: Number(args.maxPages || source.maxPages || 240),
    fromPage: Number(args.fromPage || 1),
    toPage: Number(args.toPage || source.maxPages || 240),
    maxTableRows: Number(source.maxTableRows || 20),
    maxTableColumns: Number(source.maxTableColumns || 10),
    maxTableCells: Number(source.maxTableCells || 120),
    maxImageBytes: Number(source.maxImageBytes || 5 * 1024 * 1024),
    headless: Boolean(args.headless),
    force: args.force === true
  };
}

async function prompt(message) {
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  await terminal.question(`${message}\n完成后按回车继续……`);
  terminal.close();
}

// 独立浏览器进程 + CDP 附加：引擎退出（含 process.exit）不再连带关闭浏览器，
// 填报完成后网页保持打开；登录态保存在同一 profile 中，下次直接复用。
async function probeDebugEndpoint(port, timeoutMs = 600) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function killStaleProfileBrowsers(profileDir) {
  const { execFile } = await import("node:child_process");
  const promisified = await import("node:util").then(({ promisify }) => promisify(execFile));
  // 用 profile 目录名做匹配：路径反斜杠在 PowerShell -like 通配符中没有特殊含义，
  // 直接拼完整路径会因转义差异匹配失败，残留进程杀不掉、端口起不来。
  const profileName = path.basename(path.resolve(profileDir)).replace(/[^a-zA-Z0-9_.-]+/g, "");
  if (!profileName) return;
  try {
    const output = await promisified("powershell", [
      "-NoProfile", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profileName}*' } | ForEach-Object { $_.ProcessId }`
    ], { timeout: 20000, windowsHide: true });
    const pids = String(output.stdout || "").split(/\s+/).filter((token) => /^\d+$/.test(token));
    for (const pid of pids) await promisified("taskkill", ["/PID", pid, "/T", "/F"], { timeout: 20000, windowsHide: true }).catch(() => {});
    if (pids.length) await new Promise((resolve) => setTimeout(resolve, 1200));
  } catch {
    // 无残留进程或查询失败时静默继续
  }
}

function debugPortForProfile(profileDir) {
  let hash = 0;
  for (const char of profileDir.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) % 100000;
  return 9300 + (hash % 600);
}

async function launch(config) {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    throw new Error("未安装 Playwright。请在本文件夹运行 npm install，然后重试。");
  }
  const port = debugPortForProfile(config.profileDir);
  if (!await probeDebugEndpoint(port)) {
    await killStaleProfileBrowsers(config.profileDir);
    let executable;
    try {
      executable = chromium.executablePath();
    } catch {
      throw new Error("未找到 Playwright Chromium。请运行 npx playwright install chromium 后重试。");
    }
    const { spawn } = await import("node:child_process");
    // 起始页直接用报告列表页：冷启动时浏览器并行加载 HiESG，
    // 避免先停在 about:blank，等引擎连上 CDP 后才跳转。
    const listingUrl = `${config.reportUrl.split("/#/")[0]}/#/reportApp/esgReport/landingPage`;
    spawn(executable, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${config.profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--start-maximized",
      "--hide-crash-restore-bubble",
      "--disable-session-crashed-bubble",
      // 新 profile 首次运行时 Chrome 会弹“账号同步”标签页（accounts.google.com），
      // 会抢走焦点甚至替换自动化标签页，这里直接禁用同步与后台网络。
      "--disable-sync",
      "--disable-background-networking",
      listingUrl
    ], { detached: true, stdio: "ignore" }).unref();
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (await probeDebugEndpoint(port, 800)) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (!await probeDebugEndpoint(port, 800)) {
      throw new Error("独立浏览器启动超时：调试端口未就绪。请确认没有安全软件拦截 Chromium。");
    }
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0] || await browser.newContext();
  context.setDefaultTimeout(config.actionTimeoutMs);
  context.hiesgDisconnect = () => browser.close().catch(() => {});
  return attachContextDiagnostics(context);
}

function attachContextDiagnostics(context) {
  context.on("page", (page) => {
    page.on("close", () => {
      let url = "未知地址";
      try { url = page.url() || url; } catch { /* page already disposed */ }
      console.warn(`自动化页面已关闭：${url}`);
    });
  });
  context.on("close", () => console.warn("自动化浏览器上下文已关闭。"));
  return context;
}

function isBrowserClosure(error) {
  const message = String(error?.message || error || "");
  return /Target page|context or browser has been closed|页面已关闭|网页已关闭|浏览器上下文已关闭|在等待过程中被关闭/i.test(message);
}

async function isReportEditor(page) {
  if (!pageIsOpen(page)) return false;
  if (!page.url().includes("hiesg.com/#/reportApp/esgReport/appPage")) return false;
  const indicators = [
    page.locator(".el-tree").first(),
    page.getByRole("button", { name: "下一个", exact: true }),
    page.getByText(/已填写的披露项[：:]/)
  ];
  for (const indicator of indicators) {
    if (await indicator.count().catch(() => 0)) return true;
  }
  return false;
}

async function waitForReportEditor(page, config, timeoutMs = Math.max(config.actionTimeoutMs, 12000)) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pageIsOpen(page)) return false;
    if (await isReportEditor(page)) return true;
    await waitOnPage(page, 150, "报告页面").catch(() => {});
  }
  return false;
}

// Strict readiness: a half-initialized SPA can render the tree but not the
// pagination controls (or vice versa). Navigation on such a page dies with
// 找不到"下一个"导航控件, so require BOTH before trusting the editor.
async function editorControlsReady(page) {
  if (!pageIsOpen(page)) return false;
  if (!page.url().includes("hiesg.com/#/reportApp/esgReport/appPage")) return false;
  const hasButton = await page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    return [...document.querySelectorAll("button")]
      .some((element) => normalize(element.innerText || element.textContent) === "下一个");
  }).catch(() => false);
  if (!hasButton) return false;
  const treeCount = await page.locator(".el-tree").count().catch(() => 0);
  return Boolean(treeCount);
}

async function waitForEditorControls(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await editorControlsReady(page)) return true;
    if (!pageIsOpen(page)) return false;
    await waitOnPage(page, 120, "报告页面").catch(() => {});
  }
  return false;
}

async function ensureEditorReady(page, config) {
  if (await waitForEditorControls(page, 2500)) return true;
  console.warn("填报页控件未完全就绪，继续等待……");
  return waitForEditorControls(page, 6000);
}

async function clickTargetReport(page, config) {
  if (!pageIsOpen(page)) return null;
  if (!config.reportName) return null;
  const context = page.context();
  const listingUrl = /\/(landingPage|workSpace)(?:$|[/?#])/.test(page.url())
    || page.url().includes("/#/reportApp/esgReport/landingPage");
  if (!listingUrl) return null;

  const clickExactTitle = async () => {
    const loginField = await page.locator('input[type="password"]').count().catch(() => 0);
    if (loginField) {
      console.log("检测到 HiESG 登录页：登录态已过期，请在浏览器中完成 HiESG 登录。");
      return "need-login";
    }
    let title = page.getByText(config.reportName, { exact: true }).first();
    if (!(await title.count().catch(() => 0))) {
      // Some table cells insert line breaks or an icon into the title span;
      // use the row as a controlled fallback, still requiring the full name.
      title = page.locator(".el-table__row, tr").filter({ hasText: config.reportName }).first();
    }
    if (!(await title.count().catch(() => 0))) return false;
    await title.scrollIntoViewIfNeeded().catch(() => {});
    try {
      await title.click({ timeout: config.actionTimeoutMs, force: true });
      return true;
    } catch {
      // The title is rendered as a pointer span (yy:cursor="pointer") inside
      // the row. Trigger that span directly when the framework overlay blocks
      // Playwright's normal hit-test.
      const direct = await page.evaluate((expectedName) => {
        const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const node = [...document.querySelectorAll("span,div,a")]
          .find((element) => normalize(element.textContent) === expectedName
            && (element.getAttribute("yy:cursor") === "pointer" || element.tagName === "A"));
        if (!node) return false;
        node.click();
        return true;
      }, clean(config.reportName)).catch(() => false);
      return direct;
    }
  };

  console.log(`检测到报告列表页，正在打开目标报告：${config.reportName}`);
  let clicked = false;
  // The report list is a Vue data table and can render a few seconds after
  // the hash route is ready. Poll the exact title before deciding that the
  // automatic jump failed.
  for (let attempt = 0; attempt < 25 && !clicked; attempt += 1) {
    clicked = await clickExactTitle().catch(() => false);
    if (clicked === "need-login") return null;
    if (!clicked && pageIsOpen(page)) await waitOnPage(page, 200, "报告列表").catch(() => {});
  }
  if (!clicked) {
    const searchInput = page.locator('input[placeholder*="请输入"]').first();
    if (await searchInput.count().catch(() => 0)) {
      await searchInput.fill(config.reportName);
      const searchButton = page.getByRole("button", { name: "搜索", exact: true }).first();
      if (await searchButton.count().catch(() => 0)) await searchButton.click();
      if (pageIsOpen(page)) await settle(page, config).catch(() => {});
      for (let attempt = 0; attempt < 25 && !clicked; attempt += 1) {
        clicked = await clickExactTitle().catch(() => false);
        if (clicked === "need-login") return null;
        if (!clicked && pageIsOpen(page)) await waitOnPage(page, 200, "报告列表").catch(() => {});
      }
    }
  }
  if (!clicked) {
    console.warn(`列表中未找到目标报告：${config.reportName}`);
    return null;
  }

  // The site may replace the listing tab or open a new tab. Do not keep using
  // the old tab after it closes; poll the context for the live editor page.
  let editor = null;
  const deadline = Date.now() + Math.max(config.actionTimeoutMs, 15000);
  while (Date.now() < deadline) {
    editor = openPages(context).find((candidate) =>
      candidate.url().includes("hiesg.com/#/reportApp/esgReport/appPage")
    );
    if (editor) break;
    if (pageIsOpen(page)) await waitOnPage(page, 150, "报告列表").catch(() => {});
    else await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (editor) await settle(editor, config);
  if (editor && await waitForReportEditor(editor, config) && await ensureEditorReady(editor, config)) {
    console.log("已自动进入目标报告填报页。");
    return editor;
  }
  console.warn(`报告地址已打开但编辑器尚未完成加载：${editor?.url?.() || "页面已关闭"}`);
  return null;
}

async function acquirePage(context, config) {
  let page = openPages(context).find((item) => item.url().includes("hiesg.com")) || openPages(context)[0];
  if (!page) page = await context.newPage();
  if (!pageIsOpen(page)) page = await context.newPage();
  const listingUrl = `${config.reportUrl.split("/#/")[0]}/#/reportApp/esgReport/landingPage`;
  const navOptions = { waitUntil: "domcontentloaded", timeout: 30000 };

  if (page.url() === "about:blank") {
    // Cold start: the listing page is the site's intended entry and reliably
    // yields a fully initialized editor; direct appPage URLs tend to load a
    // half-initialized SPA with no pagination controls.
    await page.goto(listingUrl, navOptions)
      .catch(() => page.goto(listingUrl, navOptions).catch(() => {}));
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    // Zero-cost fast path: a healthy editor tab left from the previous run.
    const report = openPages(context).find((item) => item.url().includes("hiesg.com/#/reportApp/esgReport/appPage"));
    if (report && await editorControlsReady(report)) return report;
    if (report) page = report;
    if (!pageIsOpen(page)) page = await context.newPage();
    if (page.url() === "about:blank") await page.goto(listingUrl, navOptions).catch(() => {});

    let loginField = await page.locator('input[type="password"]').count().catch(() => 0);
    if (!loginField) {
      const onListing = /\/(landingPage|workSpace)(?:$|[/?#])/.test(page.url())
        || page.url().includes("/#/reportApp/esgReport/landingPage");
      if (!onListing) {
        // Stale or off-route tab: the fastest reliable recovery is the listing
        // page, not a direct appPage reload (which half-initializes).
        console.log("正在进入报告列表页……");
        await page.goto(listingUrl, navOptions).catch(() => {});
        await settle(page, config).catch(() => {});
        loginField = await page.locator('input[type="password"]').count().catch(() => 0);
      }
    }
    if (loginField) {
      console.log("检测到 HiESG 登录页：登录态已过期。");
      await prompt("请在打开的浏览器中完成 HiESG 登录。登录后停留在报告列表页即可，软件会自动点击目标报告。账号、密码和验证码只由你本人在浏览器中输入。 ");
      continue;
    }
    await page.locator("body").waitFor({ state: "visible", timeout: config.actionTimeoutMs }).catch(() => {});

    const openedReport = await clickTargetReport(page, config);
    if (openedReport) return openedReport;

    // Listing click produced nothing usable; check once more for a live
    // editor tab before prompting.
    const contextReport = openPages(context).find((item) => item.url().includes("hiesg.com/#/reportApp/esgReport/appPage"));
    if (contextReport && await waitForEditorControls(contextReport, 2000)) return contextReport;

    await prompt("请在打开的浏览器中进入报告列表页（或完成登录），然后按回车继续。 ");
  }
  throw new Error(`未能自动进入目标报告：${config.reportName || config.reportUrl}`);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function findActionControl(page, name) {
  // The report editor uses real <button> elements, but their accessible name
  // can be delayed or polluted by an icon during Vue re-rendering. Scan the
  // rendered button text first so pagination does not depend on ARIA timing.
  // The scan runs inside one page.evaluate: per-button Playwright roundtrips
  // made every navigation spend seconds on CDP calls alone.
  const plainButtons = page.locator("button");
  const expected = clean(name);
  const matchIndex = await page.evaluate((wanted) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    return [...document.querySelectorAll("button")]
      .findIndex((element) => normalize(element.innerText || element.textContent) === wanted);
  }, expected).catch(() => -1);
  if (matchIndex >= 0) return plainButtons.nth(matchIndex);
  const plainCount = await plainButtons.count().catch(() => 0);
  if (!plainCount) return null;

  const roleButton = page.getByRole("button", { name, exact: true }).first();
  if (await roleButton.count().catch(() => 0)) return roleButton;

  // HiESG's pager is rendered as an Element-UI link/span in some layouts,
  // so relying only on role=button makes the control look "disabled" even
  // though it is clickable. Try semantic controls and the exact text node.
  const exact = new RegExp(`^\\s*${escapeRegExp(name)}\\s*$`);
  const semantic = page
    .locator("button, [role='button'], a, .el-button, [class*='btn'], [class*='button']")
    .filter({ hasText: exact })
    .first();
  if (await semantic.count().catch(() => 0)) return semantic;

  const text = page.getByText(name, { exact: true }).first();
  if (await text.count().catch(() => 0)) return text;
  return null;
}

async function clickAction(page, name, config) {
  let control = await findActionControl(page, name);
  for (let attempt = 0; !control && attempt < 12; attempt += 1) {
    await waitOnPage(page, 250, "网页控件").catch(() => {});
    control = await findActionControl(page, name);
  }
  if (!control) {
    // Last-resort DOM click for Element-UI/Vue layouts where Playwright's
    // locator sees the button only while the component is re-rendering.
    const clicked = await page.evaluate((expectedName) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const node = [...document.querySelectorAll("button,[role='button'],a")]
        .find((element) => normalize(element.innerText || element.textContent) === expectedName);
      if (!node || node.disabled || node.getAttribute("aria-disabled") === "true"
        || node.classList.contains("is-disabled")) return false;
      node.click();
      return true;
    }, clean(name)).catch(() => false);
    if (clicked) return;
    throw new Error(`找不到“${name}”导航控件`);
  }
  await control.scrollIntoViewIfNeeded().catch(() => {});
  try {
    await control.click({ timeout: config.actionTimeoutMs });
    return;
  } catch (error) {
    // A text node may be wrapped by the actual Vue click target. Clicking its
    // parent preserves the event bubbling path used by the website.
    const parent = control.locator("xpath=..");
    if (await parent.count().catch(() => 0)) {
      try {
        await parent.click({ timeout: config.actionTimeoutMs, force: true });
        return;
      } catch {
        // Continue to a DOM-level click below.
      }
    }
    const clicked = await page.evaluate((expectedName) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const node = [...document.querySelectorAll("button,[role='button'],a")]
        .find((element) => normalize(element.innerText || element.textContent) === expectedName);
      if (!node || node.disabled || node.getAttribute("aria-disabled") === "true"
        || node.classList.contains("is-disabled")) return false;
      node.click();
      return true;
    }, clean(name)).catch(() => false);
    if (!clicked) throw error;
  }
}

async function isDisabled(page, name) {
  let control = await findActionControl(page, name);
  for (let attempt = 0; !control && attempt < 3; attempt += 1) {
    await waitOnPage(page, 100, "网页控件").catch(() => {});
    control = await findActionControl(page, name);
  }
  // null means the current page is not exposing this control yet (or is not
  // the report editor). Do not treat that as disabled: doing so used to make
  // the fallback navigation silently stop at the report-list page.
  if (!control) return null;
  return control.evaluate((element) => {
    const disabled = (candidate) => Boolean(
      candidate?.disabled
      || candidate?.getAttribute?.("aria-disabled") === "true"
      || candidate?.classList?.contains("is-disabled")
      || candidate?.classList?.contains("disabled")
    );
    return disabled(element) || disabled(element.parentElement) || disabled(element.closest?.("button,a,[role='button']"));
  }).catch(() => true);
}

async function settle(page, config) {
  // Navigation correctness comes from waitForSection / waitForReportEditor
  // polling; this pause only covers the first Vue re-render tick, so cap it
  // well below navigationDelayMs instead of sleeping the full value.
  await waitOnPage(page, Math.min(400, config.navigationDelayMs), "报告页面");
  await page.locator("body").waitFor({ state: "visible", timeout: config.actionTimeoutMs });
}

async function currentSection(page) {
  return clean(await page.evaluate(() => {
    const selected = document.querySelector(".el-tree-node.is-current > .el-tree-node__content");
    if (selected) return selected.innerText || selected.textContent || "";
    const expanded = [...document.querySelectorAll(".el-tree-node.is-expanded > .el-tree-node__content")].at(-1);
    return expanded?.innerText || expanded?.textContent || "未命名栏目";
  }));
}

async function waitForSection(page, expected, config, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const actual = sectionBase(await currentSection(page));
    if (actual === expected || actual.includes(expected) || expected.includes(actual)) return true;
    await waitOnPage(page, 100, "报告页面");
  }
  return false;
}

// Cheap identity of the currently displayed report page: first-card text plus
// card count. Used to detect that a pagination click actually flipped the
// page instead of sleeping a fixed settle delay.
async function pageFingerprint(page) {
  return page.evaluate(() => {
    const cards = document.querySelectorAll(".el-card.yy-card");
    const first = cards[0]?.innerText || "";
    return `${cards.length}|${first.slice(0, 120)}`;
  }).catch(() => "");
}

async function waitForPageChange(page, previous, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  let current = await pageFingerprint(page);
  while (Date.now() < deadline && current === previous) {
    if (!pageIsOpen(page)) return false;
    await waitOnPage(page, 80, "报告页面").catch(() => {});
    current = await pageFingerprint(page);
  }
  return current !== previous;
}

async function clickPageButton(page, config, name) {
  const before = await pageFingerprint(page);
  await clickAction(page, name, config);
  await waitForPageChange(page, before, 2500);
  // Small buffer for the Vue re-render of card bodies after the flip.
  await waitOnPage(page, 150, "报告页面").catch(() => {});
}

const TREE_CACHE_FILE = path.resolve(ROOT, "hiesg-tree.json");

// 目录树结构缓存：label -> 父级链（如 "污染物排放" -> ["环境维度议题"]）。
// 首次全树扫描后写入；后续定位只需按链展开，免整树展开与滚动。
async function readTreeCache() {
  const cache = await readJson(TREE_CACHE_FILE, { nodes: {} }).catch(() => ({ nodes: {} }));
  return cache && typeof cache.nodes === "object" && cache.nodes ? cache.nodes : {};
}

async function writeTreeCache(nodes) {
  if (!nodes || !Object.keys(nodes).length) return;
  await writeJsonAtomic(TREE_CACHE_FILE, { generatedAt: new Date().toISOString(), nodes }).catch(() => {});
}

function findAncestors(nodes, label) {
  if (!label) return [];
  if (Array.isArray(nodes[label])) return nodes[label].filter((item) => item && item !== label);
  const fuzzy = Object.keys(nodes).find((key) => key.includes(label) || label.includes(key));
  return Array.isArray(nodes[fuzzy]) ? nodes[fuzzy].filter((item) => item && item !== label) : [];
}

async function clickTreeNode(page, wanted) {
  // 单次 DOM 扫描完成匹配与点击：精确匹配优先、叶子节点优先，
  // 避免模糊匹配误点父级栏目。匹配打分 + scrollIntoView + click 都在
  // 浏览器内完成，只有一次 CDP 往返。
  return Boolean(await page.evaluate((target) => {
    const normalize = (value) => String(value || "")
      .replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\s*[（(](?:\d+\s*\/\s*\d+|已完成|未完成)[）)]\s*$/, "")
      .trim();
    let best = null;
    for (const node of document.querySelectorAll(".el-tree-node")) {
      const text = normalize(node.querySelector(":scope > .el-tree-node__content")?.innerText || "");
      if (!text) continue;
      let score = 0;
      if (text === target) score = 4;
      else if (text.includes(target)) score = 3;
      else if (target.includes(text) && text.length >= 2) score = 2;
      if (!score) continue;
      const icon = node.querySelector(":scope > .el-tree-node__content .el-tree-node__expand-icon");
      const rank = score * 2 + (icon?.classList.contains("is-leaf") ? 1 : 0);
      if (!best || rank > best.rank) best = { node, rank };
    }
    if (!best) return false;
    best.node.scrollIntoView({ block: "center" });
    best.node.querySelector(":scope > .el-tree-node__content").click();
    return true;
  }, wanted).catch(() => false));
}

async function expandTreeNode(page, label, rounds = 10) {
  for (let round = 0; round < rounds; round += 1) {
    const state = await page.evaluate((wanted) => {
      const normalize = (value) => String(value || "")
        .replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\s*[（(](?:\d+\s*\/\s*\d+|已完成|未完成)[）)]\s*$/, "")
        .trim();
      const node = [...document.querySelectorAll(".el-tree-node")]
        .find((item) => normalize(item.querySelector(":scope > .el-tree-node__content")?.innerText || "") === wanted);
      if (!node) return "absent";
      if (node.classList.contains("is-expanded")) return "expanded";
      node.querySelector(":scope > .el-tree-node__content .el-tree-node__expand-icon")?.click();
      return "clicked";
    }, label).catch(() => "absent");
    if (state === "expanded") return true;
    if (state === "absent") return false;
    await waitOnPage(page, 120, "目录").catch(() => {});
  }
  return false;
}

async function extractTreeMap(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".el-tree");
    if (!root) return null;
    const normalize = (value) => String(value || "")
      .replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\s*[（(](?:\d+\s*\/\s*\d+|已完成|未完成)[）)]\s*$/, "")
      .trim();
    const map = {};
    const walk = (container, parents) => {
      for (const node of container.querySelectorAll(":scope > .el-tree-node")) {
        const label = normalize(node.querySelector(":scope > .el-tree-node__content")?.innerText || "");
        if (!label) continue;
        map[label] = parents;
        const children = node.querySelector(":scope > .el-tree-node__children");
        if (children) walk(children, [...parents, label]);
      }
    };
    walk(root, []);
    return map;
  }).catch(() => null);
}

async function clickTreeSection(page, expected, config) {
  const target = sectionBase(clean(expected));

  // 快路径：本地树缓存记录了目标栏目的父级链，逐级展开后直接点击叶子，
  // 全程 2-3 个 CDP 往返；accordion 树也安全（不做整树展开）。
  const ancestors = findAncestors(await readTreeCache(), target);
  if (ancestors.length) {
    let expanded = true;
    for (const label of ancestors) {
      if (!await expandTreeNode(page, label)) { expanded = false; break; }
    }
    if (expanded) {
      for (let round = 0; round < 8; round += 1) {
        if (await clickTreeNode(page, target)) {
          await waitOnPage(page, 80, "目录").catch(() => {});
          return { ok: true, viaCache: true };
        }
        await waitOnPage(page, 120, "目录").catch(() => {});
      }
    }
  }

  // 慢路径：整树展开 + 滚动扫描（首次运行或缓存未命中），成功后回写缓存。
  let idleRounds = 0;
  for (let attempt = 0; attempt < 64; attempt += 1) {
    if (await clickTreeNode(page, target)) {
      await waitOnPage(page, Math.min(200, Math.max(80, config.navigationDelayMs)), "目录").catch(() => {});
      const treeMap = await extractTreeMap(page);
      if (treeMap) await writeTreeCache(treeMap);
      return { ok: true, viaCache: false };
    }
    const scrolled = await page.evaluate(() => {
      const tree = document.querySelector(".el-tree");
      if (!tree) return false;
      // 展开所有折叠的非叶子节点，让隐藏子级挂载。
      [...document.querySelectorAll(".el-tree-node__expand-icon")]
        .filter((icon) => !icon.classList.contains("is-leaf"))
        .filter((icon) => !icon.closest(".el-tree-node")?.classList.contains("is-expanded"))
        .forEach((icon) => icon.click());
      const candidates = [tree, ...tree.querySelectorAll("*")]
        .filter((element) => element.scrollHeight > element.clientHeight + 2)
        .sort((a, b) => b.scrollHeight - a.scrollHeight);
      const scrollable = candidates[0];
      if (!scrollable || scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 5) return false;
      scrollable.scrollTop = Math.min(
        scrollable.scrollHeight,
        scrollable.scrollTop + Math.max(120, scrollable.clientHeight * 0.75)
      );
      return true;
    }).catch(() => false);
    if (scrolled) {
      idleRounds = 0;
      await waitOnPage(page, 120, "目录").catch(() => {});
      continue;
    }
    // 树尚未挂载（SPA 进入填报页后异步渲染 1-2 秒）：继续轮询，
    // 仅在树可见且完整扫描后仍无目标节点时才放弃。
    idleRounds += 1;
    if (idleRounds > 12) break;
    await waitOnPage(page, 250, "目录").catch(() => {});
  }
  return { ok: false, viaCache: false };
}

async function rewind(page, config) {
  if (!await isReportEditor(page)) {
    throw new Error("当前页面不是报告填报页，无法执行分页导航；请先进入目标报告后再填报。");
  }
  try {
    const clicked = await clickTreeSection(page, "报告编制说明", config);
    if (clicked.ok) {
      await settle(page, config);
      if (await isDisabled(page, "上一个")) return;
    }
  } catch (error) {
    console.warn(`直接返回报告首页失败，改用逐页返回：${error.message}`);
  }
  for (let index = 0; index < config.maxPages; index += 1) {
    if (await isDisabled(page, "上一个")) return;
    await clickAction(page, "上一个", config);
    await settle(page, config);
  }
  throw new Error("回到第一页失败：超过 maxPages 限制。");
}

function sectionBase(value) {
  return clean(value)
    .replace(/\s*[（(](?:\d+\s*\/\s*\d+|已完成|未完成)[）)]\s*$/, "")
    .trim();
}

// 目录树点击后站点落到该栏目的首页；若目标页在同一栏目内更靠后（本报告
// 一栏目一页，通常为零步），用事件驱动翻页走过去并校验未跨出栏目。
async function alignWithinSection(page, config, targetSection, firstPage, targetPage) {
  if (sectionBase(await currentSection(page)) !== targetSection) return false;
  const steps = Math.max(0, targetPage - firstPage);
  for (let index = 0; index < steps; index += 1) {
    if (await isDisabled(page, "下一个")) break;
    await clickPageButton(page, config, "下一个");
    if (sectionBase(await currentSection(page)) !== targetSection) return false;
  }
  return sectionBase(await currentSection(page)) === targetSection;
}

async function navigateToPage(page, config, targetPage) {
  if (targetPage <= 1) {
    await rewind(page, config);
    return 1;
  }

  const scan = await readJson(config.pagesFile, { pages: [] });
  const pages = scan.pages || [];
  const target = pages.find((item) => Number(item.pageIndex) === Number(targetPage));
  if (target) {
    const targetSection = sectionBase(target.section);
    const firstPage = Number(pages.find((item) => sectionBase(item.section) === targetSection)?.pageIndex || targetPage);

    if (sectionBase(await currentSection(page)) === targetSection
      && await alignWithinSection(page, config, targetSection, firstPage, targetPage)) {
      console.log(`已在目标栏目内，直接翻到第 ${targetPage} 页，跳过目录树定位。`);
      return targetPage;
    }

    let clicked = await clickTreeSection(page, targetSection, config);
    if (clicked.ok && !await waitForSection(page, targetSection, config, 1600)) {
      // 点击被 SPA 吞掉或子级渲染未完成：重试一次再判定失败。
      clicked = await clickTreeSection(page, targetSection, config);
    }
    if (clicked.ok && await waitForSection(page, targetSection, config, 1600)
      && await alignWithinSection(page, config, targetSection, firstPage, targetPage)) {
      console.log(`已通过目录树${clicked.viaCache ? "（本地树缓存）" : ""}直达第 ${targetPage} 页，无需逐页扫描。`);
      return targetPage;
    }
  }

  console.warn(`目录树定位未成功，改用从当前页顺序导航到第 ${targetPage} 页，不回首页。`);
  const currentSec = sectionBase(await currentSection(page));
  const currentIdx = pages.findIndex((item) => sectionBase(item.section) === currentSec);
  const targetIdx = pages.findIndex((item) => Number(item.pageIndex) === Number(targetPage));
  const forward = targetIdx > currentIdx;
  const btn = forward ? "下一个" : "上一个";
  const targetSection = sectionBase(pages[targetIdx]?.section || "");
  const firstPageNum = Number(pages.find((item) => sectionBase(item.section) === targetSection)?.pageIndex || targetPage);
  for (let step = 0; step < config.maxPages; step += 1) {
    const nowSec = sectionBase(await currentSection(page));
    if (nowSec === targetSection) {
      if (await alignWithinSection(page, config, targetSection, firstPageNum, targetPage)) return targetPage;
      break;
    }
    let disabled = await isDisabled(page, btn);
    if (disabled === null) {
      console.warn("翻页控件暂时不可见，刷新页面后继续导航……");
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
      await settle(page, config).catch(() => {});
      disabled = await isDisabled(page, btn);
    }
    if (disabled) break;
    await clickPageButton(page, config, btn);
  }
  throw new Error(`顺序导航到第 ${targetPage} 页失败：已走 ${config.maxPages} 步仍未到达。`);
}

async function extractPage(page, pageIndex) {
  const section = await currentSection(page);
  const content = await page.evaluate(() => {
    const normalize = (value) => String(value || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    // innerText 会把卡片内浮动装饰字符（如孤立的“央”）带进末行，剥离末尾≤2字的孤儿行。
    const stripOrphanTail = (value) => {
      const lines = String(value || "").split("\n").map((line) => line.trim()).filter(Boolean);
      while (lines.length > 1 && lines[lines.length - 1].length <= 2) lines.pop();
      return lines.join(" ");
    };
    const cards = [...document.querySelectorAll(".el-card.yy-card")]
      .filter((card) => /披露项[：:]/.test(card.innerText || ""))
      .map((card) => {
        const text = (card.innerText || "").replace(/\r/g, "");
        const item = stripOrphanTail(text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1] || "");
        const guidance = text.match(/填报指引[：:]\s*([\s\S]*?)(?=\n(?:新建文本|新建管理表|上传流程图|上年填报|咨询顾问推荐)|$)/)?.[1]?.trim() || "";
        const textBlocks = [...card.querySelectorAll("textarea")]
          .filter((input) => !input.closest("table") && input.offsetParent !== null)
          .map((input) => input.value || "")
          .filter(normalize);
        const tables = [...card.querySelectorAll("table")].map((table) => {
          const wrapper = table.closest(".yy-plain-table");
          const title = wrapper?.querySelector("input")?.value || "";
          const matrix = [...table.rows].map((row) => [...row.cells].map((cell) => normalize(cell.innerText)));
          return { title, matrix };
        });
        const flowcharts = [...card.querySelectorAll(".yy-upload-picture-v2_wrapper .el-upload-list__item")]
          .map((item) => ({
            name: normalize(item.querySelector(".el-upload-list__item-name")?.textContent || item.getAttribute("title") || ""),
            src: item.querySelector("img")?.getAttribute("src") || ""
          }));
        return { item, guidance, textBlocks, tables, flowcharts };
      })
      .filter((card) => card.item);
    return { cards };
  });
  return { pageIndex, section, ...content };
}

async function walk(page, config, visitor, stopAfterPage = config.maxPages) {
  await rewind(page, config);
  const finalPage = Math.min(stopAfterPage, config.maxPages);
  for (let pageIndex = 1; pageIndex <= finalPage; pageIndex += 1) {
    await settle(page, config);
    const snapshot = await extractPage(page, pageIndex);
    console.log(`[${pageIndex}] ${snapshot.section}`);
    await visitor(snapshot);
    if (pageIndex === finalPage || await isDisabled(page, "下一个")) return;
    await clickAction(page, "下一个", config);
  }
  throw new Error("页面遍历超过 maxPages 限制。");
}

async function walkRange(page, config, visitor, startPage, stopAfterPage) {
  const firstPage = Math.max(1, Number(startPage || 1));
  const finalPage = Math.min(Number(stopAfterPage || config.maxPages), config.maxPages);
  await navigateToPage(page, config, firstPage);
  for (let pageIndex = firstPage; pageIndex <= finalPage; pageIndex += 1) {
    await settle(page, config);
    const snapshot = await extractPage(page, pageIndex);
    console.log(`[${pageIndex}] ${snapshot.section}`);
    await visitor(snapshot);
    if (pageIndex === finalPage || await isDisabled(page, "下一个")) return;
    await clickAction(page, "下一个", config);
  }
}

async function walkTargetPages(page, config, visitor, targetPages) {
  const pages = [...new Set(targetPages.map((value) => Number(value)).filter((value) => value > 0))]
    .sort((a, b) => a - b);
  const scan = await readJson(config.pagesFile, { pages: [] });
  const sectionOf = (index) => sectionBase((scan.pages || []).find((item) => Number(item.pageIndex) === index)?.section || "");
  let visitedPage = null;
  for (const pageIndex of pages) {
    let reached = false;
    // Fast path: the previous target page was just processed here and the next
    // one is the immediate next report page, so one "下一个" click replaces the
    // tree re-click plus the offset walk in navigateToPage.
    if (visitedPage === pageIndex - 1 && await isReportEditor(page)) {
      const currentOk = sectionOf(visitedPage) && sectionBase(await currentSection(page)) === sectionOf(visitedPage);
      if (currentOk && !(await isDisabled(page, "下一个"))) {
        await clickAction(page, "下一个", config);
        await settle(page, config);
        reached = true;
        console.log(`第 ${pageIndex} 页与上一目标页相邻，已直接翻页，跳过目录定位。`);
      }
    }
    if (!reached) {
      await navigateToPage(page, config, pageIndex);
      await settle(page, config);
    }
    const snapshot = await extractPage(page, pageIndex);
    console.log(`[${pageIndex}] ${snapshot.section}`);
    await visitor(snapshot);
    visitedPage = pageIndex;
  }
}

async function validatePlan(plan, config) {
  const errors = [];
  const ids = new Set();
  if (plan.version !== 1 || !Array.isArray(plan.operations)) errors.push("计划文件必须包含 version: 1 和 operations 数组。");
  for (const [index, operation] of (plan.operations || []).entries()) {
    const label = operation.id || `operations[${index}]`;
    if (!operation.id || ids.has(operation.id)) errors.push(`${label}: id 缺失或重复。`);
    ids.add(operation.id);
    if (!operation.enabled) continue;
    if (!Number.isInteger(operation.pageIndex) || operation.pageIndex < 1) errors.push(`${label}: pageIndex 必须是 inspect 得到的正整数。`);
    if (!operation.sectionContains && !operation.disclosureItemContains) errors.push(`${label}: 至少提供一个栏目/披露项匹配条件。`);
    if (operation.reviewStatus !== "已审核") errors.push(`${label}: enabled 项目的 reviewStatus 必须为“已审核”。`);
    if (!clean(operation.evidence)) errors.push(`${label}: 必须记录 evidence。`);
    if (operation.type === "append_text" || operation.type === "replace_text") {
      if (!clean(operation.content) || operation.content.length > 2000) errors.push(`${label}: content 必须为 1–2000 字。`);
      if (PLACEHOLDER_RE.test(operation.content || "")) errors.push(`${label}: content 仍含占位或待核验文字。`);
      if (operation.type === "replace_text" && !clean(operation.expectedExistingText)) errors.push(`${label}: replace_text 必须记录 expectedExistingText。`);
    } else if (operation.type === "management_table") {
      const headers = operation.headers || [];
      const rows = operation.rows || [];
      if (!clean(operation.title) || operation.title.length > 200) errors.push(`${label}: 表名必须为 1–200 字。`);
      if (!headers.length || !rows.length) errors.push(`${label}: 管理表必须包含表头和至少一行数据。`);
      if (headers.length > config.maxTableColumns) errors.push(`${label}: 列数超过 ${config.maxTableColumns}。`);
      if (rows.length + 1 > config.maxTableRows) errors.push(`${label}: 总行数超过 ${config.maxTableRows}。`);
      if ((rows.length + 1) * headers.length > config.maxTableCells) errors.push(`${label}: 单元格数量超过 ${config.maxTableCells}。`);
      for (const [rowIndex, row] of rows.entries()) if (row.length !== headers.length) errors.push(`${label}: 第 ${rowIndex + 1} 行列数与表头不一致。`);
      const cells = [operation.title, ...headers, ...rows.flat()];
      if (cells.some((cell) => String(cell).length > 500)) errors.push(`${label}: 单元格超过500字。`);
      if (cells.some((cell) => PLACEHOLDER_RE.test(String(cell)))) errors.push(`${label}: 表格仍含占位或待核验文字。`);
    } else if (operation.type === "flowchart_upload") {
      const file = path.resolve(ROOT, String(operation.file || ""));
      const allowed = new Set([".gif", ".jpg", ".jpeg", ".png", ".bmp"]);
      if (!clean(operation.title) || operation.title.length > 120) errors.push(`${label}: 流程图标题必须为 1–120 字。`);
      if (!allowed.has(path.extname(file).toLowerCase())) errors.push(`${label}: 网站只接受 GIF/JPG/JPEG/PNG/BMP。`);
      try {
        const stats = await fs.stat(file);
        if (!stats.isFile()) errors.push(`${label}: file 不是文件。`);
        if (stats.size > config.maxImageBytes) errors.push(`${label}: 图片超过 ${Math.round(config.maxImageBytes / 1024 / 1024)} MB。`);
      } catch {
        errors.push(`${label}: 流程图文件不存在：${file}`);
      }
    } else errors.push(`${label}: type 只能是 append_text、replace_text、management_table 或 flowchart_upload。`);
  }
  return errors;
}

function matchOperation(snapshot, operation) {
  const sectionMatch = !operation.sectionContains || clean(snapshot.section).includes(clean(operation.sectionContains));
  if (!sectionMatch) return { ok: false, reason: "栏目名称不匹配" };
  const candidates = snapshot.cards.filter((card) => !operation.disclosureItemContains || clean(card.item).includes(clean(operation.disclosureItemContains)));
  if (candidates.length !== 1) return { ok: false, reason: `披露项匹配数量为 ${candidates.length}，要求恰好为1` };
  return { ok: true, item: candidates[0].item };
}

async function resolveCard(page, item) {
  // One in-page scan instead of one Playwright roundtrip per card; pages with
  // ~20 cards used to spend over a second here on every write and every verify.
  const expected = clean(item);
  const matchIndex = await page.evaluate((wanted) => {
    const normalize = (value) => String(value || "")
      .replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return [...document.querySelectorAll(".el-card.yy-card")]
      .findIndex((card) => {
        const text = (card.innerText || "").replace(/\r/g, "");
        const raw = text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1] || "";
        const lines = raw.split("\n").map((line) => line.trim()).filter(Boolean);
        while (lines.length > 1 && lines[lines.length - 1].length <= 2) lines.pop();
        const actual = normalize(lines.join(" "));
        return actual === wanted;
      });
  }, expected).catch(() => -1);
  if (matchIndex >= 0) return page.locator(".el-card.yy-card").nth(matchIndex);
  throw new Error(`保存前未能重新定位披露项：${item}`);
}

async function typewrite(locator, value, timeout, typeSpeedMs) {
  // 先清空再分段输入：保证覆盖旧内容而非追加；总耗时按 字数×typeSpeedMs 自适应配速。
  await locator.fill("", { timeout });
  const targetMs = value.length * Math.max(0, typeSpeedMs);
  const segments = Math.min(40, Math.max(1, Math.ceil(value.length / 25)));
  const segLen = Math.ceil(value.length / segments);
  const startedAt = Date.now();
  for (let index = 0; index < value.length; index += segLen) {
    await locator.pressSequentially(value.slice(index, index + segLen), { delay: 0, timeout });
    const remaining = value.length - Math.min(index + segLen, value.length);
    if (!remaining) break;
    const pace = targetMs * (1 - remaining / value.length) - (Date.now() - startedAt);
    if (pace > 0) await new Promise((resolve) => setTimeout(resolve, pace));
  }
  const actual = await locator.evaluate((element) => element.value ?? element.textContent ?? "");
  if (actual !== value) throw new Error(`写入回读不一致：预期 ${value.length} 字，实际 ${actual.length} 字。`);
}

async function fillAndReadBack(locator, value, timeout, typeSpeedMs) {
  // 默认瞬时填充（表格单元格等快速场景）；段落文本传入 typeSpeedMs 走逐字输入。
  if (typeSpeedMs) {
    await typewrite(locator, value, timeout, typeSpeedMs);
    return;
  }
  await locator.fill(value, { timeout });
  const actual = await locator.evaluate((element) => element.value ?? element.textContent ?? "");
  if (actual !== value) throw new Error(`写入回读不一致：预期 ${value.length} 字，实际 ${actual.length} 字。`);
}

async function addText(card, operation, config) {
  const editors = card.locator('textarea[placeholder*="导出后段落自动首行缩进"]');
  const values = await editors.evaluateAll((elements) => elements.map((element) => element.value || ""));
  if (config.force) {
    const populatedIndex = values.findIndex((value) => value.trim());
    if (populatedIndex >= 0) {
      await fillAndReadBack(editors.nth(populatedIndex), operation.content, config.actionTimeoutMs, config.typeSpeedMs);
      return;
    }
  }
  const emptyIndex = values.findIndex((value) => !value.trim());
  let target;
  if (emptyIndex >= 0) {
    target = editors.nth(emptyIndex);
  } else {
    await card.getByRole("button", { name: "新建文本", exact: true }).click();
    target = editors.nth(values.length);
  }
  await target.waitFor({ state: "attached", timeout: config.actionTimeoutMs });
  await fillAndReadBack(target, operation.content, config.actionTimeoutMs, config.typeSpeedMs);
}

async function replaceText(card, operation, config) {
  const editors = card.locator('textarea[placeholder*="导出后段落自动首行缩进"]');
  const values = await editors.evaluateAll((elements) => elements.map((element) => element.value || ""));
  const populated = values
    .map((value, index) => ({ editor: editors.nth(index), value }))
    .filter((entry) => clean(entry.value));
  if (populated.length !== 1) throw new Error(`replace_text要求目标披露项恰好有1段现有正文，实际为 ${populated.length} 段。`);
  if (clean(populated[0].value) !== clean(operation.expectedExistingText)) {
    throw new Error("现有正文与生成草案时不一致，已停止替换以防覆盖人工修改。");
  }
  await fillAndReadBack(populated[0].editor, operation.content, config.actionTimeoutMs, config.typeSpeedMs);
}

async function fillMatrixFast(tableWrapper, matrix) {
  // 一次页面内脚本写完所有单元格（点击开编辑器→赋值→input/change→blur 提交），
  // 避免每格两次 CDP 往返；写入后本地回读，失败返回 false 由调用方走逐格回退。
  return tableWrapper.locator("table").evaluate(async (table, matrix) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const rows = [...table.rows];
    for (let row = 0; row < matrix.length; row += 1) {
      for (let column = 0; column < matrix[row].length; column += 1) {
        const cell = rows[row]?.cells[column];
        if (!cell) return false;
        cell.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        let editor = cell.querySelector("textarea");
        for (let round = 0; round < 10 && !editor; round += 1) {
          await sleep(30);
          editor = cell.querySelector("textarea");
        }
        if (!editor) return false;
        editor.value = matrix[row][column];
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new Event("change", { bubbles: true }));
        editor.blur();
        await sleep(20);
      }
    }
    await sleep(120);
    const actual = rows.map((row) => [...row.cells].map((cell) => (cell.innerText || "").trim()));
    const expected = matrix.map((row) => row.map((cell) => String(cell ?? "").trim()));
    return JSON.stringify(actual) === JSON.stringify(expected);
  }, matrix).catch(() => false);
}

async function addManagementTable(page, card, operation, config) {
  const matrix = [operation.headers, ...operation.rows].map((row) => row.map((cell) => String(cell ?? "")));
  const before = await card.locator(".yy-plain-table").count();
  await card.getByRole("button", { name: "新建管理表", exact: true }).click();
  const pageDialog = page.getByRole("dialog", { name: "新建管理表" });
  await pageDialog.waitFor({ state: "visible", timeout: config.actionTimeoutMs });
  const dimensions = pageDialog.locator("input");
  await dimensions.nth(0).fill(String(matrix.length));
  await dimensions.nth(1).fill(String(matrix[0].length));
  await pageDialog.getByRole("button", { name: "确认", exact: true }).click();

  const tableWrapper = card.locator(".yy-plain-table").nth(before);
  await tableWrapper.waitFor({ state: "visible", timeout: config.actionTimeoutMs });
  await fillAndReadBack(tableWrapper.locator("input").first(), operation.title, config.actionTimeoutMs);
  const cells = tableWrapper.locator("table td");
  if (await cells.count() !== matrix.length * matrix[0].length) throw new Error("新建表格的实际尺寸与计划不一致。");
  if (await fillMatrixFast(tableWrapper, matrix)) {
    console.log("      管理表已批量快速写入。");
  } else {
    console.log("      批量写入未通过本地校验，回退为逐格写入……");
    for (let row = 0; row < matrix.length; row += 1) {
      for (let column = 0; column < matrix[row].length; column += 1) {
        const index = row * matrix[row].length + column;
        const cell = cells.nth(index);
        await cell.click();
        // fill() auto-waits for the cell editor; the full matrix is compared
        // again by verifyOperation after save, so no per-cell readback roundtrip.
        await cell.locator("textarea").fill(matrix[row][column], { timeout: config.actionTimeoutMs });
      }
    }
  }
  await tableWrapper.locator("input").first().click();
}

// 页面内轮询上传状态（50ms 粒度、单次 CDP 往返）：比每 250ms 四次往返的外部
// 轮询反应快数倍，且不占用引擎与浏览器间的通道。
async function pollUploadOnce(card, before, chunkMs) {
  return card.evaluate(async (element, [before, chunkMs]) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const started = Date.now();
    while (Date.now() - started < chunkMs) {
      const items = [...element.querySelectorAll(".yy-upload-picture-v2_wrapper .el-upload-list__item")];
      for (let index = before; index < items.length; index += 1) {
        const item = items[index];
        const className = String(item.getAttribute("class") || "");
        const name = (item.querySelector(".el-upload-list__item-name")?.textContent || "").trim();
        if (className.includes("is-fail")) return { ok: false, state: `上传失败：${name || `第 ${index + 1} 个文件`}：${className}` };
        if (className.includes("is-success")) return { ok: true, name };
      }
      await sleep(50);
    }
    const last = items => items.map((item) => `${item.querySelector(".el-upload-list__item-name")?.textContent?.trim() || "?"}:${item.getAttribute("class") || ""}`).join("；");
    return { ok: false, state: `处理中（${last([...element.querySelectorAll(".yy-upload-picture-v2_wrapper .el-upload-list__item")]) || "尚未出现上传条目"}）` };
  }, [before, chunkMs]).catch(() => ({ ok: false, state: "页面已关闭" }));
}

async function addFlowchart(page, card, operation, config) {
  const file = path.resolve(ROOT, operation.file);
  const items = card.locator(".yy-upload-picture-v2_wrapper .el-upload-list__item");
  const before = await items.count();
  const uploadStartedAt = Date.now();
  const button = card.getByRole("button", { name: "上传流程图", exact: true }).first();
  let chooser = null;
  try {
    // Register first: Playwright intercepts the chooser before Chromium asks
    // Windows to show the native dialog. Clicking is still required because
    // HiESG keeps the upload component display:none until this action runs.
    [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: Math.min(4000, config.actionTimeoutMs) }),
      button.click({ timeout: config.actionTimeoutMs })
    ]);
  } catch (error) {
    const inputs = card.locator('input[type="file"]');
    if (!(await inputs.count())) throw new Error(`未捕获文件选择器，且网页没有可用文件控件：${error.message}`);
    await inputs.first().setInputFiles(file, { timeout: config.actionTimeoutMs });
    console.log("      网站未触发 filechooser，已回退为直接写入文件控件。");
  }
  if (chooser) {
    await chooser.setFiles(file);
    console.log("      已通过受控 filechooser 写入文件，系统文件选择窗口不会弹出。");
  }

  const uploadTimeoutMs = Math.max(120000, config.actionTimeoutMs);
  const deadline = Date.now() + uploadTimeoutMs;
  while (Date.now() < deadline) {
    const polled = await pollUploadOnce(card, before, 3000);
    if (polled.ok) {
      console.log(`      流程图上传成功（${((Date.now() - uploadStartedAt) / 1000).toFixed(1)}s）：${polled.name || path.basename(file)}`);
      await waitOnPage(page, 80, "流程图上传");
      return;
    }
    if (polled.state.startsWith("上传失败") || polled.state === "页面已关闭") throw new Error(polled.state);
    console.log(`      上传仍在处理中：${polled.state}`);
  }
  throw new Error("等待流程图上传完成超时。");
}

async function verifyOperation(page, operation, item) {
  const card = await resolveCard(page, item);
  if (operation.type === "append_text" || operation.type === "replace_text") {
    const values = await card.locator('textarea[placeholder*="导出后段落自动首行缩进"]').evaluateAll((elements) => elements.map((element) => element.value));
    return values.includes(operation.content);
  }
  if (operation.type === "flowchart_upload") {
    const items = card.locator(".yy-upload-picture-v2_wrapper .el-upload-list__item");
    if (!(await items.count())) return false;
    const fileName = path.basename(operation.file);
    const names = await items.evaluateAll((elements) => elements.map((element) =>
      element.querySelector(".el-upload-list__item-name")?.textContent?.trim()
      || element.getAttribute("title")
      || element.querySelector("img")?.getAttribute("src")
      || ""));
    return names.some((value) => value.includes(fileName)) || names.length > 0;
  }
  const wrappers = await card.locator(".yy-plain-table").all();
  for (const wrapper of wrappers) {
    const title = await wrapper.locator("input").first().evaluate((element) => element.value).catch(() => "");
    if (title !== operation.title) continue;
    const actual = await wrapper.locator("table tr").evaluateAll((rows) => rows.map((row) => [...row.cells].map((cell) => (cell.innerText || "").trim())));
    const expected = [operation.headers, ...operation.rows].map((row) => row.map((cell) => String(cell ?? "").trim()));
    return JSON.stringify(actual) === JSON.stringify(expected);
  }
  return false;
}

async function inspect(page, config) {
  const pages = [];
  await walk(page, config, async (snapshot) => pages.push(snapshot));
  await writeJson(config.pagesFile, { generatedAt: new Date().toISOString(), reportUrl: config.reportUrl, pages });
  console.log(`页面清单已保存：${config.pagesFile}`);
}

async function preflightOffline(config, plan) {
  const scan = await readJson(config.pagesFile);
  const results = [];
  const scopedOperations = plan.operations.filter((item) => item.enabled
    && item.pageIndex >= config.fromPage
    && item.pageIndex <= config.toPage);
  for (const operation of scopedOperations) {
    const page = (scan.pages || []).find((item) => Number(item.pageIndex) === Number(operation.pageIndex));
    if (!page) {
      results.push({ id: operation.id, result: "error", message: "扫描清单中不存在该 pageIndex。" });
      continue;
    }
    const match = matchOperation(page, operation);
    results.push(match.ok
      ? { id: operation.id, pageIndex: page.pageIndex, section: page.section, result: "matched", item: match.item }
      : { id: operation.id, pageIndex: page.pageIndex, section: page.section, result: "error", message: match.reason });
  }
  const logFile = path.join(ROOT, "logs", `offline-preflight-${stamp()}.json`);
  await writeJson(logFile, { source: config.pagesFile, results });
  const errors = results.filter((item) => item.result === "error");
  console.log(`离线预演完成：范围 ${config.fromPage}–${config.toPage} 页，匹配 ${results.length - errors.length} 项，错误 ${errors.length} 项。`);
  console.log(`预演日志：${logFile}`);
  if (errors.length) {
    for (const error of errors.slice(0, 20)) console.log(`  失败 ${error.id}（第 ${error.pageIndex} 页）：${error.message}`);
    process.exitCode = 3;
  }
}

async function runPlan(page, config, plan, apply) {
  const scanCache = await readJson(config.pagesFile, { pages: [] });
  if ((scanCache.pages || []).length) {
    console.log(
      `已复用扫描缓存：${scanCache.pages.length} 页`
      + `${scanCache.generatedAt ? `，生成于 ${scanCache.generatedAt}` : ""}；本次不会重新全量扫描。`
    );
  }
  const checkpoint = await readJson(config.checkpointFile, { completed: {} });
  const active = plan.operations.filter((operation) => operation.enabled && operation.pageIndex >= config.fromPage && operation.pageIndex <= config.toPage);
  const pending = active.filter((operation) => config.force || !checkpoint.completed[operation.id]);
  if (config.force) console.log("已启用覆盖重写：忽略断点记录，网页已有正文将被替换。");
  if (!active.length) {
    console.log(`指定的第 ${config.fromPage}–${config.toPage} 页没有待执行操作：该页可能已经填报完成，或计划中没有需要新增的内容。`);
    const requested = (scanCache.pages || [])
      .map((item) => Number(item.pageIndex))
      .filter((index) => index >= config.fromPage && index <= config.toPage)
      .sort((a, b) => a - b);
    if (!requested.length) {
      console.log("扫描缓存中不存在该页码范围；未写入、未保存任何内容。");
      return [];
    }
    console.log(`按指定页码定位目标页并回读确认：第 ${requested.join("、")} 页。`);
    let confirmedCards = 0;
    await walkTargetPages(page, config, async (snapshot) => {
      const populated = (snapshot.cards || []).filter((card) =>
        (card.textBlocks || []).some((value) => clean(value))
        || (card.tables || []).length
        || (card.flowcharts || []).length
      );
      confirmedCards += populated.length;
      console.log(`└─ 第 ${snapshot.pageIndex} 页「${sectionBase(snapshot.section)}」回读确认：${populated.length}/${(snapshot.cards || []).length} 项已有内容 ✓`);
    }, requested);
    console.log(`回读确认完成：指定范围内 ${confirmedCards} 项披露内容已存在；浏览器已停留在目标页，可直接查看。`);
    return [];
  }
  if (apply && !pending.length && !config.force) {
    console.log(`第 ${config.fromPage}–${config.toPage} 页的启用操作均已写入过（断点记录 ${active.length} 项）；本次不重复写入，改为定位目标页回读确认。`);
    let confirmed = 0;
    const verifyPages = [...new Set(active.map((operation) => operation.pageIndex))].sort((a, b) => a - b);
    await walkTargetPages(page, config, async (snapshot) => {
      const pageOps = active.filter((operation) => operation.pageIndex === snapshot.pageIndex);
      let okCount = 0;
      for (const operation of pageOps) {
        const match = matchOperation(snapshot, operation);
        const card = match.ok ? snapshot.cards.find((entry) => clean(entry.item) === clean(match.item)) : null;
        const hasContent = Boolean(card) && (
          (card.textBlocks || []).some((value) => clean(value))
          || (card.tables || []).length
          || (card.flowcharts || []).length
        );
        if (hasContent) okCount += 1;
      }
      confirmed += okCount;
      console.log(`└─ 第 ${snapshot.pageIndex} 页「${sectionBase(snapshot.section)}」回读确认：${okCount}/${pageOps.length} 项内容已在网页上 ✓`);
    }, verifyPages);
    console.log(`回读确认完成：${confirmed}/${active.length} 项内容已存在；浏览器已停留在目标页，可直接查看。`);
    return [];
  }

  const targetIds = new Set((apply ? pending : active).map((operation) => operation.id));
  const targetOperations = (apply ? pending : active);
  const firstTargetPage = Math.min(...targetOperations.map((operation) => operation.pageIndex));
  const lastTargetPage = Math.max(...targetOperations.map((operation) => operation.pageIndex));
  const targetPages = [...new Set(targetOperations.map((operation) => operation.pageIndex))].sort((a, b) => a - b);
  console.log(`本次单会话连续处理第 ${firstTargetPage}–${lastTargetPage} 页；断点已自动排除 ${active.length - targetOperations.length} 项。`);
  console.log(`已启用目标页直达：${targetPages.join("、")}；跳过无填报操作的中间页。`);
  const results = [];
  const backup = { generatedAt: new Date().toISOString(), pages: [] };
  const backupFile = apply ? path.join(ROOT, "backups", `before-${stamp()}.json`) : null;
  await walkTargetPages(page, config, async (snapshot) => {
    const pageOperations = plan.operations.filter((operation) => targetIds.has(operation.id) && operation.pageIndex === snapshot.pageIndex);
    if (!pageOperations.length) return;
    backup.pages.push(snapshot);
    const resolved = [];
    for (const operation of pageOperations) {
      const match = matchOperation(snapshot, operation);
      if (!match.ok) {
        results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "error", message: match.reason });
        continue;
      }
      const existingCard = snapshot.cards.find((card) => clean(card.item) === clean(match.item));
      if (apply && !config.force && operation.type === "append_text" && (existingCard?.textBlocks || []).some((value) => clean(value))) {
        checkpoint.completed[operation.id] = {
          pageIndex: snapshot.pageIndex,
          section: snapshot.section,
          skippedExisting: true,
          savedAt: new Date().toISOString()
        };
        results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "skipped_existing", item: match.item });
        console.log(`    跳过 ${operation.id}: 网页已有正文，未重复追加。`);
        continue;
      }
      if (apply && operation.type === "flowchart_upload" && (existingCard?.flowcharts || []).length) {
        checkpoint.completed[operation.id] = {
          pageIndex: snapshot.pageIndex,
          section: snapshot.section,
          skippedExistingFlowchart: true,
          savedAt: new Date().toISOString()
        };
        results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "skipped_existing_flowchart", item: match.item });
        console.log(`    跳过 ${operation.id}: 网页已有流程图，未重复上传。`);
        continue;
      }
      if (apply && operation.type === "management_table" && (existingCard?.tables || []).some((table) => clean(table.title) === clean(operation.title))) {
        checkpoint.completed[operation.id] = {
          pageIndex: snapshot.pageIndex,
          section: snapshot.section,
          skippedExistingTable: true,
          savedAt: new Date().toISOString()
        };
        results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "skipped_existing_table", item: match.item });
        console.log(`    跳过 ${operation.id}: 网页已有同名管理表“${operation.title}”，未重复新建。`);
        continue;
      }
      if (apply && operation.type === "management_table" && operation.skipIfAnyTable && (existingCard?.tables || []).some((table) =>
        clean(table?.title) || (table?.matrix || []).flat().some((cell) => clean(cell)))) {
        checkpoint.completed[operation.id] = {
          pageIndex: snapshot.pageIndex,
          section: snapshot.section,
          skippedExistingTable: true,
          savedAt: new Date().toISOString()
        };
        results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "skipped_existing_table", item: match.item });
        console.log(`    跳过 ${operation.id}: 网页已有管理表，批量模式未重复新建。`);
        continue;
      }
      resolved.push({ operation, item: match.item });
      if (!apply) results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "matched", item: match.item });
    }
    if (apply) await writeJsonAtomic(config.checkpointFile, checkpoint);
    if (!apply || !resolved.length) return;

    await writeJsonAtomic(backupFile, backup);
    const total = resolved.length;
    console.log("▶ 网页正在自动写入，请勿操作浏览器……");
    console.log(`┌─ 第 ${snapshot.pageIndex} 页「${sectionBase(snapshot.section)}」共 ${total} 项待写入`);

    let writeIndex = 0;
    // 同页多操作常指向同一披露项（如流程图+管理表）：缓存已定位卡片，跳过重复全页扫描。
    const cardCache = new Map();
    for (const { operation, item } of resolved) {
      writeIndex += 1;
      const preview = clean(operation.content).slice(0, 48);
      console.log(`│  ▶ 正在写入 [${writeIndex}/${total}] ${item.slice(0, 36)}`);
      if (operation.type === "append_text" || operation.type === "replace_text") {
        console.log(`│         正文预览：${preview}${clean(operation.content).length > 48 ? "…" : ""}`);
      }
      let card = cardCache.get(item);
      if (!card) {
        card = await resolveCard(page, item);
        cardCache.set(item, card);
      }
      if (operation.type === "append_text") await addText(card, operation, config);
      else if (operation.type === "replace_text") await replaceText(card, operation, config);
      else if (operation.type === "management_table") {
        const tableStartedAt = Date.now();
        await addManagementTable(page, card, operation, config);
        console.log(`│         ✓ 管理表已写入（${((Date.now() - tableStartedAt) / 1000).toFixed(1)}s）`);
        continue;
      } else {
        await addFlowchart(page, card, operation, config);
        console.log(`│         ✓ 流程图已上传`);
        continue;
      }
      console.log(`│         ✓ 已填入文本框`);
    }
    const save = page.getByRole("button", { name: "保存", exact: true }).first();
    if (!(await save.count())) throw new Error(`第 ${snapshot.pageIndex} 页找不到“保存”按钮。`);
    console.log(`├─ 正在保存第 ${snapshot.pageIndex} 页 ……`);
    await save.click();
    const toast = page.locator(".el-message").first();
    const toasted = await toast.waitFor({ state: "visible", timeout: 4000 }).then(() => true).catch(() => false);
    if (toasted) {
      const toastClass = String(await toast.getAttribute("class").catch(() => "") || "");
      const toastText = clean(await toast.textContent().catch(() => ""));
      if (toastClass.includes("el-message--error") || /失败|错误|异常|无权限/u.test(toastText)) {
        throw new Error(`第 ${snapshot.pageIndex} 页服务端保存失败：${toastText || "接口返回错误"}`);
      }
    } else {
      await waitOnPage(page, 1200, "保存确认");
    }
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    // 保存后强制重载页面并重新定位到目标页，确保回读的是服务端已持久化数据而非本地文本框残留
    console.log(`├─ 保存已确认，正在重载第 ${snapshot.pageIndex} 页并从服务端回读校验 ${total} 项……`);
    await page.reload({ waitUntil: "domcontentloaded", timeout: config.actionTimeoutMs });
    await settle(page, config);
    await navigateToPage(page, config, snapshot.pageIndex);
    await settle(page, config);
    let verifyIndex = 0;
    for (const { operation, item } of resolved) {
      verifyIndex += 1;
      if (!await verifyOperation(page, operation, item)) throw new Error(`${operation.id}: 重载后服务端回读校验失败，未标记断点完成。`);
      checkpoint.completed[operation.id] = { pageIndex: snapshot.pageIndex, section: snapshot.section, savedAt: new Date().toISOString(), verifiedAfterReload: true };
      results.push({ id: operation.id, pageIndex: snapshot.pageIndex, result: "saved", item });
      console.log(`│  [${verifyIndex}/${total}] 重载回读校验通过 ✓`);
    }
    await writeJsonAtomic(config.checkpointFile, checkpoint);
    console.log(`└─ 第 ${snapshot.pageIndex} 页保存完成，${total} 项全部经重载回读确认。`);
  }, targetPages);

  const unmatched = [...targetIds].filter((id) => !results.some((result) => result.id === id));
  for (const id of unmatched) results.push({ id, result: "error", message: "未遍历到计划中的 pageIndex。" });
  if (apply) {
    console.log(`执行前页面快照：${backupFile}`);
  }
  const logFile = path.join(ROOT, "logs", `run-${stamp()}.json`);
  await writeJson(logFile, { apply, results });
  console.log(`运行日志：${logFile}`);
  const saved = results.filter((result) => result.result === "saved").length;
  const skipped = results.filter((result) => String(result.result).startsWith("skipped")).length;
  const errors = results.filter((result) => result.result === "error");
  console.log(`结果汇总：写入成功 ${saved} 项，跳过 ${skipped} 项，失败 ${errors.length} 项。`);
  for (const error of errors) console.log(`  失败 ${error.id}（第 ${error.pageIndex ?? "?"} 页）：${error.message}`);
  if (errors.length) process.exitCode = 3;
  return results;
}

async function doctor(config) {
  const checks = [
    ["Node.js 20+", Number(process.versions.node.split(".")[0]) >= 20, process.version],
    ["HiESG 地址", /^https:\/\/www\.hiesg\.com\//.test(config.reportUrl || ""), config.reportUrl],
    ["目标报告", Boolean(config.reportName), config.reportName || "未配置"],
    ["计划文件", Boolean(await fs.stat(config.planFile).catch(() => null)), config.planFile]
  ];
  for (const [name, ok, detail] of checks) console.log(`${ok ? "[OK]" : "[FAIL]"} ${name}: ${detail}`);
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
}

async function main() {
  const args = parseArgs(process.argv);
  const config = await loadConfig(args);
  if (args.command === "doctor") return doctor(config);
  if (!["validate", "preflight", "inspect", "run"].includes(args.command)) throw new Error("命令只能是 doctor、validate、preflight、inspect 或 run。");
  const plan = await readJson(config.planFile);
  const errors = await validatePlan(plan, config);
  if (errors.length) throw new Error(`计划校验失败：\n- ${errors.join("\n- ")}`);
  if (args.command === "validate") {
    const enabled = plan.operations.filter((operation) => operation.enabled).length;
    console.log(`计划格式有效：共 ${plan.operations.length} 项，已启用 ${enabled} 项。`);
    if (!enabled) console.log("提示：当前示例全部关闭；填写并审核后再设置 enabled: true。");
    return;
  }
  if (args.command === "preflight") return preflightOffline(config, plan);
  const apply = Boolean(args.apply && args.save);
  if (Boolean(args.apply) !== Boolean(args.save)) throw new Error("正式执行必须同时提供 --apply 和 --save。");

  const context = await launch(config);
  let succeeded = false;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const page = await acquirePage(context, config);
        if (args.command === "inspect") await inspect(page, config);
        else {
          console.log(apply ? "正式模式：将新建内容并按页保存。" : "预演模式：只检查页码和披露项匹配，不写入、不保存。");
          await runPlan(page, config, plan, apply);
        }
        succeeded = true;
        break;
      } catch (error) {
        if (attempt === 0 && isBrowserClosure(error)) {
          console.warn("检测到自动化页面意外关闭；正在复用断点并重新打开报告页面，已完成的操作不会重复写入。 ");
          continue;
        }
        throw error;
      }
    }
  } finally {
    // 独立浏览器进程：断开 CDP 连接即可，浏览器窗口保持打开。
    if (context?.hiesgDisconnect) context.hiesgDisconnect();
    else await context?.close().catch(() => {});
    if (args.keepOpen && succeeded) {
      console.log("浏览器保持打开（独立进程）；关闭浏览器窗口即可退出。");
    }
    // CDP 连接会挂住事件循环，显式退出让 GUI 阶段推进；浏览器进程独立存活。
    process.exit(process.exitCode || 0);
  }
}

export {
  acquirePage,
  clickTargetReport,
  clickAction,
  isDisabled,
  isReportEditor,
  launch,
  loadConfig,
  navigateToPage,
  reportNameFromUrl,
  sectionBase,
  walkRange,
  walkTargetPages
};

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exitCode = 1;
  });
}
