import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("成稿预览与导出不再要求审批或展示缺口清单", async () => {
  const app = await fs.readFile(path.join(root, "outputs", "app.js"), "utf8");
  const filing = await fs.readFile(path.join(root, "src", "routes", "filing.mjs"), "utf8");
  assert.match(app, /showReportPreview\(await reportHtml\(\)\)/);
  assert.match(app, /if \(!\(await ensureSaved\(\)\)\) return/);
  assert.doesNotMatch(app, /data-download-gaps|requireFormalExportApproval|正式披露版存在以下发布阻断项/);
  assert.match(filing, /completeReportItems/);
  assert.match(filing, /finalizeReportRow/);
});
