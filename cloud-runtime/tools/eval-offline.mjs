#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runOfflineEvalSuite } from "../src/harness/eval/runner.mjs";

async function main() {
  const report = await runOfflineEvalSuite();
  console.log(`[EVAL:OFFLINE] total=${report.metrics.total} matched=${report.metrics.matchedExpectedOutcome}/${report.metrics.total} passAt1=${report.metrics.passAt1Rate} finalPass=${report.metrics.finalPassRate} repairLift=${report.metrics.repairLift} fabricationRate=${report.metrics.fabricationRate} contaminationRate=${report.metrics.contaminationRate} passedGate=${report.metrics.passedGate}`);
  if (!report.metrics.passedGate) {
    for (const row of report.results) {
      if (row.actualOutcome !== row.expectedOutcome) {
        console.error(`  FAIL ${row.id}: expected=${row.expectedOutcome} actual=${row.actualOutcome} status=${row.status}`);
      }
    }
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(`[EVAL:OFFLINE] 失败: ${err.message}`);
    process.exit(1);
  });
}
