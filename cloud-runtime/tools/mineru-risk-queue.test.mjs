import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildMineruRiskQueue,
  writeMineruRiskQueue,
} from "./generate-mineru-risk-queue.mjs";

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-mineru-risk-queue-"));
try {
  const corpusRoot = path.join(tempRoot, "corpus");
  const reportDir = path.join(corpusRoot, "01_制造业", "甲公司_2025_hash");
  const failedDir = path.join(corpusRoot, "02_金融", "乙公司_2025_hash");
  await mkdir(reportDir, { recursive: true });
  await mkdir(failedDir, { recursive: true });
  await writeFile(path.join(reportDir, "full.md"), "# 报告正文\n\n这段文字不构成企业归属。\n", "utf8");
  await writeFile(path.join(reportDir, "report_content_list.json"), JSON.stringify([
    { type: "image", img_path: "images/page-1.png", image_caption: [], bbox: [1, 2, 30, 40], page_idx: 0 },
    { type: "table", table_id: "tbl-001", content: "", img_path: "images/table-2.png", bbox: [1, 50, 30, 90], page_idx: 1 },
    { type: "text", text: "缺少可靠页码的块", bbox: [1, 100, 30, 120] },
  ], null, 2), "utf8");
  await writeFile(path.join(reportDir, "report_content_list_v2.json"), JSON.stringify([
    [{ type: "image", img_path: "images/page-1.png", image_caption: [], bbox: [1, 2, 30, 40] }],
    [{ type: "table", table_id: "tbl-001", content: "", img_path: "images/table-2.png", bbox: [1, 50, 30, 90] }],
    [],
  ], null, 2), "utf8");
  await writeFile(path.join(corpusRoot, "01_制造业", "summary.json"), JSON.stringify({
    results: [{
      file: "甲公司_2025_hash.pdf",
      state: "partial",
      output_dir: reportDir,
      missing_parts: [{ page_start: 8, page_end: 9, err_msg: "fixture failure" }],
    }],
  }, null, 2), "utf8");
  await writeFile(path.join(corpusRoot, "02_金融", "summary.json"), JSON.stringify({
    results: [{ file: "乙公司_2025_hash.pdf", state: "failed", output_dir: failedDir, err_msg: "fixture failure" }],
  }, null, 2), "utf8");

  const queue = await buildMineruRiskQueue(corpusRoot, { generatedAt: "2026-08-30T00:00:00.000Z" });
  assert.equal(queue.schema_version, "mineru-risk-queue-v1");
  assert.equal(queue.read_only, true);
  assert.ok(queue.items.length >= 6);
  assert.equal(queue.counts.by_status.blocked >= 3, true);
  assert.equal(queue.counts.by_status.ocr >= 2, true);
  assert.equal(queue.counts.by_status.review >= 1, true);

  const partial = queue.items.find(item => item.risk_code === "summary_partial");
  assert.ok(partial);
  assert.equal(partial.status, "blocked");
  assert.deepEqual(partial.details.missing_parts, [{ page_start: 8, page_end: 9, err_msg: "fixture failure" }]);

  const missingPage = queue.items.find(item => item.risk_code === "missing_page_number");
  assert.ok(missingPage);
  assert.equal(missingPage.status, "blocked");
  assert.equal(missingPage.page_number, null);
  assert.equal(missingPage.page_number_source, "missing");
  assert.equal("company_id" in missingPage, false);
  assert.equal("report_id" in missingPage, false);

  const noTextPage = queue.items.find(item => item.risk_code === "page_without_text" && item.page_number === 3);
  assert.ok(noTextPage);
  assert.equal(noTextPage.status, "ocr");
  assert.equal(noTextPage.page_number, 3);
  assert.equal(noTextPage.page_number_source, "v2_page_index");

  const emptyTable = queue.items.find(item => item.risk_code === "table_payload_missing");
  assert.ok(emptyTable);
  assert.equal(emptyTable.status, "ocr");
  assert.equal(emptyTable.page_number, 2);
  assert.equal(emptyTable.locator.table_id, "tbl-001");

  const caption = queue.items.find(item => item.risk_code === "image_caption_missing");
  assert.ok(caption);
  assert.equal(caption.status, "review");
  assert.equal(caption.page_number, 1);

  const failed = queue.items.find(item => item.risk_code === "summary_failed");
  assert.ok(failed);
  assert.equal(failed.status, "blocked");

  const jsonPath = path.join(tempRoot, "risk-queue.json");
  const jsonlPath = path.join(tempRoot, "risk-queue.jsonl");
  await writeMineruRiskQueue(corpusRoot, { jsonPath, jsonlPath, generatedAt: "2026-08-30T00:00:00.000Z" });
  const writtenJson = JSON.parse(await readFile(jsonPath, "utf8"));
  assert.equal(writtenJson.items.length, queue.items.length);
  const jsonlLines = (await readFile(jsonlPath, "utf8")).trim().split(/\r?\n/).filter(Boolean);
  assert.equal(jsonlLines.length, queue.items.length);
  assert.ok(jsonlLines.every(line => JSON.parse(line).risk_code));

  console.log(`[PASS] MinerU 风险队列状态映射、只读输出和页码/归属安全约束通过（${queue.items.length} items）`);
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
