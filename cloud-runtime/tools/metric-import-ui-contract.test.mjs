import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("filing page exposes the governed CSV metric import flow", async () => {
  const [app, css, server] = await Promise.all([read("outputs/app.js"), read("outputs/draft-overrides.css"), read("src/server/server.mjs")]);
  for (const token of ["metricImportTemplate", "metricImportTrigger", "metricImportFile", "previewMetricImportFile", "dryRun: true", "commit: true", "metric-import-dialog"]) {
    assert.match(`${app}\n${css}`, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `missing metric import UI contract: ${token}`);
  }
  assert.match(app, /facts\/import/);
  assert.match(app, /已写入 \$\{imported\} 条企业事实/);
  assert.doesNotMatch(app, /均保持待审核状态/);
  assert.match(server, /app\.js\?v=20261022-01/);
});
