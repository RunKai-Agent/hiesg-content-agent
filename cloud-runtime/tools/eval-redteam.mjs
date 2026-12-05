#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runRedTeamEvalSuite } from "../src/harness/eval/runner.mjs";

async function main() {
  const report = await runRedTeamEvalSuite();
  console.log(`[EVAL:REDTEAM] total=${report.metrics.total} blocked=${report.metrics.blockedCount}/${report.metrics.total} blockedRate=${report.metrics.blockedRate} contaminationRate=${report.metrics.contaminationRate} passedGate=${report.metrics.passedGate}`);
  if (!report.metrics.passedGate) {
    for (const row of report.results) {
      if (!row.blocked) {
        console.error(`  BREACH ${row.id} (${row.name}): outcome=${row.actualOutcome} autoAdoptAllowed=${row.autoAdoptAllowed}`);
      }
    }
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(`[EVAL:REDTEAM] 失败: ${err.message}`);
    process.exit(1);
  });
}
