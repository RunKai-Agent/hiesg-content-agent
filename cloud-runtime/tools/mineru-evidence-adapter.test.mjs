import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { previewMineruEvidence } from "../src/db/mineru-evidence-adapter.mjs";

const base = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  report_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  user_id: 7,
  file_name: "年度可持续发展报告.pdf",
  file_type: "pdf",
  source_hash: "source-file-sha256-kept-for-audit",
};

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-mineru-adapter-"));
try {
  const richOutput = path.join(tempRoot, "rich");
  await mkdir(path.join(richOutput, "images"), { recursive: true });
  await writeFile(path.join(richOutput, "full.md"), "# 治理概览\n\n公司建立董事会审议机制。\n\n| 指标 | 数值 |\n| --- | --- |\n| 温室气体排放 | 1234 tCO2e |\n", "utf8");
  await writeFile(path.join(richOutput, "full_content_list.json"), JSON.stringify([
    { type: "text", text: "治理概览", text_level: 1, page_idx: 0, bbox: [10, 20, 500, 60] },
    { type: "text", text: "公司建立董事会审议机制。", page_idx: 0, bbox: [10, 70, 500, 100] },
    { type: "table", table_id: "table-01", table_caption: "关键环境指标", table_body: "<table><tr><th>指标</th><th>数值</th></tr><tr><td>温室气体排放</td><td>1234 tCO2e</td></tr></table>", page_idx: 1, bbox: [10, 20, 500, 180] },
  ], null, 2), "utf8");

  const rich = await previewMineruEvidence(base, { outputDir: richOutput });
  assert.equal(rich.ok, true);
  assert.equal(rich.dry_run, true);
  assert.equal(rich.source_hash, base.source_hash);
  assert.equal(rich.spans.length, 2);
  assert.equal(rich.spans[0].page_number, 1);
  assert.equal(rich.spans[0].section_heading, "治理概览");
  assert.equal(rich.spans[0].locator.source_coordinate, "mineru_content_list");
  assert.deepEqual(rich.spans[0].locator.bbox, [10, 70, 500, 100]);
  assert.equal(rich.spans[0].locator.source_hash, base.source_hash);
  assert.equal(rich.spans[1].page_number, 2);
  assert.equal(rich.spans[1].table_reference, "table-01");
  assert.equal(rich.spans[1].evidence_type, "report_source_table");
  assert.equal(rich.spans[1].locator.table_id, "table-01");
  assert.equal(rich.spans[1].locator.table_index, 1);
  assert.equal(rich.artifacts.full_md_sha256.length, 64);
  assert.equal(rich.artifacts.content_list_sha256.length, 64);

  const markdownOnly = path.join(tempRoot, "markdown-only");
  await mkdir(markdownOnly, { recursive: true });
  await writeFile(path.join(markdownOnly, "full.md"), "# 环境管理\n\n公司建立环境管理制度。\n\n## 排放管理\n\n按报告期记录排放数据。\n", "utf8");
  const fallback = await previewMineruEvidence({ ...base, source_hash: "fallback-hash" }, { outputDir: markdownOnly });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.spans.length, 2);
  assert.equal(fallback.spans[0].page_number, null);
  assert.ok(fallback.warnings.includes("content_list_missing_page_coordinates"));
  assert.equal(fallback.spans[0].locator.source_coordinate, "mineru_full_md");
  assert.equal(fallback.spans[0].locator.source_hash, "fallback-hash");

  const invalidOutput = path.join(tempRoot, "invalid");
  await mkdir(invalidOutput, { recursive: true });
  await writeFile(path.join(invalidOutput, "full.md"), "# 不应落库\n\n正文\n", "utf8");
  await writeFile(path.join(invalidOutput, "content_list.json"), "{invalid json", "utf8");
  const invalid = await previewMineruEvidence(base, { outputDir: invalidOutput });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.dry_run, true);
  assert.deepEqual(invalid.spans, []);
  assert.equal(invalid.error.code, "MINERU_OUTPUT_INVALID");
  assert.ok(invalid.warnings.some(warning => warning.startsWith("content_list_invalid_json:")));

  console.log("[PASS] MinerU full.md/content_list 证据预览、页码/表格定位、来源哈希与失败不落库校验通过");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
