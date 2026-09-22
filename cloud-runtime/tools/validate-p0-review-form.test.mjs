import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  P0_REVIEW_HEADERS,
  validateP0ReviewPackage,
  writeP0ReviewValidation,
} from "./validate-p0-review-form.mjs";

const baseRow = {
  work_item_id: "P0-LICENSE-001",
  sequence: "2",
  priority: "P0",
  queue_id: "LICENSE-P0",
  review_role: "法务/业务权利负责人",
  record_id: "record-001",
  risk_id: "",
  report_key: "",
  filename: "standard.html",
  risk_code: "license_review",
  duplicate_group: "",
  current_status: "pending",
  current_fact: "已下载；review_status=pending",
  required_fields: "record_id;license_status;review_id;allow_retrieval",
  evidence_types: "官方许可条款;官方版本页面",
  conclusion: "已完成权利复核",
  conclusion_code: "approved",
  evidence_link_or_path: "https://example.test/license",
  evidence_page_or_locator: "第4页",
  reviewer: "张三",
  reviewed_at: "2026-08-31T10:00:00+08:00",
  completion_criteria: "许可状态和用途范围有依据",
  stop_conditions: "证据缺失则阻断",
};

function csvEscape(value) {
  const text = value ?? "";
  return /[",\r\n]/u.test(text) ? "\"" + text.replaceAll("\"", "\"\"") + "\"" : text;
}

function makeCsv(row, headers = P0_REVIEW_HEADERS) {
  return headers.join(",") + "\n" + headers.map(header => csvEscape(row[header])).join(",") + "\n";
}

function makeJson(row) {
  return JSON.stringify({
    schema_version: "training-data-p0-review-form-v1",
    cycle: "cycle-test",
    read_only: true,
    status: "pending_manual_input",
    unit_count: 1,
    items: [{ ...row, required_fields: ["record_id"], evidence_types: ["official license"], completion_criteria: ["evidence-backed"], stop_conditions: ["missing evidence blocks"] }],
  });
}

function makeMarkdown(row) {
  return [
    "# P0 人工复核填写表",
    "",
    "## 填写规则",
    "",
    "## 复核表",
    "",
    "| 工作项 | 角色 | 记录/风险定位 | 当前状态与事实 | 结论（人工填写） | 结论代码 | 证据链接/路径 | 证据页码/定位 | 复核人 | 复核时间 | 停止条件 |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    "| " + row.work_item_id + " | " + row.review_role + " | " + row.record_id + " | " + row.current_status + " | " + row.conclusion + " | " + row.conclusion_code + " | " + row.evidence_link_or_path + " | " + row.evidence_page_or_locator + " | " + row.reviewer + " | " + row.reviewed_at + " | " + row.stop_conditions + " |",
    "",
    "## 完成判定",
    "",
    "## 交付后动作",
    "",
  ].join("\n");
}

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-p0-review-validator-"));
try {
  const csvPath = path.join(tempRoot, "review.csv");
  const jsonPath = path.join(tempRoot, "review.json");
  const markdownPath = path.join(tempRoot, "review.md");
  await writeFile(csvPath, makeCsv(baseRow), "utf8");
  await writeFile(jsonPath, makeJson(baseRow), "utf8");
  await writeFile(markdownPath, makeMarkdown(baseRow), "utf8");

  const valid = await validateP0ReviewPackage({ csvPath, jsonPath, markdownPath }, { expectedUnitCount: 1 });
  assert.equal(valid.valid, true);
  assert.equal(valid.status, "ready_for_manual_import");
  assert.equal(valid.error_count, 0);

  const p1Row = { ...baseRow, work_item_id: "P1-METHODOLOGY-001", priority: "P1" };
  await writeFile(csvPath, makeCsv(p1Row), "utf8");
  await writeFile(jsonPath, makeJson(p1Row), "utf8");
  await writeFile(markdownPath, makeMarkdown(p1Row), "utf8");
  const p1Valid = await validateP0ReviewPackage({ csvPath, jsonPath, markdownPath }, { expectedUnitCount: 1 });
  assert.equal(p1Valid.valid, true);
  assert.equal(p1Valid.status, "ready_for_manual_import");
  assert.equal(p1Valid.error_count, 0);

  const emptyRow = { ...baseRow, conclusion: "", conclusion_code: "", evidence_link_or_path: "", evidence_page_or_locator: "", reviewer: "", reviewed_at: "" };
  await writeFile(csvPath, makeCsv(emptyRow), "utf8");
  await writeFile(jsonPath, makeJson(emptyRow), "utf8");
  await writeFile(markdownPath, makeMarkdown(emptyRow), "utf8");
  const empty = await validateP0ReviewPackage({ csvPath, jsonPath, markdownPath }, { expectedUnitCount: 1 });
  assert.equal(empty.valid, false);
  assert.ok(empty.errors.some(error => error.code === "conclusion_missing"));
  assert.ok(empty.errors.some(error => error.code === "evidence_link_missing"));
  assert.ok(empty.errors.some(error => error.code === "reviewer_missing"));

  const invalidFields = { ...baseRow, evidence_link_or_path: "not a link or path", evidence_page_or_locator: "第0页", reviewer: "TBD", reviewed_at: "tomorrow" };
  await writeFile(csvPath, makeCsv(invalidFields), "utf8");
  await writeFile(jsonPath, makeJson(invalidFields), "utf8");
  await writeFile(markdownPath, makeMarkdown(invalidFields), "utf8");
  const invalid = await validateP0ReviewPackage({ csvPath, jsonPath, markdownPath }, { expectedUnitCount: 1 });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some(error => error.code === "evidence_link_invalid"));
  assert.ok(invalid.errors.some(error => error.code === "evidence_locator_invalid"));
  assert.ok(invalid.errors.some(error => error.code === "reviewer_invalid"));
  assert.ok(invalid.errors.some(error => error.code === "reviewed_at_invalid"));

  const missingColumnCsv = makeCsv(baseRow, P0_REVIEW_HEADERS.filter(header => header !== "reviewer"));
  await writeFile(csvPath, missingColumnCsv, "utf8");
  const malformed = await validateP0ReviewPackage({ csvPath, jsonPath, markdownPath }, { expectedUnitCount: 1 });
  assert.equal(malformed.valid, false);
  assert.ok(malformed.errors.some(error => error.code === "csv_columns_mismatch"));

  await writeFile(csvPath, makeCsv(baseRow), "utf8");
  await writeFile(jsonPath, makeJson(baseRow), "utf8");
  await writeFile(markdownPath, makeMarkdown(baseRow), "utf8");
  const outputDir = path.join(tempRoot, "output");
  const written = await writeP0ReviewValidation({ csvPath, jsonPath, markdownPath }, outputDir, { expectedUnitCount: 1 });
  assert.equal(written.valid, true);
  assert.equal((await readFile(path.join(outputDir, "p0-review-validation.json"), "utf8")).includes("\"valid\": true"), true);
  assert.equal((await readFile(path.join(outputDir, "p0-review-validation.jsonl"), "utf8")).trim().split(/\r?\n/u).length, 1);
  assert.equal((await readFile(path.join(outputDir, "p0-review-validation.md"), "utf8")).includes("ready_for_manual_import"), true);

  console.log("[PASS] P0 复核表 CSV/JSON/Markdown 契约、空结论阻断和证据/页码/复核人/时间格式校验通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
