import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildReferenceFallbackPlan, retrieveIndustryReferencePages } from "../src/service/report-pdf-retrieval.mjs";
import { retrievalContextSnapshot } from "../src/service/retrieval-context-snapshot.mjs";

const filingPath = new URL("../src/routes/filing.mjs", import.meta.url);

test("填报生成上下文包含条款对照和参考补全路线", async () => {
  const source = await fs.readFile(filingPath, "utf8");
  const snapshotSource = await fs.readFile(new URL("../src/service/retrieval-context-snapshot.mjs", import.meta.url), "utf8");
  const runtimeSource = `${source}\n${snapshotSource}`;
  assert.match(source, /getClauseCrosswalk/);
  assert.match(source, /reference_completion/);
  assert.match(source, /clause_crosswalk/);
  assert.match(source, /peer_industry\s*->\s*adjacent_industry\s*->\s*standard_requirement\s*->\s*model_suggested/);
  assert.match(source, /standard_requirement/);
  assert.match(source, /不得.*企业事实|never_promote_to_company_fact/);
  assert.match(runtimeSource, /raw_pdf_pages/);
  assert.match(runtimeSource, /raw_pdf_reference/);
  assert.match(runtimeSource, /pdf_title/);
  assert.match(runtimeSource, /source_page/);
  assert.match(runtimeSource, /matched_industry/);
  assert.match(runtimeSource, /fallback_used/);
  assert.match(runtimeSource, /reference_fallback/);
  assert.match(source, /retrieveIndustryReferencePages/);
  assert.match(source, /reference_mode_strict/);
  assert.match(source, /pdfPages/);
  assert.match(source, /来源码 \$\{row\.source_code \|\| "P"\}/);
  assert.match(source, /reference_mode/);
});

test("reference 模式快照保留相近行业 PDF 页和回退来源", async () => {
  const pdfReference = await retrieveIndustryReferencePages({
    industry: "目标行业",
    adjacentIndustries: ["相近行业"],
    disclosureItem: "创新驱动",
    keywords: ["研发投入"],
    topK: 2,
    filePath: fileURLToPath(new URL("../src/service/fixtures/reference-fallback-index.jsonl", import.meta.url)),
  });
  const referenceFallback = buildReferenceFallbackPlan({
    referenceMode: "reference",
    adjacentResultCount: pdfReference.results.length,
  });
  const snapshot = retrievalContextSnapshot({ pdfReference, referenceFallback });
  assert.equal(referenceFallback.mode, "full_reference");
  assert.equal(referenceFallback.selected_stage, "adjacent_industry");
  assert.equal(snapshot.raw_pdf_pages.length, 1);
  assert.equal(snapshot.raw_pdf_pages[0].source_code, "A");
  assert.equal(snapshot.raw_pdf_pages[0].source_page.page_no, 7);
  assert.equal(snapshot.raw_pdf_pages[0].matched_industry, "相近行业");
  assert.equal(snapshot.raw_pdf_reference.reference_stage, "adjacent_industry");
  assert.equal(snapshot.raw_pdf_reference.source_code, "A");
  assert.equal(snapshot.raw_pdf_reference.fallback_used, true);
  assert.equal(snapshot.reference_fallback.selected_stage, "adjacent_industry");
});

test("generate 将行业参数规范化后传入 PDF 参考检索", async () => {
  const source = await fs.readFile(filingPath, "utf8");
  assert.match(source, /industry = "", industryName = ""/);
  assert.match(source, /industry:\s*cleanText\(industry \|\| industryName, 120\)/);
  assert.match(source, /pdfKeywords:\s*\[l1, l2\]/);
  assert.match(source, /retrieveKnowledgeContext\([\s\S]*referenceMode\s*\}\s*\)/);
});
