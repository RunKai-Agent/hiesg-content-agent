import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const PROFILE_DIR = path.join(ROOT, "hiesg-browsers");

const config = {
  navigationDelayMs: 450,
  actionTimeoutMs: 12000,
  typeSpeedMs: 0,
  maxPages: 240,
  reportUrl: process.env.HIESG_REPORT_URL || "https://www.hiesg.com/#/reportApp/esgReport/landingPage",
  reportName: process.env.HIESG_REPORT_NAME || "",
};

let chromiumInstance = null;

async function ensureChromium() {
  if (chromiumInstance) return chromiumInstance;
  try {
    chromiumInstance = chromium;
  } catch {
    const playwright = await import("playwright");
    chromiumInstance = playwright.chromium;
  }
  return chromiumInstance;
}

async function launchBrowser(profileId) {
  const profileDir = path.join(PROFILE_DIR, profileId);

  const chromiumInstance = await ensureChromium();
  const context = await chromiumInstance.launchPersistentContext(profileDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--hide-crash-restore-bubble",
      "--disable-session-crashed-bubble",
    ],
    deviceScaleFactor: 1,
  });

  context.setDefaultTimeout(config.actionTimeoutMs);
  const page = context.pages()[0] || await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });

  return { context, page };
}

async function gotoReport(browser, userId, options = {}) {
  const { page, context } = browser;
  const reportUrl = options.reportUrl || config.reportUrl;

  await page.goto(reportUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(2000);

  let attempts = 0;
  const maxAttempts = 25;
  let reportOpened = false;

  while (attempts < maxAttempts) {
    const inReport = page.url().includes("hiesg.com/#/reportApp/esgReport/appPage");
    if (inReport) {
      reportOpened = true;
      break;
    }

    if (config.reportName) {
      const titleEl = page.getByText(config.reportName, { exact: true }).first();
      if (await titleEl.count() > 0) {
        await titleEl.scrollIntoViewIfNeeded().catch(() => {});
        try {
          await titleEl.click({ timeout: 5000 });
          attempts++;
          await page.waitForTimeout(1000);
          continue;
        } catch {
          const clicked = await page.evaluate((name) => {
            const normalize = (v) => String(v || "").replace(/\s+/g, " ").trim();
            const node = [...document.querySelectorAll("span,div,a")]
              .find(el => normalize(el.textContent) === name
                && (el.getAttribute("yy:cursor") === "pointer" || el.tagName === "A"));
            if (!node) return false;
            node.click();
            return true;
          }, config.reportName);
          if (clicked) {
            attempts++;
            await page.waitForTimeout(1000);
            continue;
          }
        }
      }

      const rows = page.locator(".el-table__row, tr").filter({ hasText: config.reportName }).first();
      if (await rows.count() > 0) {
        try {
          await rows.click({ timeout: 5000 });
          attempts++;
          await page.waitForTimeout(1000);
          continue;
        } catch { /* continue trying */ }
      }
    }

    attempts++;
    await page.waitForTimeout(200);
  }

  if (!reportOpened) {
    const editorPage = context.pages().find(p =>
      p.url().includes("hiesg.com/#/reportApp/esgReport/appPage")
    );
    if (editorPage) return editorPage;

    throw new Error(`未能进入目标报告页面，已尝试 ${maxAttempts} 次`);
  }

  return page;
}

async function isOnEditorPage(page) {
  try {
    if (!page.url().includes("hiesg.com/#/reportApp/esgReport/appPage")) return false;
    const hasTree = await page.locator(".el-tree").count();
    const hasNextBtn = await page.getByRole("button", { name: "下一个", exact: true }).count();
    return (hasTree > 0 || hasNextBtn > 0);
  } catch {
    return false;
  }
}

async function waitForEditorControls(page, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await isOnEditorPage(page)) return true;
    } catch { /* continue */ }
    if (page.isClosed()) return false;
    await page.waitForTimeout(200);
  }
  return false;
}

async function waitForPageChange(page, timeoutMs = 3000) {
  const before = await page.evaluate(() => {
    const cards = document.querySelectorAll(".el-card.yy-card");
    return cards.length + "|" + (cards[0]?.innerText?.slice(0, 100) || "");
  }).catch(() => "unknown");

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = await page.evaluate(() => {
      const cards = document.querySelectorAll(".el-card.yy-card");
      return cards.length + "|" + (cards[0]?.innerText?.slice(0, 100) || "");
    }).catch(() => "unknown");
    if (current !== before) return true;
    if (page.isClosed()) return false;
    await page.waitForTimeout(100);
  }
  return false;
}

async function clickAction(page, name, timeoutMs = 5000) {
  let control = page.getByRole("button", { name, exact: true }).first();
  for (let attempt = 0; !await control.isVisible().catch(() => false) && attempt < 12; attempt++) {
    await page.waitForTimeout(250);
  }
  if (await control.isVisible().catch(() => false)) {
    await control.scrollIntoViewIfNeeded().catch(() => {});
    await control.click({ timeout: timeoutMs });
    return;
  }

  const clicked = await page.evaluate((name) => {
    const normalize = (v) => String(v || "").replace(/\s+/g, " ").trim();
    const nodes = [...document.querySelectorAll("button,[role='button'],a,.el-button")];
    for (const node of nodes) {
      if (normalize(node.innerText || node.textContent) === name) {
        if (node.disabled || node.getAttribute("aria-disabled") === "true") continue;
        node.click();
        return true;
      }
    }
    return false;
  }, name);

  if (!clicked) throw new Error(`找不到按钮：${name}`);
}

async function clickPageNext(page) {
  await clickAction(page, "下一个");
  await waitForPageChange(page, 3000);
  await page.waitForTimeout(200);
}

async function clickPagePrev(page) {
  await clickAction(page, "上一个");
  await waitForPageChange(page, 3000);
  await page.waitForTimeout(200);
}

async function isDisabled(page, name) {
  const el = page.getByRole("button", { name, exact: true }).first();
  if (!(await el.count())) return null;
  return await el.evaluate(node => {
    return !!(node.disabled || node.getAttribute("aria-disabled") === "true" || node.classList.contains("is-disabled"));
  }).catch(() => true);
}

async function currentSection(page) {
  return await page.evaluate(() => {
    const selected = document.querySelector(".el-tree-node.is-current > .el-tree-node__content");
    if (selected) return (selected.innerText || selected.textContent || "").trim();
    return "";
  });
}

async function navigateToPage(page, targetPage) {
  const currentSectionName = await currentSection(page);

  const treeClicks = 8;
  for (let attempt = 0; attempt < treeClicks; attempt++) {
    await page.evaluate(() => {
      [...document.querySelectorAll(".el-tree-node__expand-icon")]
        .filter(icon => !icon.classList.contains("is-leaf"))
        .forEach(icon => icon.click());
    });
    await page.waitForTimeout(300);
  }

  for (let step = 0; step < config.maxPages; step++) {
    if (step > 0 && step < targetPage) {
      if (await isDisabled(page, "下一个")) break;
      await clickPageNext(page);
    }

    const currentText = await page.evaluate(() => {
      const idx = document.querySelector(".yy-page-header, .yy-page-title");
      return idx ? idx.innerText || "" : "";
    });

    if (String(targetPage).includes(currentText) || step + 1 === targetPage) break;
  }
}

async function extractCards(page) {
  return await page.evaluate(() => {
    const normalize = (v) => String(v || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const stripOrphan = (v) => {
      const lines = String(v || "").split("\n").map(l => l.trim()).filter(Boolean);
      while (lines.length > 1 && lines[lines.length - 1].length <= 2) lines.pop();
      return lines.join(" ");
    };

    const cards = [...document.querySelectorAll(".el-card.yy-card")]
      .filter(card => /披露项[：:]/.test(card.innerText || ""))
      .map((card, idx) => {
        const text = (card.innerText || "").replace(/\r/g, "");
        const item = stripOrphan(text.match(/披露项[：:]\s*([\s\S]*?)(?=\n填报指引[：:]|\n新建文本|$)/)?.[1] || "");
        const textBlocks = [...card.querySelectorAll("textarea")]
          .filter(input => !input.closest("table") && input.offsetParent !== null)
          .map(input => input.value || "")
          .filter(normalize);
        return { index: idx, item, textBlocks };
      })
      .filter(card => card.item);

    return cards;
  });
}

async function findCard(page, itemTitle) {
  const cards = await extractCards(page);
  const clean = (v) => String(v || "").replace(/\s+/g, " ").trim();
  const target = clean(itemTitle);

  for (const card of cards) {
    if (clean(card.item) === target || clean(card.item).includes(target.slice(0, 8))) {
      return card;
    }
  }
  return null;
}

async function fillCardText(page, card, content) {
  const cardEl = page.locator(".el-card.yy-card").nth(card.index);

  const textareas = cardEl.locator('textarea[placeholder*="导出后段落自动首行缩进"]');
  const values = await textareas.evaluateAll(els => els.map(e => e.value || ""));

  let target;
  const emptyIdx = values.findIndex(v => !v.trim());
  if (emptyIdx >= 0) {
    target = textareas.nth(emptyIdx);
  } else {
    await cardEl.getByRole("button", { name: "新建文本", exact: true }).click().catch(async () => {
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll("button")]
          .find(b => (b.innerText || "").includes("新建文本"));
        if (btn) btn.click();
      });
    });
    target = textareas.nth(values.length);
    await target.waitFor({ state: "attached", timeout: config.actionTimeoutMs });
  }

  await target.fill(content, { timeout: config.actionTimeoutMs });
  const actual = await target.evaluate(el => el.value || "");
  if (actual !== content) throw new Error(`写入回读不一致：预期 ${content.length} 字，实际 ${actual.length} 字。`);
}

async function savePage(page) {
  const saveBtn = page.getByRole("button", { name: "保存", exact: true }).first();
  if (!(await saveBtn.count())) {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("button")]
        .find(b => (b.innerText || b.textContent || "").includes("保存"));
      if (btn) btn.click();
    });
    return;
  }
  await saveBtn.click();

  const toasted = await page.locator(".el-message").first().waitFor({
    state: "visible", timeout: 3000
  }).then(() => true).catch(() => false);
  if (!toasted) await page.waitForTimeout(800);
}

async function verifyCard(page, card, content) {
  const cardEl = page.locator(".el-card.yy-card").nth(card.index);
  const values = await cardEl.locator('textarea[placeholder*="导出后段落自动首行缩进"]').evaluateAll(els => els.map(e => e.value || ""));
  return values.includes(content);
}

async function closeBrowser(browser) {
  try { await browser.context.close(); } catch { /* already closed */ }
}

export {
  config,
  launchBrowser,
  gotoReport,
  isOnEditorPage,
  waitForEditorControls,
  clickAction,
  clickPageNext,
  clickPagePrev,
  isDisabled,
  currentSection,
  navigateToPage,
  extractCards,
  findCard,
  fillCardText,
  savePage,
  verifyCard,
  closeBrowser,
};
