import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.join(here, "..", "outputs", "report-template.js");

async function loadTemplate() {
  const source = await readFile(templatePath, "utf8");
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: templatePath });
  return context.window.ChengjianReportTemplate;
}

test("industry coverage matrix is rendered and retains filterable evidence metadata", async () => {
  const template = await loadTemplate();
  const html = template.build({
    report: { name: "行业覆盖测试报告", company_name: "测试企业", report_year: 2026 },
    coverage_matrix: [{
      industry: { code: "manufacturing", name: "制造业" },
      standards: [{ id: "gri-11", name: "GRI 11" }, { id: "csrc", name: "交易所可持续发展披露规则" }],
      key_metrics: [{ code: "scope1", name: "范围1排放", unit: "tCO2e" }],
      evidence: [{ id: 123, report_source_id: "source-1", page_number: 4, section_heading: "温室气体排放", locator: "表 2" }],
    }],
    rows: [{
      l1: "环境维度议题",
      l2: "气候",
      item_title: "排放",
      content: "已核验",
      coverage: {
        industry: "制造业",
        standards: ["GRI 11"],
        key_metrics: ["范围1排放"],
        evidence_ids: [123],
      },
    }],
  });

  assert.match(html, /coverage-matrix-content/);
  assert.match(html, /行业覆盖矩阵/);
  assert.match(html, /制造业/);
  assert.match(html, /GRI 11/);
  assert.match(html, /范围1排放/);
  assert.match(html, /E123/);
  assert.match(html, /第 4 页/);
  assert.match(html, /data-coverage-schema="esg-coverage-v1"/);
  assert.match(html, /data-industry="制造业"/);
  assert.match(html, /data-key-metrics="范围1排放"/);
  assert.match(html, /data-evidence-refs="E123"/);
});

test("reports without coverage metadata keep the existing page structure", async () => {
  const template = await loadTemplate();
  const html = template.build({
    report: { name: "无矩阵测试报告", company_name: "测试企业", report_year: 2026 },
    rows: [{ l1: "环境维度议题", l2: "气候", item_title: "排放", content: "已核验" }],
  });

  assert.doesNotMatch(html, /coverage-matrix-content/);
  assert.doesNotMatch(html, /data-coverage-schema=/);
});
