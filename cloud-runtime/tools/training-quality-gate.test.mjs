import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildTrainingQualityGate,
  writeTrainingQualityGate,
} from "./generate-training-quality-gate.mjs";

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-training-quality-gate-"));
try {
  const riskQueuePath = path.join(tempRoot, "risk-queue.json");
  const contractPath = path.join(tempRoot, "contract.json");
  const outputJson = path.join(tempRoot, "quality-gate.json");
  const outputJsonl = path.join(tempRoot, "quality-gate.jsonl");
  const riskQueue = {
    schema_version: "mineru-risk-queue-v1",
    read_only: true,
    report_count: 4,
    risk_count: 4,
    counts: {
      by_status: { blocked: 1, ocr: 2, review: 1 },
      by_code: {
        missing_page_number: 1,
        table_payload_missing: 1,
        page_without_text: 1,
        image_caption_missing: 1,
      },
    },
    items: [
      { risk_id: "r-1", status: "blocked", risk_code: "missing_page_number", report_key: "01/blocked", page_number: null, page_number_source: "missing", source_file: "01/blocked/list.json", locator: {}, details: {} },
      { risk_id: "r-2", status: "ocr", risk_code: "table_payload_missing", report_key: "02/ocr", page_number: 2, page_number_source: "page_idx", source_file: "02/ocr/list.json", locator: {}, details: {} },
      { risk_id: "r-3", status: "ocr", risk_code: "page_without_text", report_key: "02/ocr", page_number: 3, page_number_source: "v2_page_index", source_file: "02/ocr/list-v2.json", locator: {}, details: {} },
      { risk_id: "r-4", status: "review", risk_code: "image_caption_missing", report_key: "03/review", page_number: 1, page_number_source: "page_idx", source_file: "03/review/list.json", locator: {}, details: {} },
    ],
  };
  const contract = {
    root: "fixture",
    counters: {
      report_dirs: 4,
      pages_without_text: 1,
      table_payload_missing: 1,
      image_caption_empty: 1,
      summary_partial: 0,
      summary_failed: 0,
    },
    warnings: [],
    errors: [],
  };
  await writeFile(riskQueuePath, JSON.stringify(riskQueue), "utf8");
  await writeFile(contractPath, JSON.stringify(contract), "utf8");

  const gate = await buildTrainingQualityGate(riskQueuePath, contractPath, { generatedAt: "2026-08-30T00:00:00.000Z" });
  assert.equal(gate.schema_version, "training-quality-gate-v1");
  assert.equal(gate.read_only, true);
  assert.equal(gate.overall_decision, "hold");
  assert.deepEqual(gate.layers.risk_items, { blocked: 1, ocr_pending: 2, manual_review: 1 });
  assert.deepEqual(gate.layers.reports, { blocked: 1, ocr_pending: 1, manual_review: 1, clean_candidate: 0, unknown_unreviewed: 1 });
  assert.equal(gate.policy.unobserved_reports_are_not_trainable, true);
  assert.equal(gate.quality_checks.contract_consistent, true);
  assert.equal(gate.quality_checks.risk_queue_safe, true);

  const blocked = gate.reports.find(report => report.report_key === "01/blocked");
  assert.equal(blocked.layer, "blocked");
  assert.equal(blocked.trainable, false);
  const ocr = gate.reports.find(report => report.report_key === "02/ocr");
  assert.equal(ocr.layer, "ocr_pending");
  assert.equal(ocr.trainable, false);
  assert.equal(ocr.clean_span_candidate, true);
  const review = gate.reports.find(report => report.report_key === "03/review");
  assert.equal(review.layer, "manual_review");
  assert.equal(review.clean_span_candidate, true);
  const unknown = gate.reports.find(report => report.layer === "unknown_unreviewed");
  assert.equal(unknown.report_key, null);
  assert.equal(unknown.trainable, false);

  await writeTrainingQualityGate(riskQueuePath, contractPath, { jsonPath: outputJson, jsonlPath: outputJsonl, generatedAt: "2026-08-30T00:00:00.000Z" });
  const written = JSON.parse(await readFile(outputJson, "utf8"));
  assert.equal(written.reports.length, gate.reports.length);
  const lines = (await readFile(outputJsonl, "utf8")).trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, gate.reports.length);
  assert.ok(lines.every(line => JSON.parse(line).layer));

  const malformedPath = path.join(tempRoot, "unsafe-queue.json");
  await writeFile(malformedPath, JSON.stringify({ schema_version: "other", read_only: false, items: [] }), "utf8");
  await assert.rejects(() => buildTrainingQualityGate(malformedPath, contractPath), /risk queue must be read-only MinerU queue/);

  const mismatchContractPath = path.join(tempRoot, "mismatch-contract.json");
  await writeFile(mismatchContractPath, JSON.stringify({ ...contract, counters: { ...contract.counters, pages_without_text: 99 } }), "utf8");
  const mismatch = await buildTrainingQualityGate(riskQueuePath, mismatchContractPath);
  assert.equal(mismatch.overall_decision, "blocked");
  assert.equal(mismatch.quality_checks.contract_consistent, false);

  console.log("[PASS] 训练数据质量门禁分层、未观察报告不放行、契约一致性和 JSON/JSONL 输出通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
