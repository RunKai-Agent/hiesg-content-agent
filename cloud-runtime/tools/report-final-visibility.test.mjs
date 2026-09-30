import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { finalizeReportRow, visibleTables } from "../src/service/report-visibility.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const table = rows => ({ columns: [{ key: "metric", label: "指标" }, { key: "value", label: "数值" }, { key: "unit", label: "单位" }], rows });

test("final report excludes truly unfilled items and template-only rows", () => {
  const original = table([{ metric: "对应章节", value: "报告编制说明", unit: "" }]);
  assert.equal(finalizeReportRow({ content: "", table_data: original, template_table: original }), null);
  assert.equal(finalizeReportRow({ content: "【待补充：企业数据】", table_data: table([{ metric: "排放量", value: "", unit: "吨" }]) }), null);
  assert.equal(finalizeReportRow({ assets: [{ data_url: "data:image/png;base64,AA==" }] }), null);
  assert.equal(visibleTables(table([{ metric: "排放量", value: "0", unit: "吨" }])).length, 1);
  const edited = finalizeReportRow({
    content: "已填写的管理正文。",
    table_data: table([{ metric: "排放量", value: "0", unit: "吨" }]),
    assets: [{ data_url: "data:image/png;base64,AA==" }],
  });
  assert.equal(edited.content, "已填写的管理正文。");
  assert.equal(edited.table_data.rows[0].value, "0");
  assert.equal(edited.assets.length, 1);
});

test("item answers count as filling, but blank questions do not", () => {
  assert.equal(finalizeReportRow({ inputs: [{ question_label: "管理措施", answer: "" }] }), null);
  assert.equal(finalizeReportRow({ inputs: [{ question_label: "管理措施", answer: "落实责任" }] }).content, "管理措施：落实责任");
});

test("final HTML has only filled disclosure items and no review page", async () => {
  const source = await readFile(path.join(root, "outputs/report-template-final.js"), "utf8");
  const context = { window: {}, Date };
  vm.runInNewContext(source, context, { filename: "report-template-final.js" });
  const html = context.window.ChengjianReportTemplate.build({
    report: { name: "2026 ESG 报告", company_name: "测试企业", report_year: "2026" },
    rows: [
      { l1: "环境", l2: "能源", item_title: "已填项", content: "实际执行节能管理。", assets: [{ asset_type: "chart", data_url: "data:image/png;base64,AA==" }] },
      { l1: "社会", l2: "员工", item_title: "空白项", content: "", assets: [{ asset_type: "chart", data_url: "data:image/png;base64,AA==" }] },
    ],
  });
  assert.match(html, /已填项/);
  assert.doesNotMatch(html, /空白项|<h1>社会<\/h1>|待审查|待复核|审核/);
  assert.equal((html.match(/class="report-figure"/g) || []).length, 1);
  assert.match(html, /@page\{size:A4 portrait/);
});
