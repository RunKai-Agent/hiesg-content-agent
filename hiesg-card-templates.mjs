#!/usr/bin/env node
// 提取每张披露卡片的填报需求与网站自带模板（优秀模板/咨询顾问推荐/上年填报等），
// 保存到 hiesg-card-templates.json，供图表生成器沿用网站模板风格。
import fs from "node:fs/promises";
import process from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, loadConfig, navigateToPage, isReportEditor, clickTargetReport } from "./hiesg-content-agent.mjs";

function pageIsOpen(page) {
  try {
    page.url();
    return !page.isClosed();
  } catch {
    return false;
  }
}

function pageUrlSafe(page) {
  try {
    return page.url() || "";
  } catch {
    return "";
  }
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(ROOT, "hiesg-card-templates.json");

const clean = (value) => String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();


// 站点登录/跳转流程可能关闭当前标签页（Target page ... has been closed）。
// 这里全程容错：页面丢失时自动改用上下文中的其他页面（或新开页面）继续等待，
// 所有等待与探测都包 catch，绝不让等待循环把整个提取任务带崩。
export async function enterReport(context, initialPage, config, timeoutMs = 1800000) {
  const reportListUrl = `${config.reportUrl.split("/#/")[0]}/#/reportApp/esgReport/landingPage`;
  const pageUrl = (candidate) => {
    try { return candidate.url(); } catch { return ""; }
  };
  const isOpen = (candidate) => {
    try { candidate.url(); return !candidate.isClosed(); } catch { return false; }
  };
  let page = initialPage;
  const ensurePage = async () => {
    if (isOpen(page)) return page;
    const survivors = context.pages().filter((item) => pageUrl(item).includes("hiesg.com"));
    page = survivors[0] || context.pages()[0] || await context.newPage();
    console.log(`[恢复] 原标签页已被站点关闭，改用当前页面继续：${pageUrl(page).slice(0, 80) || "about:blank"}`);
    return page;
  };
  page = await ensurePage();
  if (!await isReportEditor(page) && !pageUrl(page).includes("/#/reportApp/esgReport/landingPage")) {
    await page.goto(reportListUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
  }
  await page.bringToFront().catch(() => {});
  const deadline = Date.now() + timeoutMs;
  let lastNote = 0;
  while (Date.now() < deadline) {
    page = await ensurePage();
    // 点击报告标题后，站点通常在“新标签页”打开编辑器：优先在整个浏览器里
    // 找编辑器页，找到就切过去等它加载完成，而不是反复点击列表行。
    const editorTab = context.pages().find((item) => pageUrl(item).includes("hiesg.com/#/reportApp/esgReport/appPage"));
    if (editorTab) {
      page = editorTab;
      if (await isReportEditor(page)) return page;
      await page.waitForTimeout(1500).catch(() => {});
      continue;
    }
    const loginField = await page.locator('input[type="password"]').count().catch(() => 0);
    if (loginField) {
      if (Date.now() - lastNote > 20000) {
        console.log("[等待] 请在打开的浏览器窗口中完成 HiESG 登录（登录后自动继续，最长等待 30 分钟）……");
        lastNote = Date.now();
      }
      await page.waitForTimeout(2000).catch(() => {});
      continue;
    }
    if (pageUrl(page).includes("/#/reportApp/esgReport/landingPage")) {
      // 复用引擎的点击逻辑：精确标题 + force 点击 + DOM 直触发 + 新标签页轮询。
      const opened = await clickTargetReport(page, config);
      if (opened) return opened;
      if (Date.now() - lastNote > 20000) {
        console.log("[等待] 报告列表未见目标报告，可能需要先登录 HiESG……");
        lastNote = Date.now();
        await page.goto(reportListUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
      }
      await page.waitForTimeout(2500).catch(() => {});
      continue;
    }
    // 未登录时站点会把列表页重定向回首页：点开登录框，用户完成登录后自动继续。
    if (Date.now() - lastNote > 20000) {
      console.log("[等待] 未检测到登录态，已打开登录入口；请在浏览器窗口中完成 HiESG 登录……");
      lastNote = Date.now();
    }
    const loginLink = page.getByText("登录", { exact: true }).first();
    if (await loginLink.count().catch(() => 0)) await loginLink.click({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(1500).catch(() => {});
    if (!(await page.locator('input[type="password"]').count().catch(() => 0))) {
      await page.goto(reportListUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
    }
    await page.waitForTimeout(2000).catch(() => {});
  }
  return null;
}

// 页面内通用内容采集：优先在“可见弹层/抽屉”里找表格与正文，
// 找不到弹层时退而抓取比点击前新增的可见表格（有些模板直接插进页面）。
const IN_PAGE_DUMP = `
(beforeTableCount, wholePage) => {
  const tidy = (v) => String(v ?? "").replace(/[\\u00a0\\u200b-\\u200d\\ufeff]/g, " ").replace(/\\s+/g, " ").trim();
  // 用矩形尺寸判断可见性：Element UI 隐藏的 dialog wrapper（display:none）一直是
  // position:fixed 且存在于 DOM，按样式判断会误把空壳当可见弹层。
  const visible = (el) => { try { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; } catch { return false; } };
  const buildDump = (host) => ({
    title: tidy(host.querySelector("[class*='title'], .el-dialog__title, .el-drawer__title")?.textContent || ""),
    text: tidy(host.innerText || "").slice(0, 1200),
    tables: [...host.querySelectorAll("table")].map((table) => ({
      headers: [...table.querySelectorAll("thead th, tr:first-child th")].map((th) => tidy(th.innerText)),
      rows: [...table.querySelectorAll("tbody tr")].slice(0, 8).map((tr) => [...tr.querySelectorAll("td")].map((td) => tidy(td.innerText).slice(0, 60)))
    })),
    imageCount: host.querySelectorAll("img").length
  });
  const overlays = [...document.querySelectorAll(".el-dialog__wrapper, .el-drawer__wrapper, [role='dialog'], [class*='dialog'], [class*='drawer']")]
    .filter(visible);
  const host = overlays[overlays.length - 1];
  if (host) {
    const dump = buildDump(host);
    if (dump.tables.length || dump.text.length > 20) return dump;
  }
  if (wholePage) return buildDump(document.body);
  const visibleTables = [...document.querySelectorAll("table")].filter(visible);
  if (beforeTableCount >= 0 && visibleTables.length > beforeTableCount) {
    const table = visibleTables[visibleTables.length - 1];
    return buildDump(table.closest(".el-card, .el-dialog, div") || document.body);
  }
  return null;
}`;

async function extractCardTemplates(page, card, config) {
  const context = page.context();
  // 卡片框架先渲染，“上年填报/咨询顾问推荐…”等按钮异步晚出现：
  // 标签为空时轮询重试（最多约 8 秒），否则永远抓不到模板入口。
  const collectLabels = () => card.evaluate((element) => {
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
  }).catch(() => []);
  let labels = await collectLabels();
  for (let round = 0; round < 8 && !labels.length; round += 1) {
    await page.waitForTimeout(1000).catch(() => {});
    labels = await collectLabels();
  }
  if (!labels.length) {
    // 调试：标签为空时输出卡片内全部按钮文本，便于定位渲染差异。
    const debug = await card.evaluate((element) => {
      const tidy = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      return {
        buttons: [...new Set([...element.querySelectorAll("button, a, span, .el-link")].map((node) => tidy(node.innerText || node.textContent)).filter(Boolean))].slice(0, 12),
        textHead: tidy(element.innerText).slice(0, 40)
      };
    }).catch(() => null);
    console.log(`      [调试] 无模板标签：buttons=${JSON.stringify(debug?.buttons || [])} text=${JSON.stringify(debug?.textHead || "")}`);
  }
  const templates = [];
  // 案例面板（yy-excellent-case_readonly）是全局单实例、跨卡片复用：点击只原地
  // 更新内容、节点不重建。用“内容签名”识别每次点击后的新内容。
  const casePanelSignature = () => page.evaluate(() => {
    const roots = [...document.querySelectorAll(".yy-excellent-case_readonly")];
    const root = roots[roots.length - 1];
    if (!root) return "";
    const tabs = [...root.querySelectorAll(".yy-excellent-case_tab")].map((t) => String(t.textContent || "").trim()).join("/");
    const active = String(root.querySelector(".yy-excellent-case_tab.is-active")?.textContent || "").trim();
    const detail = String(root.querySelector(".yy-excellent-case_details")?.textContent || "").trim().slice(0, 60);
    return `${tabs}|${active}|${detail}`;
  }).catch(() => "");
  const casePanelState = () => page.evaluate(() => {
    const roots = [...document.querySelectorAll(".yy-excellent-case_readonly")];
    const root = roots[roots.length - 1];
    if (!root) return { exists: false };
    const detail = String(root.querySelector(".yy-excellent-case_details")?.textContent || "").trim();
    return { exists: true, detailLen: detail.length, noData: /暂无数据/.test(String(root.textContent || "")) && detail.length <= 20 };
  }).catch(() => ({ exists: false }));
  for (const label of labels) {
    try {
      const tabsBefore = new Set(context.pages());
      const tableCountBefore = await page.evaluate(() => document.querySelectorAll("table").length).catch(() => -1);
      // 先给当前可见 toast 打标记，再点击：Element Plus 的提示在点击处理器里同步创建、
      // 瞬间出现，若点击后才打标记，新提示会被误当成既有提示而漏检。
      await page.evaluate(() => {
        for (const node of document.querySelectorAll(".el-message, .el-notification")) {
          try {
            const rect = node.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) node.setAttribute("data-hiesg-seen", "1");
          } catch {}
        }
      }).catch(() => {});
      // 案例面板签名基准（须在点击前采集；面板单实例复用，靠签名变化识别新内容）
      const caseSigBase = await casePanelSignature();
      // 站点框架只信任 isTrusted=true 的真实点击，DOM 合成点击（node.click()）
      // 打不开模板弹层；优先用 Playwright force:true 触发可信点击，失败再退回 DOM 直触发。
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      let clickedVia = "";
      const realTarget = card.locator("button, a, .el-link").filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) }).first();
      if (await realTarget.count().catch(() => 0)) {
        await realTarget.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        try {
          await realTarget.click({ force: true, timeout: 4000 });
          clickedVia = "real";
        } catch {
          clickedVia = "";
        }
      }
      if (!clickedVia) {
        clickedVia = await card.evaluate((element, labelText) => {
          const tidy = (value) => String(value || "").replace(/\s+/g, " ").trim();
          const exact = (list) => list.filter((node) => tidy(node.textContent) === labelText);
          const buttons = exact([...element.querySelectorAll("button")]);
          if (buttons.length) { buttons[0].click(); return "button"; }
          const links = exact([...element.querySelectorAll("a, .el-link")]);
          if (links.length) { links[0].click(); return "link"; }
          const spans = exact([...element.querySelectorAll("span")]).filter((node) => !node.closest("button"));
          if (spans.length) { spans[0].click(); return "span"; }
          return "";
        }, label).catch(() => "");
      }
      if (!clickedVia) throw new Error(`未找到可点击的「${label}」入口`);
      if (process.env.HIESG_DEBUG) console.log(`      [点击] ${label}（${clickedVia}）已触发，等待内容……`);

      // 优秀案例：面板单实例复用，点击前先记内容签名，点击后轮询签名变化；
      // 面板明确显示“暂无数据”则记录无案例。绝不隐藏/移除面板，避免破坏复用。
      if (/优秀案例/.test(label)) {
        const sigBefore = caseSigBase;
        let phase = "pending";
        for (let round = 0; round < 18 && phase === "pending"; round += 1) {
          await page.waitForTimeout(500).catch(() => {});
          const sig = await casePanelSignature();
          if (!sig || sig === sigBefore) continue;
          const state = await casePanelState();
          if (state.noData) { phase = "noData"; break; }
          if (state.detailLen > 20) phase = "ready";
        }
        if (phase === "ready") {
          const tabLocator = page.locator(".yy-excellent-case_readonly .yy-excellent-case_tab");
          const tabCount = await tabLocator.count().catch(() => 0);
          const capturedTabs = new Set();
          for (let tabIndex = 0; tabIndex < tabCount; tabIndex += 1) {
            const tab = tabLocator.nth(tabIndex);
            const tabText = (await tab.innerText().catch(() => "") || "").trim();
            if (!tabText || capturedTabs.has(tabText)) continue;
            capturedTabs.add(tabText);
            await tab.click({ force: true, timeout: 3000 }).catch(() => {});
            await page.waitForTimeout(1200).catch(() => {});
            const caseDump = await page.evaluate(() => {
              const tidy = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
              const roots = [...document.querySelectorAll(".yy-excellent-case_readonly")];
              const root = roots[roots.length - 1];
              if (!root) return null;
              const text = tidy(root.querySelector(".yy-excellent-case_details")?.innerText || "");
              return text.length > 20 ? { text } : null;
            }).catch(() => null);
            if (caseDump) templates.push({ source: `优秀案例·${tabText}`, ...caseDump });
          }
          if (process.env.HIESG_DEBUG) console.log(`      [案例面板] ${capturedTabs.size} 个标签，采集 ${templates.filter((t) => t.source.startsWith("优秀案例")).length} 条`);
        } else if (phase === "noData") {
          templates.push({ source: label, note: "该披露项暂无优秀案例" });
          if (process.env.HIESG_DEBUG) console.log(`      [案例面板] 该披露项暂无优秀案例`);
        } else {
          const toast = await page.evaluate(() => {
            const visible = (el) => { try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch { return false; } };
            return [...document.querySelectorAll(".el-message, .el-notification")]
              .filter((el) => visible(el) && !el.hasAttribute("data-hiesg-seen"))
              .map((el) => String(el.innerText || "").trim()).filter(Boolean).join(" | ").slice(0, 80);
          }).catch(() => "");
          if (toast) templates.push({ source: label, note: toast });
          else if (process.env.HIESG_DEBUG) console.log(`      [案例面板] 内容签名未变化，视为无案例或内容相同`);
        }
        continue;
      }

      // 点击后站点的三种回应：①toast 提示（如“该披露项无预设表格”）→ 该项无模板；
      // ②当前页弹层/抽屉展开模板；③新标签页打开模板。轮询依次探测，toast 命中即提前结束。
      let toastNote = "";
      let dumped = false;
      for (let round = 0; round < 20 && !dumped; round += 1) {
        await page.waitForTimeout(500).catch(() => {});
        if (!toastNote) {
          const toast = await page.evaluate(() => {
            const visible = (el) => { try { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; } catch { return false; } };
            return [...document.querySelectorAll(".el-message, .el-notification")]
              .filter((el) => visible(el) && !el.hasAttribute("data-hiesg-seen"))
              .map((el) => String(el.innerText || "").trim()).filter(Boolean).join(" | ").slice(0, 80);
          }).catch(() => "");
          if (toast) {
            toastNote = toast;
            if (/无预设|暂无|无模板|无案例|无上年|未找到|不存在|无数据/.test(toast)) break;
          }
        }
        const newTabs = context.pages().filter((tab) => !tabsBefore.has(tab) && pageIsOpen(tab));
        for (const tab of newTabs) {
          const url = pageUrlSafe(tab);
          if (/accounts\.google\.com|google\.com\//.test(url)) {
            await tab.close().catch(() => {});
            continue;
          }
          const tabDump = await tab.evaluate(`(${IN_PAGE_DUMP})(-1, true)`).catch(() => null);
          if (process.env.HIESG_DEBUG && tabDump) console.log(`      [新标签] ${url.slice(0, 60)} tables=${tabDump.tables.length} text=${tabDump.text.length}`);
          if (tabDump && (tabDump.tables.length || tabDump.text.length > 20)) {
            templates.push({ source: label, ...tabDump });
            dumped = true;
          }
          await tab.close().catch(() => {});
        }
        if (dumped) break;
        const pageDump = await page.evaluate(`(${IN_PAGE_DUMP})(${tableCountBefore}, false)`).catch(() => null);
        if (process.env.HIESG_DEBUG && pageDump) console.log(`      [弹层] title=${pageDump.title.slice(0, 30)} tables=${pageDump.tables.length} text=${pageDump.text.length}`);
        if (pageDump && (pageDump.tables.length || pageDump.text.length > 20)) {
          templates.push({ source: label, ...pageDump });
          dumped = true;
          break;
        }
      }
      if (!dumped && toastNote) {
        templates.push({ source: label, note: toastNote });
        if (process.env.HIESG_DEBUG) console.log(`      [提示] ${label} → ${toastNote}`);
      }
      const close = page.locator(".el-dialog__headerbtn:visible, .el-drawer__close-btn:visible, [class*='dialog'] .el-icon-close:visible").last();
      if (await close.count().catch(() => 0)) {
        await close.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300).catch(() => {});
      }
      await page.bringToFront().catch(() => {});
    } catch (error) {
      console.log(`      模板「${label}」提取失败：${String(error.message || error).split("\n")[0].slice(0, 80)}`);
    }
  }
  return templates;
}

async function main() {
  const pagesCache = JSON.parse(await fs.readFile(path.join(ROOT, "hiesg-pages.json"), "utf8"));
  let pageNumbers = [...new Set((pagesCache.pages || []).map((entry) => Number(entry.pageIndex)).filter(Number.isInteger))].sort((a, b) => a - b);
  if (!pageNumbers.length) throw new Error("扫描缓存 hiesg-pages.json 为空，请先运行扫描。");
  // --only-pages=11 或 --only-pages=11,12：只提取指定页（调试/补跑用）
  const onlyArg = process.argv.find((argument) => argument.startsWith("--only-pages="));
  if (onlyArg) {
    const wanted = new Set(onlyArg.split("=")[1].split(",").map((token) => Number(token.trim())).filter(Number.isInteger));
    pageNumbers = pageNumbers.filter((number) => wanted.has(number));
    console.log(`[参数] 仅提取指定页：${pageNumbers.join(", ") || "（无匹配页）"}`);
    if (!pageNumbers.length) process.exit(0);
  }
  const config = await loadConfig({ fromPage: pageNumbers[0], toPage: pageNumbers[pageNumbers.length - 1] });
  const context = await launch(config);
  let page = context.pages().find((item) => item.url().includes("hiesg.com")) || context.pages()[0] || await context.newPage();
  page = await enterReport(context, page, config);
  if (!page) throw new Error("等待登录/进入报告编辑页超时。");
  console.log(`已进入报告编辑页，开始提取 ${pageNumbers.length} 页的填报需求与模板……`);

  const results = [];
  const saveIncremental = async (note) => {
    await fs.writeFile(OUTPUT, JSON.stringify({
      reportName: config.reportName,
      capturedAt: new Date().toISOString(),
      complete: false,
      note,
      cards: results
    }, null, 2) + "\n", "utf8").catch(() => {});
  };
  // 关掉 Chrome 同步提示等无关标签页，避免抢焦点/替换编辑器标签页。
  const closeJunkTabs = async (keep) => {
    for (const tab of context.pages()) {
      const url = pageUrlSafe(tab);
      if (tab === keep || !url) continue;
      if (/accounts\.google\.com|google\.com\/|chrome:\/\/|about:blank/.test(url)) {
        await tab.close().catch(() => {});
        console.log(`[清理] 已关闭无关标签页：${url.slice(0, 70)}`);
      }
    }
  };
  const recoverEditor = async () => {
    const survivor = context.pages().find((item) => pageUrlSafe(item).includes("/#/reportApp/esgReport/appPage"));
    if (survivor && pageIsOpen(survivor)) {
      console.log("[恢复] 编辑器标签页仍在，继续使用。");
      return survivor;
    }
    console.log("[恢复] 编辑器标签页丢失，正在从报告列表重新进入……");
    // 原生弹窗（如账号同步气泡）可能让 newPage 直接失败：
    // 优先复用已有标签页，newPage 仅作最后手段。
    let seed = context.pages().find((item) => pageUrlSafe(item).includes("hiesg.com"))
      || context.pages().find((item) => pageUrlSafe(item).startsWith("about:blank"))
      || context.pages()[0];
    if (!seed) seed = await context.newPage().catch(() => null);
    if (!seed) return null;
    const reopened = await enterReport(context, seed, config, 120000).catch(() => null);
    if (reopened) console.log("[恢复] 已重新进入报告编辑页。");
    return reopened;
  };
  await closeJunkTabs(page);
  for (const pageNumber of pageNumbers) {
    if (!pageIsOpen(page) || !pageUrlSafe(page).includes("hiesg.com")) {
      const recovered = await recoverEditor();
      if (!recovered) {
        await saveIncremental("浏览器标签页丢失且无法恢复，已保存此前提取结果");
        throw new Error("编辑器标签页丢失，提取中断（已保存部分结果）。");
      }
      page = recovered;
      await closeJunkTabs(page);
    }
    await navigateToPage(page, config, pageNumber).catch(async (error) => {
      console.log(`第 ${pageNumber} 页导航失败：${String(error.message || error).split("\n")[0]}`);
      const recovered = await recoverEditor();
      if (recovered) {
        page = recovered;
        await navigateToPage(page, config, pageNumber).catch(() => {});
      }
    });
    await page.waitForTimeout(600).catch(() => {});
    const cards = page.locator(".el-card.yy-card").filter({ hasText: "披露项：" });
    const count = await cards.count().catch(() => 0);
    console.log(`第 ${pageNumber} 页：${count} 张披露卡片`);
    for (let index = 0; index < count; index += 1) {
      const card = cards.nth(index);
      const info = await card.evaluate((element) => {
        const tidy = (value) => String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
        const text = (element.innerText || "").replace(/\r/g, "");
        const stripOrphan = (value) => {
          const lines = String(value || "").split("\n").map((line) => line.trim()).filter(Boolean);
          while (lines.length > 1 && lines[lines.length - 1].length <= 2) lines.pop();
          return lines.join(" ");
        };
        return {
          item: stripOrphan(text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1] || ""),
          guidance: tidy(text.match(/填报指引[：:]\s*([\s\S]*?)(?=\n(?:新建文本|新建管理表|上传流程图|上年填报|咨询顾问推荐)|$)/)?.[1] || "")
        };
      }).catch(() => null);
      if (!info?.item) continue;
      const templates = await extractCardTemplates(page, card, config);
      results.push({ pageIndex: pageNumber, ...info, templates });
      const realTemplates = templates.filter((entry) => entry.tables?.length || (entry.text || "").length > 20);
      if (realTemplates.length) console.log(`   ✓ ${info.item.slice(0, 28)} → 模板 ${realTemplates.length} 个`);
    }
    await saveIncremental(`已提取到第 ${pageNumber} 页`);
  }

  await fs.writeFile(OUTPUT, JSON.stringify({
    reportName: config.reportName,
    capturedAt: new Date().toISOString(),
    complete: true,
    cards: results
  }, null, 2) + "\n", "utf8");
  const hasContent = (entry) => entry.tables?.length || (entry.text || "").length > 20;
  const withTemplates = results.filter((entry) => entry.templates.some(hasContent)).length;
  console.log(`结果汇总：共提取 ${results.length} 个披露项，其中 ${withTemplates} 个带网站参考模板 → ${path.basename(OUTPUT)}`);
  process.exit(0);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`错误：${error.message}`);
    process.exit(1);
  });
}
