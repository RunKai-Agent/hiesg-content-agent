#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runLiveEvalSuite } from "../src/harness/eval/runner.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BASELINE = path.join(HERE, "eval-baselines", "legacy-baseline.json");

function parseArgs(argv) {
  const args = { baseline: DEFAULT_BASELINE };
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) args[key] = true;
    else { args[key] = next; i += 1; }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  let pool = null;
  if (args.persistDb || process.env.DATABASE_URL) {
    const mod = await import("../src/db/pool.mjs");
    pool = mod.default;
  }
  try {
    const report = await runLiveEvalSuite({
      baselinePath: path.resolve(args.baseline),
      annotationsPath: args.annotations ? path.resolve(args.annotations) : "",
      baseUrl: args.baseUrl || process.env.EVAL_BASE_URL || "",
      token: args.token || process.env.EVAL_TOKEN || "",
      reportId: args.reportId || process.env.EVAL_REPORT_ID || "",
      pool,
      gitSha: args.gitSha || process.env.GIT_SHA || "",
      modelId: args.modelId || process.env.ESG_DRAFT_MODEL || "",
    });
    if (args.output) {
      await fs.mkdir(path.dirname(path.resolve(args.output)), { recursive: true });
      await fs.writeFile(path.resolve(args.output), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
    console.log(JSON.stringify({ evalRunId: report.evalRunId, ...report.metrics }, null, 2));
    if (!report.metrics.passedGate) process.exit(1);
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(`[EVAL:LIVE] 失败: ${err.message}`);
    process.exit(1);
  });
}
