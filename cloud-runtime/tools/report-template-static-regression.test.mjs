import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("公开页面只加载成稿模板，并保留中文字体资源", async () => {
  const html = await read("outputs/esg-report-static-view.html");
  const server = await read("src/server/server.mjs");
  assert.match(html, /src="\/report-template-final\.js\?v=\d{8}-\d+"/);
  assert.doesNotMatch(html, /src="\/report-template-(?:simple|professional)\.js/);
  assert.match(server, /workbench-ui\.js\?v=\d{8}-\d+/);
  const font = await stat(path.join(root, "outputs/assets/fonts/NotoSansSC-Regular.otf"));
  assert.ok(font.isFile() && font.size > 100_000);
});

test("report preview and print templates use the current public brand", async () => {
  for (const file of ["report-template-final.js"]) {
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
