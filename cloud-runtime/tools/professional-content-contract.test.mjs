import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const read = relative => readFile(path.join(root, relative), "utf8");

test("专业内容看板接入已填写数据与标准信息，不展示报告复核队列", async () => {
  const [server, script, style] = await Promise.all([
    read("src/server/server.mjs"),
    read("outputs/professional-content.js"),
    read("outputs/professional-content.css"),
  ]);
  assert.match(server, /professional-content\.css\?v=20260902-03/);
  assert.match(server, /professional-content\.js\?v=20261019-01/);
  assert.doesNotMatch(script, /class="pc-panel pc-audit-panel"|class="pc-panel pc-risks"/);
  assert.match(script, /professionalOverview/);
  assert.match(script, /pcProfileOverlay/);
  assert.match(script, /报告编制档案/);
  assert.match(script, /compilation/);
  assert.match(script, /report-scope/);
  assert.match(script, /report-basis/);
  assert.match(script, /data-note/);
  assert.match(script, /可验证性/);
  assert.match(script, /保存编制档案/);
  assert.match(script, /\/api\/filing\/reports\/.*\/preview/);
  assert.match(script, /window\.CHENGJIAN_ITEMS/);
  assert.match(script, /企业可持续披露准则/);
  assert.match(script, /上市公司治理准则/);
  assert.match(script, /IFRS S1/);
  assert.match(script, /IFRS S2/);
  assert.match(script, /GRI/);
  assert.match(script, /SASB/);
  assert.match(script, /国资委/);
  assert.match(script, /TCFD/);
  assert.match(script, /listing-place/);
  assert.match(script, /适用性待确认/);
  assert.match(script, /数据项应同时具备数值或描述、单位、统计期间/);
  assert.match(script, /不会由系统补写/);
  assert.match(script, /REPORT CONTROL ROOM/);
  assert.match(script, /Scope 1 \/ 2 \/ 3/);
  assert.match(script, /董事会监督—管理层统筹—职能执行/);
  assert.match(script, /coverage_matrix/);
  assert.match(script, /standardKeys/);
  assert.match(script, /已有数据/);
  assert.match(script, /未填写项目不会出现在最终报告中/);
  assert.doesNotMatch(script, /data-pc-audit-filter|data-pc-standard-filter|class="pc-kpi warning"/);
  assert.match(style, /@media\(max-width:700px\)/);
  assert.match(style, /@media\(max-width:360px\)/);
  assert.match(style, /pc-overview-dialog/);
  assert.match(style, /pc-item-framework/);
  assert.doesNotMatch(script, /class="pc-panel pc-audit-panel"|class="pc-panel pc-risks"/);
  assert.match(style, /pc-standard-link/);
  assert.match(style, /pc-audit-reference/);
  assert.match(style, /pc-check-row/);
  assert.match(style, /pc-sentence-frame/);
  assert.match(style, /pc-profile-dialog/);
  assert.match(style, /pc-profile-field/);
  assert.match(style, /pc-profile-progress/);
});
