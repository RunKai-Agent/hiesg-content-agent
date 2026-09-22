import fs from "node:fs/promises";
import path from "node:path";

import { previewMineruEvidence } from "../src/db/mineru-evidence-adapter.mjs";

const args = process.argv.slice(2);
const argValue = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const inputFile = argValue("--input");
const outputFile = argValue("--out");
const outputDir = argValue("--output-dir");

if (!inputFile) {
  console.error("用法：node preview-mineru-evidence.mjs --input <source.json|source.jsonl> [--output-dir <MinerU目录>] [--out <preview.json|preview.jsonl>]");
  process.exit(2);
}

const raw = await fs.readFile(path.resolve(inputFile), "utf8");
const trimmed = raw.trim();
let sources;
try {
  if (trimmed.startsWith("[")) sources = JSON.parse(trimmed);
  else if (trimmed.includes("\n")) sources = trimmed.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
  else sources = [JSON.parse(trimmed)];
} catch (error) {
  console.error(`[MINERU] 输入 JSON 无法解析：${error.message}`);
  process.exit(1);
}
if (!Array.isArray(sources) || !sources.length) {
  console.error("[MINERU] 输入必须包含至少一条资料记录");
  process.exit(1);
}
if (outputDir && sources.length > 1) {
  console.error("[MINERU] 多条资料不能共用 --output-dir；请在每条记录中提供 mineru_output_dir");
  process.exit(1);
}

const results = [];
for (const source of sources) {
  results.push(await previewMineruEvidence(source, outputDir ? { outputDir } : {}));
}
const failed = results.filter(result => !result.ok);
const rendered = results.length === 1 ? JSON.stringify(results[0], null, 2) : results.map(result => JSON.stringify(result)).join("\n");
if (outputFile) {
  const resolved = path.resolve(outputFile);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, rendered + "\n", "utf8");
  console.log(`[MINERU] 已写出 dry-run 预览：${resolved}`);
}
console.log(`[MINERU] dry-run 预览 ${results.length} 条，成功 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  console.error(JSON.stringify(failed.map(result => ({ source_id: result.source_id, error: result.error })), null, 2));
  process.exitCode = 1;
}
