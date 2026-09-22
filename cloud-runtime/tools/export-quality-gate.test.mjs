import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("正式披露导出质量闸门与缺口清单入口存在", async () => {
  const app = await fs.readFile(path.join(root, "outputs", "app.js"), "utf8");
  const filing = await fs.readFile(path.join(root, "src", "routes", "filing.mjs"), "utf8");
  assert.match(app, /function auditReportPayload\(payload = \{\}\)/);
  assert.match(app, /data-download-gaps/);
  assert.match(app, /requireFormalExportApproval/);
  assert.match(app, /正式披露版存在以下发布阻断项/);
  assert.match(app, /已下载导出缺口清单/);
  assert.match(app, /报告模式切换失败/);
  assert.match(app, /Word 导出同样受正式披露质量闸门保护/);
  assert.match(filing, /buildExportQualityGate/);
  assert.match(filing, /EXPORT_QUALITY_GATE_BLOCKED/);
  assert.match(filing, /override_reason/);
});
