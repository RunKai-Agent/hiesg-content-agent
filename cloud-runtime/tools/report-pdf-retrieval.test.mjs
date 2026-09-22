import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildReferenceFallbackPlan, loadPdfPageIndex, retrieveIndustryPdfPages, retrieveIndustryReferencePages } from "../src/service/report-pdf-retrieval.mjs";

test("同业 PDF 页检索适配器返回带来源页码的 Top-K 片段", async () => {
  const index = await loadPdfPageIndex();
  assert.ok(index.length > 5000, "应读取主线 PDF 页索引，而不是空索引");

  const result = await retrieveIndustryPdfPages({
    industry: "制造业",
    disclosureItem: "创新驱动",
    keywords: ["研发投入", "知识产权"],
    topK: 5,
  });
  assert.equal(result.industry, "制造业");
  assert.equal(result.topK, 5);
  assert.ok(result.results.length > 0, "制造业创新驱动应命中同业页片段");
  assert.ok(result.results.length <= 5);
  for (const row of result.results) {
    assert.equal(row.industry, "制造业");
    assert.ok(row.report_source_id);
    assert.ok(row.company_name);
    assert.ok(Number.isInteger(row.page_no) && row.page_no > 0);
    assert.ok(Number.isInteger(row.source_page.page_no) && row.source_page.page_no === row.page_no);
    assert.equal(row.source_page.report_source_id, row.report_source_id);
    assert.ok(row.snippet.length > 0 && row.snippet.length <= 600);
    assert.ok(Number.isFinite(row.score) && row.score > 0);
  }
  assert.ok(result.results.every((row, index, rows) => index === 0 || rows[index - 1].score >= row.score), "结果应按相关性降序");
});

test("同业 PDF 页检索不会跨行业返回页片段", async () => {
  const result = await retrieveIndustryPdfPages({ industry: "不存在的行业", disclosureItem: "创新驱动", topK: 3 });
  assert.deepEqual(result.results, []);
  assert.equal(result.total_matches, 0);
});

test("参考补全按同业→相近行业→标准→模型建议回退并记录选中层级", () => {
  const peer = buildReferenceFallbackPlan({ peerResultCount: 2, adjacentResultCount: 4, standardResultCount: 8 });
  assert.equal(peer.selected_stage, "peer_industry");
  assert.deepEqual(peer.stage_order, ["peer_industry", "adjacent_industry", "standard_requirement", "model_suggested"]);
  assert.equal(peer.source_codes.peer_industry, "P");
  assert.equal(peer.stages.find(stage => stage.id === "peer_industry").available, true);

  const adjacent = buildReferenceFallbackPlan({ peerResultCount: 0, adjacentResultCount: 3, standardResultCount: 8 });
  assert.equal(adjacent.selected_stage, "adjacent_industry");
  assert.equal(adjacent.stages.find(stage => stage.id === "peer_industry").available, false);

  const standard = buildReferenceFallbackPlan({ peerResultCount: 0, adjacentResultCount: 0, standardResultCount: 1 });
  assert.equal(standard.selected_stage, "standard_requirement");

  const model = buildReferenceFallbackPlan({ peerResultCount: 0, adjacentResultCount: 0, standardResultCount: 0 });
  assert.equal(model.selected_stage, "model_suggested");
  assert.equal(model.stages.at(-1).available, true);

  const strict = buildReferenceFallbackPlan({ referenceMode: "strict", peerResultCount: 2, adjacentResultCount: 2, standardResultCount: 2 });
  assert.equal(strict.selected_stage, "company_pending");
  assert.ok(strict.stages.every(stage => stage.enabled === false));
});

test("同业无命中时可回退到显式相近行业页，并保留来源码 A", async () => {
  const result = await retrieveIndustryReferencePages({
    industry: "目标行业",
    adjacentIndustries: ["相近行业"],
    disclosureItem: "创新驱动",
    keywords: ["研发投入"],
    topK: 2,
    filePath: fileURLToPath(new URL("../src/service/fixtures/reference-fallback-index.jsonl", import.meta.url)),
  });
  assert.equal(result.reference_stage, "adjacent_industry");
  assert.equal(result.source_code, "A");
  assert.equal(result.fallback_used, true);
  assert.ok(result.results.length > 0 && result.results.length <= 2);
  assert.ok(result.results.every(row => row.reference_stage === "adjacent_industry" && row.source_code === "A"));
});
