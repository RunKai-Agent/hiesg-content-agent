import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCoverageMatrix } from "../src/service/coverage-matrix.mjs";

const routePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/routes/filing.mjs");

test("coverage matrix joins only explicitly mapped, authorized report facts and evidence", () => {
  const matrix = buildCoverageMatrix({
    reportId: "report-1",
    userId: 7,
    rows: [
      { item_id: "env-01", item_title: "温室气体排放" },
      { item_id: "social-01", item_title: "员工权益" },
    ],
    patterns: [{
      item_id: "env-01",
      industry_code: "manufacturing",
      industry_name: "制造业",
      preferred_kpis: [{ code: "scope1", name: "范围1排放", unit: "tCO2e" }],
      source_record_ids: ["gri-103-energy"],
    }],
    clauses: [
      {
        id: 1,
        standard_id: "csrc-esg",
        clause_id: "E-01",
        title: "温室气体排放",
        applicability: { item_ids: ["env-01"] },
        source_record_id: "csrc-rule-2026",
      },
      // No explicit item mapping: must not be attached to every disclosure item.
      { id: 2, standard_id: "unmapped", clause_id: "U-01", title: "通用条款", applicability: {} },
    ],
    facts: [{
      id: 101,
      item_id: "env-01",
      metric_code: "scope1",
      metric_name: "范围1排放",
      unit: "tCO2e",
      report_id: "report-1",
      user_id: 7,
      approval_status: "approved",
    }, {
      id: 999,
      item_id: "env-01",
      metric_code: "wrong-report",
      metric_name: "不属于当前报告",
      report_id: "report-2",
      user_id: 7,
      approval_status: "approved",
    }, {
      id: 998,
      item_id: "env-01",
      metric_code: "wrong-user",
      metric_name: "不属于当前企业",
      report_id: "report-1",
      user_id: 8,
      approval_status: "approved",
    }],
    evidence: [{
      id: 501,
      item_id: "env-01",
      company_fact_id: 101,
      report_id: "report-1",
      user_id: 7,
      report_source_id: "source-1",
      page_number: 4,
      section_heading: "温室气体排放",
      table_reference: "表 2",
      locator: { label: "表 2" },
    }, {
      id: 997,
      item_id: "env-01",
      company_fact_id: 101,
      report_id: "report-2",
      user_id: 7,
      page_number: 99,
    }],
  });

  assert.equal(matrix.length, 1);
  assert.equal(matrix[0].item_id, "env-01");
  assert.deepEqual(matrix[0].industry, { code: "manufacturing", name: "制造业" });
  assert.deepEqual(matrix[0].standards, [{ id: "csrc-esg/E-01", name: "温室气体排放", clause_id: "E-01", source_record_id: "csrc-rule-2026" }]);
  assert.deepEqual(matrix[0].key_metrics, [{ code: "scope1", name: "范围1排放", unit: "tCO2e" }]);
  assert.deepEqual(matrix[0].evidence, [{ id: 501, report_source_id: "source-1", page_number: 4, section_heading: "温室气体排放", table_reference: "表 2", locator: "表 2" }]);
});

test("empty or unmapped input returns an empty matrix", () => {
  assert.deepEqual(buildCoverageMatrix({ rows: [{ item_id: "env-01" }], clauses: [{ standard_id: "x", clause_id: "1", applicability: {} }] }), []);
  assert.deepEqual(buildCoverageMatrix({ rows: [] }), []);
});

test("preview route wires the canonical matrix and keeps report/user boundaries", async () => {
  const source = await readFile(routePath, "utf8");
  assert.match(source, /import \{ buildCoverageMatrix \} from "\.\.\/service\/coverage-matrix\.mjs"/);
  assert.match(source, /async function retrieveCoverageRows\(reportId, userId\)/);
  assert.match(source, /WHERE report_id = \$1\s+AND \(user_id = \$2 OR user_id IS NULL\)/s);
  assert.match(source, /es\.report_id = \$1/);
  assert.match(source, /LOWER\(COALESCE\(ip\.license_status, 'unreviewed'\)\) = ANY\(\$2::text\[\]\)/);
  assert.match(source, /const rowsWithCoverage = rows\.map\(row =>/);
  assert.match(source, /coverage: entry/);
  assert.match(source, /coverage_matrix: coverageMatrix/);
});
