import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  buildDependencyLockManifest,
  hashFile,
  validateDependencyLockText,
  writeDependencyLockManifest,
} from "./validate-mineru-dependency-lock.mjs";

const manifest = buildDependencyLockManifest({ generatedAt: "2026-08-30T00:00:00.000Z" });
assert.equal(manifest.schema_version, "mineru-dependency-lock-v1");
assert.equal(manifest.status, "not_ready");
assert.equal(manifest.read_only, true);
assert.ok(manifest.packages.every(pkg => pkg.version === null && pkg.sha256.length === 0));
assert.equal(manifest.installable, false);

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-mineru-lock-"));
try {
  const artifactDir = path.join(tempRoot, "artifacts");
  await mkdir(artifactDir, { recursive: true });
  const artifact = path.join(artifactDir, "pypdf-9.9.9-py3-none-any.whl");
  await writeFile(artifact, "real fixture artifact bytes", "utf8");
  const observedHash = await hashFile(artifact);
  const validLock = `pypdf==9.9.9 --hash=sha256:${observedHash}\n`;
  const valid = await validateDependencyLockText(validLock, { artifactDir, requiredPackageNames: ["pypdf"] });
  assert.equal(valid.ok, true);
  assert.equal(valid.status, "ready");
  assert.equal(valid.packages[0].hashes[0], observedHash);
  assert.equal(valid.artifacts_verified, 1);

  const wrongHash = "0".repeat(64);
  const mismatch = await validateDependencyLockText(`pypdf==9.9.9 --hash=sha256:${wrongHash}\n`, { artifactDir, requiredPackageNames: ["pypdf"] });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, "invalid");
  assert.ok(mismatch.errors.some(error => error.includes("hash mismatch")));

  const placeholder = await validateDependencyLockText("pypdf==<PIN_REQUIRED> --hash=sha256:<GENERATE_FROM_ARTIFACT>\n", { requiredPackageNames: ["pypdf"] });
  assert.equal(placeholder.ok, false);
  assert.ok(placeholder.errors.some(error => error.includes("placeholder")));

  const unpinned = await validateDependencyLockText("pypdf --hash=sha256:" + observedHash + "\n", { requiredPackageNames: ["pypdf"] });
  assert.equal(unpinned.ok, false);
  assert.ok(unpinned.errors.some(error => error.includes("exact == version")));

  const manifestPath = path.join(tempRoot, "manifest.json");
  await writeDependencyLockManifest(manifestPath, { generatedAt: "2026-08-30T00:00:00.000Z" });
  const writtenManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(writtenManifest.status, "not_ready");
  assert.equal(writtenManifest.packages.some(pkg => pkg.sha256.length > 0), false);

  console.log("[PASS] MinerU 依赖锁定 manifest、实际文件哈希校验、占位符/未固定版本拒绝通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
