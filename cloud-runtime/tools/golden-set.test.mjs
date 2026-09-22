import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const node = process.execPath;
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/, match => match.slice(1)));
const root = path.join(here, "golden-set");
const runEvaluator = async results => {
  const { stdout } = await run(node, [path.join(here, "evaluate-retrieval.mjs"), "--golden", path.join(root, "golden-set.jsonl"), "--results", path.join(root, results), "--k", "5"], { windowsHide: true });
  return JSON.parse(stdout);
};

await run(node, [path.join(here, "golden-set", "build-golden-assets.mjs"), "--check"], { windowsHide: true });
await run(node, [path.join(here, "validate-golden-set.mjs")], { windowsHide: true });
const clean = await runEvaluator("sample-results-clean.jsonl");
assert.equal(clean.metrics.recall_at_k, 1);
assert.equal(clean.metrics.mrr_at_k, 1);
assert.equal(clean.metrics.no_hit_accuracy, 1);
assert.equal(clean.metrics.contamination_rate, 0);
const adversarial = await runEvaluator("sample-results-adversarial.jsonl");
assert.ok(adversarial.metrics.contamination_rate > 0.5);
assert.ok(adversarial.metrics.forbidden_hit_rate > 0.5);
assert.ok(adversarial.metrics.cross_company_rate > 0);
assert.ok(adversarial.metrics.historical_rate > 0);
assert.ok(adversarial.metrics.unauthorized_rate > 0);
assert.ok(adversarial.metrics.industry_mismatch_rate > 0);
assert.equal(adversarial.metrics.no_hit_accuracy, 0);
console.log("[PASS] Golden Set 校验、Recall/MRR 与污染率评测通过");
