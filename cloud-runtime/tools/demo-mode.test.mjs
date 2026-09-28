import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appUrl = new URL("../outputs/app.js", import.meta.url);
const quickUrl = new URL("../outputs/ux-v5.js", import.meta.url);
const aiModesUrl = new URL("../outputs/ai-modes.js", import.meta.url);
const cssUrl = new URL("../outputs/formal-filing-ui.css", import.meta.url);
const serverUrl = new URL("../src/server/server.mjs", import.meta.url);

test("正式填报登录后直接进入工作台", async () => {
  const source = await readFile(appUrl, "utf8");
  assert.doesNotMatch(source, /showModeGateway|workspaceModeSwitch|DEMO_REPORT_NAME|DEMO_ITEM_IDS/);
  assert.match(source, /state\.token \? hydrate\(\)/);
  assert.match(source, /进入正式填报/);
  assert.match(source, /chengjianGetActiveItems/);
});

test("AI 助手只保留快速填报且默认覆盖整份报告", async () => {
  const quickSource = await readFile(quickUrl, "utf8");
  const aiSource = await readFile(aiModesUrl, "utf8");
  assert.match(quickSource, /window\.chengjianGetActiveItems/);
  assert.match(quickSource, /return allItems\(\)/);
  assert.match(quickSource, /value="overwrite" checked/);
  assert.match(quickSource, /openQuickFillDialog\(\);/);
  assert.doesNotMatch(quickSource, /快速填报整份报告/);
  assert.match(quickSource, /tree\.open = false/);
  assert.doesNotMatch(aiSource, /data-text-mode="deep"/);
});

test("正式填报加载企业化 UI 覆盖样式", async () => {
  const css = await readFile(cssUrl, "utf8");
  const server = await readFile(serverUrl, "utf8");
  assert.match(css, /border-radius: 4px/);
  assert.match(css, /assistant-quick-panel/);
  assert.match(server, /formal-filing-ui\.css/);
  assert.match(server, /rel="icon" type="image\/png" href="\/brand-logo\.png"/);
});
