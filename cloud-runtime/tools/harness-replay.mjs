#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRecordingFromDb, replayRecordedTrajectory } from "../src/harness/replay/deterministic-replay.mjs";

function parseArgs(argv) {
  const args = {};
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
  let recording = null;
  if (args.file) {
    recording = JSON.parse(await fs.readFile(path.resolve(args.file), "utf8"));
  } else if (args.runId) {
    const { default: POOL } = await import("../src/db/pool.mjs");
    try {
      recording = await loadRecordingFromDb(POOL, args.runId);
    } finally {
      await POOL.end().catch(() => {});
    }
    if (!recording) throw new Error(`数据库中未找到 runId=${args.runId}`);
  } else {
    throw new Error("用法: npm run harness:replay -- --file <recording.json> 或 --run-id <uuid>");
  }

  const result = await replayRecordedTrajectory({ recording });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(`[REPLAY] 失败: ${err.message}`);
    process.exit(1);
  });
}
