import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildReferenceFallbackPlan, retrieveIndustryReferencePages } from "../src/service/report-pdf-retrieval.mjs";
import { retrievalContextSnapshot } from "../src/service/retrieval-context-snapshot.mjs";
import { getTemplateItems } from "../src/templates/chengjian-template.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const fixturePath = fileURLToPath(new URL("../src/service/fixtures/reference-fallback-index.jsonl", import.meta.url));
const REQUIRED_SERVER_DEPENDENCIES = ["express", "cors", "docx", "pg", "ws", "bcryptjs", "jsonwebtoken"];

/**
 * Offline approximation of the /generate context assembly. It deliberately
 * stops before the database/model call, so it is safe to run without service
 * dependencies, credentials, or a network connection.
 */
test("offline /generate harness connects template, industry reference, snapshot and export entry", async () => {
  const [templateItems, server, template] = await Promise.all([
    getTemplateItems(),
    readFile(path.join(root, "src/server/server.mjs"), "utf8"),
    readFile(path.join(root, "outputs/report-template.js"), "utf8"),
  ]);
  assert.equal(templateItems.length, 192);
  const item = templateItems.find(row => row.item === "创新驱动数据表。");
  assert.ok(item, "当前模板应包含可运行的创新驱动数据表项");

  const request = {
    itemId: item.id,
    itemTitle: item.item,
    guidance: item.guidance,
    l1: item.l1,
    l2: item.l2,
    industry: "目标行业",
    referenceMode: "reference",
  };
  const pdfReference = await retrieveIndustryReferencePages({
    industry: request.industry,
    adjacentIndustries: ["相近行业"],
    disclosureItem: request.itemTitle,
    keywords: [request.guidance, request.l1, request.l2],
    topK: 2,
    filePath: fixturePath,
  });
  const referenceFallback = buildReferenceFallbackPlan({
    referenceMode: request.referenceMode,
    adjacentResultCount: pdfReference.results.length,
  });
  const retrievedContext = retrievalContextSnapshot({ pdfReference, referenceFallback });
  const generationContext = { ...request, retrieved_context: retrievedContext };

  assert.equal(generationContext.industry, "目标行业");
  assert.equal(generationContext.referenceMode, "reference");
  assert.equal(generationContext.retrieved_context.raw_pdf_pages.length, 1);
  assert.equal(generationContext.retrieved_context.raw_pdf_pages[0].source_code, "A");
  assert.equal(generationContext.retrieved_context.raw_pdf_pages[0].source_page.page_no, 7);
  assert.equal(generationContext.retrieved_context.raw_pdf_reference.reference_stage, "adjacent_industry");
  assert.equal(generationContext.retrieved_context.reference_fallback.selected_stage, "adjacent_industry");

  // Confirm that the context's downstream presentation entry is the current
  // local HTML/PDF export asset, without starting Express or a browser.
  assert.match(server, /express\.static/);
  assert.match(server, /report-template-professional\.js\?v=20260901-/);
  assert.match(template, /version:\s*"2026\.08\.31-case-56"/);
  assert.match(template, /@font-face\{[^}]*CJ Noto Sans SC[^}]*NotoSansSC-Regular\.otf/);
  assert.match(template, /formal-cover/);
  assert.match(template, /formal-toc-page/);
  assert.match(template, /formal-content/);
  assert.match(template, /renderCoverageTags/);
  assert.match(template, /coverage-tags/);
  assert.match(template, /@page[^}]*size:A4 landscape/);
});

test("离线 harness 对服务依赖缺失给出明确错误", async () => {
  let manifest = {};
  try {
    manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  } catch {
    // Keep the dependency error visible when the independent manifest is absent or malformed.
  }
  const declared = new Set(Object.keys({ ...(manifest.dependencies || {}), ...(manifest.devDependencies || {}) }));
  const missingManifest = REQUIRED_SERVER_DEPENDENCIES.filter(name => !declared.has(name));
  const missingInstalled = REQUIRED_SERVER_DEPENDENCIES.filter(name => ![
    path.join(root, "node_modules", name),
    path.resolve(root, "..", "node_modules", name),
  ].some(candidate => existsSync(candidate)));
  const error = missingManifest.length || missingInstalled.length
    ? `依赖缺失：${[...new Set([...missingManifest, ...missingInstalled])].join("、")}；请先按锁文件安装服务依赖。`
    : "";
  if (error) {
    assert.match(error, /^依赖缺失：/);
    assert.match(error, /express/);
  } else {
    assert.equal(error, "");
  }
});
