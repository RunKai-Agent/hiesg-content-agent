import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildDuplicateHashSummary,
  buildLicenseReviewQueue,
  writeSourceReviewArtifacts,
} from "./generate-source-review-queue.mjs";

const registry = [
  {
    record_id: "std_license", source_category: "01_全球披露基线", filename: "Standard.pdf",
    relative_path: "01_全球披露基线/Standard.pdf", source_url: "https://example.test/std",
    file_kind: "pdf", source_scope: "标准正文", source_status: "downloaded", asset_role: "global_disclosure_standard",
    evidence_tier: "P0", recommended_use: "rag_authoritative", legal_force: "standard_or_framework", priority: "P0",
    risk_flags: "license_review", exists_on_disk: "yes", actual_bytes: "100", sha256: "a".repeat(64), duplicate_group: "",
  },
  {
    record_id: "manual_only", source_category: "02_中国法规与交易所", filename: "Missing.pdf",
    relative_path: "02_中国法规与交易所/Missing.pdf", source_url: "https://example.test/missing",
    file_kind: "pdf", source_scope: "入口页", source_status: "metadata_only", asset_role: "standard_metadata",
    evidence_tier: "P3", recommended_use: "reference_only", legal_force: "metadata_only", priority: "P3",
    risk_flags: "metadata_only|needs_manual_follow_up", exists_on_disk: "no", actual_bytes: "0", sha256: "", duplicate_group: "",
  },
  {
    record_id: "dup_a", source_category: "10_企业报告样本", filename: "A.pdf",
    relative_path: "10_企业报告样本/A.pdf", source_url: "https://example.test/a",
    file_kind: "pdf", source_scope: "样本", source_status: "downloaded", asset_role: "corporate_report",
    evidence_tier: "P2", recommended_use: "sft_style_candidate", legal_force: "corporate_evidence", priority: "P2",
    risk_flags: "duplicate_candidate", exists_on_disk: "yes", actual_bytes: "200", sha256: "b".repeat(64), duplicate_group: "dup-1",
  },
  {
    record_id: "dup_b", source_category: "10_企业报告样本", filename: "B.pdf",
    relative_path: "10_企业报告样本/B.pdf", source_url: "https://example.test/b",
    file_kind: "pdf", source_scope: "样本", source_status: "downloaded", asset_role: "corporate_report",
    evidence_tier: "P2", recommended_use: "sft_style_candidate", legal_force: "corporate_evidence", priority: "P2",
    risk_flags: "duplicate_candidate", exists_on_disk: "yes", actual_bytes: "200", sha256: "b".repeat(64), duplicate_group: "dup-1",
  },
];

const followUp = [
  { record_id: "std_license", priority: "P0", risk_flags: "license_review", screening_reason: "许可边界待核验", follow_up: "确认商业使用" },
  { record_id: "manual_only", priority: "P3", risk_flags: "metadata_only|needs_manual_follow_up", screening_reason: "正文缺失", follow_up: "人工获取正文" },
];

const duplicateCandidates = [
  { record_id: "dup_a", sha256: "b".repeat(64), duplicate_group: "dup-1", actual_bytes: "200" },
  { record_id: "dup_b", sha256: "b".repeat(64), duplicate_group: "dup-1", actual_bytes: "200" },
];

const licenseQueue = buildLicenseReviewQueue(registry, followUp);
assert.equal(licenseQueue.schema_version, "license-review-queue-v1");
assert.equal(licenseQueue.read_only, true);
assert.equal(licenseQueue.item_count, 1);
assert.equal(licenseQueue.items[0].record_id, "std_license");
assert.equal(licenseQueue.items[0].blocking_effect, "hold_until_rights_review");
assert.equal(licenseQueue.items[0].review_status, "pending");
assert.equal(licenseQueue.items[0].license_questions.length >= 4, true);
assert.equal("company_id" in licenseQueue.items[0], false);
assert.equal("report_id" in licenseQueue.items[0], false);
assert.equal(licenseQueue.non_license_follow_up.length, 1);

const duplicateSummary = buildDuplicateHashSummary(registry, duplicateCandidates);
assert.equal(duplicateSummary.schema_version, "duplicate-hash-confirmation-v1");
assert.equal(duplicateSummary.group_count, 1);
assert.equal(duplicateSummary.confirmed_hash_groups, 1);
assert.equal(duplicateSummary.groups[0].sha256_consistent, true);
assert.equal(duplicateSummary.groups[0].canonical_record_id, null);
assert.equal(duplicateSummary.groups[0].decision, "hold_for_manual_canonical_selection");
assert.deepEqual(duplicateSummary.groups[0].record_ids, ["dup_a", "dup_b"]);

const mismatch = buildDuplicateHashSummary(registry, [
  ...duplicateCandidates.slice(0, 1),
  { ...duplicateCandidates[1], sha256: "c".repeat(64) },
]);
assert.equal(mismatch.groups[0].sha256_consistent, false);
assert.equal(mismatch.groups[0].decision, "blocked_hash_conflict");

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-source-review-queue-"));
try {
  const inputDir = path.join(tempRoot, "input");
  const outputDir = path.join(tempRoot, "output");
  const jsonl = registry.map(row => JSON.stringify(row)).join("\n") + "\n";
  const csvHeader = "record_id,priority,risk_flags,screening_reason,follow_up\n";
  const csvBody = followUp.map(row => [row.record_id, row.priority, row.risk_flags, row.screening_reason, row.follow_up].map(value => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n") + "\n";
  const duplicateHeader = "record_id,sha256,duplicate_group,actual_bytes\n";
  const duplicateBody = duplicateCandidates.map(row => `${row.record_id},${row.sha256},${row.duplicate_group},${row.actual_bytes}`).join("\n") + "\n";
  await (await import("node:fs/promises")).mkdir(inputDir, { recursive: true });
  await writeFile(path.join(inputDir, "document_registry_screened.jsonl"), jsonl, "utf8");
  await writeFile(path.join(inputDir, "follow_up_queue.csv"), csvHeader + csvBody, "utf8");
  await writeFile(path.join(inputDir, "duplicate_candidates.csv"), duplicateHeader + duplicateBody, "utf8");
  const written = await writeSourceReviewArtifacts(inputDir, outputDir);
  assert.equal(written.license_review.item_count, 1);
  assert.equal(written.duplicate_hash.group_count, 1);
  assert.equal((await readFile(path.join(outputDir, "license-review-queue.csv"), "utf8")).includes("std_license"), true);
  assert.equal((await readFile(path.join(outputDir, "duplicate-hash-confirmation.csv"), "utf8")).includes("hold_for_manual_canonical_selection"), true);
  assert.equal((await readFile(path.join(outputDir, "source-review-summary.md"), "utf8")).includes("不得自动指定 canonical"), true);
  console.log("[PASS] 许可证复核队列、重复哈希确认、非许可证待办隔离与只读 JSON/CSV/MD 输出通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
