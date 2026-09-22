import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readFixture = async relativePath => {
  const candidates = [
    path.join(root, "runtime-fixtures", "offline-checklist.md"),
    path.join(root, relativePath),
    path.resolve(root, "..", relativePath),
  ];
  let lastError;
  for (const candidate of candidates) {
    try { return await readFile(candidate, "utf8"); } catch (error) { lastError = error; }
  }
  throw lastError;
};

test("离线时预览与 Word 导出显示清晰服务不可用提示", async () => {
  const [app, filing, checklist] = await Promise.all([
    readFile(path.join(root, "outputs", "app.js"), "utf8"),
    readFile(path.join(root, "src", "routes", "filing.mjs"), "utf8"),
    readFixture(path.join("tasks", "mainline-20260831", "data", "离线运行时检查清单.md")),
  ]);
  assert.match(app, /报告服务暂不可用，请检查服务是否启动或网络连接/);
  assert.match(app, /服务返回无效数据/);
  assert.match(app, /预览生成失败：\$\{error\.message\}/);
  assert.match(app, /打印预览生成失败：\$\{error\.message\}/);
  assert.match(app, /Word 报告已下载/);
  assert.match(filing, /res\.status\(400\)\.json\(\{ ok: false, error: e\.message \}\)/);
  assert.match(checklist, /offline-generation-harness\.test\.mjs/);
  assert.match(checklist, /报告服务暂不可用，请检查服务是否启动或网络连接/);
});
