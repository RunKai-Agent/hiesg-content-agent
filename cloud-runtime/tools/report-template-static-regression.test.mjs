import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("classic concise and professional report templates are independently wired", async () => {
  const [server, smoke, html, app, simple, professional] = await Promise.all([
    read("src/server/server.mjs"),
    read("tools/public-readonly-smoke.mjs"),
    read("outputs/esg-report-static-view.html"),
    read("outputs/app.js"),
    read("outputs/report-template-simple.js"),
    read("outputs/report-template-professional.js"),
  ]);

  assert.match(server, /report-template-simple\.js\?v=20260930-01/);
  assert.match(server, /report-template-professional\.js\?v=20260930-01/);
  assert.match(server, /app\.js\?v=20260930-03/);
  assert.match(smoke, /report-template-simple\.js\?v=20260930-01/);
  assert.match(smoke, /report-template-professional\.js\?v=20260930-01/);
  assert.match(html, /src="\/report-template-simple\.js"/);
  assert.match(html, /src="\/report-template-professional\.js"/);
  assert.doesNotMatch(html, /src="\/report-template\.js"/);
  assert.match(app, /showReportPreview\(await reportHtml\(\)\)/);
  assert.match(html, /src="\/report-template-final\.js\?v=20260930-03"/);
  assert.match(app, /ChengjianProfessionalReportTemplate/);
  assert.match(simple, /version:\s*"2026\.08\.29-enterprise-1"/);
  assert.match(simple, /window\.ChengjianSimpleReportTemplate/);
  assert.match(simple, /window\.ChengjianReportTemplate = window\.ChengjianSimpleReportTemplate/);
  assert.match(professional, /version:\s*"2026\.08\.31-case-50"/);
  assert.match(professional, /window\.ChengjianProfessionalReportTemplate/);
  assert.match(professional, /window\.ChengjianReportTemplate = window\.ChengjianProfessionalReportTemplate/);
  assert.match(simple, /@media print\{/);
  assert.match(simple, /@page[^}]*size:A4 landscape/);
  assert.match(simple, /font-size:12px/);
  assert.match(professional, /@media print\{/);
  assert.match(professional, /layout-enterprise/);
  assert.doesNotMatch(simple, /https?:\/\//);
  assert.doesNotMatch(professional, /https?:\/\//);

  const fontPath = path.join(root, "outputs", "assets", "fonts", "NotoSansSC-Regular.otf");
  const font = await stat(fontPath);
  assert.ok(font.isFile() && font.size > 100_000, "the packaged Chinese font must be present and non-empty");
});

test("report preview and print templates use the current public brand", async () => {
  for (const file of ["report-template-simple.js", "report-template-professional.js", "report-template.js"]) {
    const context = { window: {} };
    vm.runInNewContext(await read(`outputs/${file}`), context, { filename: file });
    const html = context.window.ChengjianReportTemplate.build({
      report: { name: "2026 年 ESG 报告", company_name: "测试企业", report_year: "2026" },
      rows: [],
    });
    assert.match(html, /金言玉策 ESG/);
    assert.doesNotMatch(html, /澄见|CHENGJIAN ESG|<b>澄<\/b>/);
  }
});
