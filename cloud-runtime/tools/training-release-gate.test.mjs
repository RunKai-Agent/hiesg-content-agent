import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  evaluateTrainingReleaseCandidates,
  writeTrainingReleaseGate,
} from "./validate-training-release-gate.mjs";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const cleanReport = {
  report_key: "clean/report",
  layer: "clean_candidate",
  mineru_gate: "pass",
  trainable: true,
};

const baseCandidate = {
  candidate_id: "candidate-clean",
  record_id: "clean-record",
  release_type: "rag",
  report_key: "clean/report",
  source_status: "downloaded",
  exists_on_disk: "yes",
  source_hash: HASH_A,
  registry_sha256: HASH_A,
  rights: {
    license_status: "approved",
    review_id: "rights-review-001",
    allow_full_text: true,
    allow_retrieval: true,
    allow_embedding: true,
    allow_training: false,
    allow_derivative: false,
  },
  evidence: [{ evidence_id: "ev-001", source_hash: HASH_A, page_number: 4, text: "可追溯的证据片段" }],
};

const baseInputs = {
  licenseQueue: {
    schema_version: "license-review-queue-v1",
    read_only: true,
    items: [],
    non_license_follow_up: [],
  },
  duplicateHash: {
    schema_version: "duplicate-hash-confirmation-v1",
    read_only: true,
    groups: [],
  },
  qualityGate: {
    schema_version: "training-quality-gate-v1",
    read_only: true,
    reports: [cleanReport],
  },
};

const clean = evaluateTrainingReleaseCandidates(baseInputs, [baseCandidate]);
assert.equal(clean.overall_decision, "release");
assert.equal(clean.layers.candidates.release, 1);
assert.equal(clean.results[0].release_decision, "release");
assert.equal(clean.results[0].trainable, true);

const pendingLicense = evaluateTrainingReleaseCandidates({
  ...baseInputs,
  licenseQueue: {
    ...baseInputs.licenseQueue,
    items: [{ record_id: baseCandidate.record_id, review_status: "pending", sha256: HASH_A }],
  },
}, [baseCandidate]);
assert.equal(pendingLicense.results[0].release_decision, "blocked");
assert.ok(pendingLicense.results[0].reasons.some(reason => reason.code === "license_not_approved"));

const duplicatePending = evaluateTrainingReleaseCandidates({
  ...baseInputs,
  duplicateHash: {
    ...baseInputs.duplicateHash,
    groups: [{ duplicate_group: "dup-1", record_ids: [baseCandidate.record_id, "other"], canonical_record_id: null, sha256_consistent: true, registry_complete: true }],
  },
}, [baseCandidate]);
assert.ok(duplicatePending.results[0].reasons.some(reason => reason.code === "duplicate_canonical_unconfirmed"));

const qualityBlocked = evaluateTrainingReleaseCandidates({
  ...baseInputs,
  qualityGate: { ...baseInputs.qualityGate, reports: [{ ...cleanReport, layer: "ocr_pending", mineru_gate: "hold", trainable: false }] },
}, [baseCandidate]);
assert.ok(qualityBlocked.results[0].reasons.some(reason => reason.code === "quality_layer_blocked"));

const evidenceMissing = evaluateTrainingReleaseCandidates(baseInputs, [{ ...baseCandidate, evidence: [] }]);
assert.ok(evidenceMissing.results[0].reasons.some(reason => reason.code === "evidence_missing"));

const hashMissing = evaluateTrainingReleaseCandidates(baseInputs, [{ ...baseCandidate, source_hash: "", registry_sha256: HASH_A }]);
assert.ok(hashMissing.results[0].reasons.some(reason => reason.code === "source_hash_missing"));

const hashMismatch = evaluateTrainingReleaseCandidates(baseInputs, [{ ...baseCandidate, registry_sha256: HASH_B }]);
assert.ok(hashMismatch.results[0].reasons.some(reason => reason.code === "source_hash_mismatch"));

const evidenceHashMismatch = evaluateTrainingReleaseCandidates(baseInputs, [{ ...baseCandidate, evidence: [{ ...baseCandidate.evidence[0], source_hash: HASH_B }] }]);
assert.ok(evidenceHashMismatch.results[0].reasons.some(reason => reason.code === "evidence_hash_mismatch"));

const evidenceMetadataIncomplete = evaluateTrainingReleaseCandidates(baseInputs, [{
  ...baseCandidate,
  evidence: [{ ...baseCandidate.evidence[0], text: "", page_number: null }],
}]);
assert.ok(evidenceMetadataIncomplete.results[0].reasons.some(reason => reason.code === "evidence_text_missing"));
assert.ok(evidenceMetadataIncomplete.results[0].reasons.some(reason => reason.code === "evidence_page_missing"));
assert.ok(evidenceMetadataIncomplete.results[0].reasons.some(reason => reason.code === "evidence_not_usable"));

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-training-release-gate-"));
try {
  const inputDir = path.join(tempRoot, "input");
  const outputDir = path.join(tempRoot, "output");
  const files = {
    "license.json": baseInputs.licenseQueue,
    "duplicate.json": baseInputs.duplicateHash,
    "quality.json": baseInputs.qualityGate,
    "candidates.json": [baseCandidate],
  };
  await (await import("node:fs/promises")).mkdir(inputDir, { recursive: true });
  for (const [name, value] of Object.entries(files)) await writeFile(path.join(inputDir, name), JSON.stringify(value), "utf8");
  const written = await writeTrainingReleaseGate({
    licenseQueuePath: path.join(inputDir, "license.json"),
    duplicateHashPath: path.join(inputDir, "duplicate.json"),
    qualityGatePath: path.join(inputDir, "quality.json"),
    candidatesPath: path.join(inputDir, "candidates.json"),
  }, outputDir, { generatedAt: "2026-08-31T00:00:00.000Z" });
  assert.equal(written.overall_decision, "release");
  assert.equal((await readFile(path.join(outputDir, "training-release-gate.json"), "utf8")).includes('"overall_decision": "release"'), true);
  assert.equal((await readFile(path.join(outputDir, "training-release-gate.jsonl"), "utf8")).trim().split(/\r?\n/).length, 1);
  assert.equal((await readFile(path.join(outputDir, "training-release-gate.md"), "utf8")).includes("只读"), true);
  console.log("[PASS] 训练放行闸门许可证、重复、MinerU、证据与哈希阻断以及 JSON/JSONL/MD 输出通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
