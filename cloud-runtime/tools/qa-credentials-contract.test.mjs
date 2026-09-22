import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const stagingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("QA live smoke scripts do not embed passwords", async () => {
  const files = [
    "audit/smoke-persistence.mjs",
    "audit/smoke-flowchart-content-live.mjs",
    "audit/smoke-flowchart-branched-live.mjs",
  ];
  for (const file of files) {
    const source = await fs.readFile(path.join(stagingDir, file), "utf8");
    assert.match(source, /process\.env\.HIESG_QA_PASSWORD/);
    assert.doesNotMatch(source, /const password\s*=\s*["'`][^"'`]+["'`]/);
  }
});
