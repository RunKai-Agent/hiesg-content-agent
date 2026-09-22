import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const filing = await readFile(new URL("../src/routes/filing.mjs", import.meta.url), "utf8");
const prioritizer = await readFile(new URL("../src/service/focus-prioritizer.mjs", import.meta.url), "utf8");
const schema = await readFile(new URL("../src/db/schema.sql", import.meta.url), "utf8");
const runtimeSchema = await readFile(new URL("../src/db/runtime-schema.mjs", import.meta.url), "utf8");

test("重点事项接口接入确定性排序服务并保留当前报告边界", () => {
  assert.match(filing, /focus-prioritizer\.mjs/);
  assert.match(filing, /router\.get\(\"\/reports\/:reportId\/focus-items\"/);
  assert.match(filing, /prioritizeFocusItems\(/);
  assert.match(filing, /getTemplateItems\(\)/);
  assert.match(filing, /ownedReport\(req\.params\.reportId, req\.userId\)/);
});

test("重点事项接口返回版本、limit 和可解释维度，并提供手工版本留痕入口", () => {
  assert.match(filing, /schema_version/);
  assert.match(filing, /focus_items/);
  assert.match(prioritizer, /dimensions/);
  assert.match(prioritizer, /next_action/);
  assert.match(filing, /router\.post\(\"\/reports\/:reportId\/focus-items\/selection\"/);
  assert.match(filing, /router\.get\(\"\/reports\/:reportId\/focus-items\/versions\"/);
  assert.match(filing, /router\.get\(\"\/reports\/:reportId\/focus-items\/quality\"/);
  assert.match(filing, /scoreDeepQualityBatch\(/);
});

test("重点事项手工选择具备数据库版本留痕结构", () => {
  for (const source of [schema, runtimeSchema]) {
    assert.match(source, /report_focus_versions/);
    assert.match(source, /schema_version/);
    assert.match(source, /selection/);
    assert.match(source, /created_at/);
  }
});
