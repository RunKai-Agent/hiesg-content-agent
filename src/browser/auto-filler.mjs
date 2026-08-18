import POOL from "../db/pool.mjs";
import { emit as wsEmit, hasClient } from "../ws/progress-ws.mjs";
import {
  launchBrowser, closeBrowser, gotoReport,
  isOnEditorPage, waitForEditorControls,
  clickPageNext, isDisabled, currentSection,
  extractCards, findCard, fillCardText,
  savePage, verifyCard,
} from "../browser/hiesg-browser.mjs";

const FILING_TABLE = "filing_data";

const activeTasks = new Map();
let taskCounter = 0;

async function getFilingData(userId) {
  const result = await POOL.query(
    `SELECT * FROM ${FILING_TABLE} WHERE user_id = $1 ORDER BY page_index, id`,
    [userId]
  );
  return result.rows;
}

async function getPageMapping() {
  const scanFile = process.env.HIESG_PAGES_FILE || "";
  if (!scanFile) {
    try {
      const fs = await import("node:fs/promises");
      const raw = await fs.readFile(scanFile, "utf8");
      return JSON.parse(raw);
    } catch { return { pages: [] }; }
  }
  return { pages: [] };
}

async function runAutoFill(userId, options = {}) {
  const taskId = ++taskCounter;
  const fromPage = Number(options.fromPage || 1);
  const toPage = Number(options.toPage || 999);

  const wsConnected = hasClient(userId);
  const emit = (event, data) => {
    if (wsConnected) wsEmit(userId, event, data);
    console.log(`[autofill ${taskId}] ${event}:`, JSON.stringify(data).slice(0, 200));
  };

  emit("started", { taskId, userId, fromPage, toPage });

  let browser = null;
  let page;
  let savedCount = 0;
  let errorCount = 0;
  let totalPages = 0;
  let startTime = Date.now();

  try {
    emit("progress", { phase: "launching", message: "正在启动浏览器..." });
    browser = await launchBrowser(`task-${taskId}`);
    page = browser.page;

    emit("progress", { phase: "navigating", message: "正在进入 HiESG 报告..." });
    await gotoReport(browser);
    await page.waitForTimeout(1000);

    if (!(await isOnEditorPage(page))) {
      throw new Error("无法进入报告编辑页面，请确认已登录 HiESG");
    }

    if (!(await waitForEditorControls(page, 8000))) {
      throw new Error("报告编辑控件未就绪");
    }

    const section = await currentSection(page);
    emit("progress", { phase: "editor_ready", message: `已进入报告：${section}` });

    const allData = await getFilingData(userId);
    const targetPages = [...new Set(allData.map(d => d.page_index).filter(p => p >= fromPage && p <= toPage))].sort((a, b) => a - b);

    if (targetPages.length === 0) {
      emit("done", { taskId, saved: 0, errors: 0, message: "指定页码范围内无填报数据" });
      return { taskId, saved: 0, errors: 0 };
    }

    totalPages = targetPages.length;
    emit("progress", { phase: "filling", total_pages: totalPages, message: `共 ${totalPages} 页需要填报` });

    for (const targetPage of targetPages) {
      const pageData = allData.filter(d => d.page_index === targetPage && d.content && d.content.trim());

      if (pageData.length === 0) continue;

      const prevSection = await currentSection(page);
      emit("page_start", { page: targetPage, items: pageData.length, section: prevSection });

      for (const item of pageData) {
        const card = await findCard(page, item.item_title);
        if (!card) {
          emit("item_error", { page: targetPage, item: item.item_title, error: "未找到匹配披露项" });
          errorCount++;
          continue;
        }

        emit("item_start", { page: targetPage, item: item.item_title });

        try {
          await fillCardText(page, card, item.content);
          emit("item_filled", { page: targetPage, item: item.item_title, contentLength: item.content.length });
        } catch (err) {
          emit("item_error", { page: targetPage, item: item.item_title, error: err.message });
          errorCount++;
          continue;
        }
      }

      if (pageData.length > 0) {
        try {
          await savePage(page);
          emit("page_saved", { page: targetPage });

          for (const item of pageData) {
            const card = await findCard(page, item.item_title);
            if (card) {
              const ok = await verifyCard(page, card, item.content);
              if (!ok) {
                emit("verify_failed", { page: targetPage, item: item.item_title });
                errorCount++;
              }
            }
          }
          savedCount += pageData.length;
        } catch (err) {
          emit("save_error", { page: targetPage, error: err.message });
          errorCount += pageData.length;
        }
      }

      if (targetPages[targetPages.indexOf(targetPage) + 1]) {
        if (!(await isDisabled(page, "下一个"))) {
          await clickPageNext(page);
        }
      }
    }

    const duration = Date.now() - startTime;
    emit("done", {
      taskId,
      saved: savedCount,
      errors: errorCount,
      totalPages,
      duration,
      message: `完成：${savedCount} 项写入成功，${errorCount} 项失败，耗时 ${duration}ms`,
    });

    return { taskId, saved: savedCount, errors: errorCount, totalPages, duration };

  } catch (err) {
    errorCount++;
    emit("error", { taskId, error: err.message });
    emit("done", { taskId, saved: savedCount, errors: errorCount, error: err.message });
    return { taskId, saved: savedCount, errors: errorCount + 1, error: err.message };
  } finally {
    if (browser) await closeBrowser(browser);
    activeTasks.delete(taskId);
  }
}

async function getStatus(taskId) {
  return activeTasks.get(taskId) || null;
}

async function cancelTask(taskId) {
  if (activeTasks.has(taskId)) {
    activeTasks.delete(taskId);
    return true;
  }
  return false;
}

export { runAutoFill, getStatus, cancelTask, activeTasks };
