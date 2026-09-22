import assert from "node:assert/strict";
import test from "node:test";

import { splitGeneratedDraftStructure } from "../src/service/generated-draft-structure.mjs";

test("模型生成的 Markdown 表格从正文中分离为结构化数据表", () => {
  const source = [
    "　　经营管理负责人按月汇总项目台账并复核异常变化。",
    "统计表：",
    "| 指标 | 报告期数值 | 单位 | 统计期间 | 数据口径 / 备注 |",
    "| --- | ---: | --- | --- | --- |",
    "| 员工人数 | 36 | 人 | 2026年度 | 期末在册人数 |",
    "| 培训覆盖率 | 100% | % | 2026年度 | 参训员工占在册员工比例 |",
    "　　复核结果用于安排下一年度培训计划。",
  ].join("\n");

  const result = splitGeneratedDraftStructure(source, { itemId: "P21" });

  assert.equal(result.tableCount, 1);
  assert.doesNotMatch(result.content, /\|\s*指标\s*\|/u);
  assert.doesNotMatch(result.content, /统计表：/u);
  assert.match(result.content, /经营管理负责人/u);
  assert.match(result.content, /培训计划/u);
  assert.equal(result.tableData.tables[0].rows[0].metric, "员工人数");
  assert.equal(result.tableData.tables[0].rows[0].value, "36");
  assert.equal(result.tableData.tables[0].rows[0].unit, "人");
  assert.equal(result.tableData.tables[0].rows[1].value, "100%");
});

test("支持多张表和转义竖线，普通正文中的竖线不被误删", () => {
  const source = [
    "风险等级采用高 | 中 | 低三级，不属于表格。",
    "### 能源数据表",
    "能源类型 | 用量 | 单位",
    "--- | ---: | ---",
    "外购电力 | 12.6 | 兆瓦时",
    "### 管理责任表",
    "环节 | 责任主体 | 记录",
    "--- | --- | ---",
    "项目复核 | 经营负责人 | 月度台账\\|异常清单",
  ].join("\n");

  const result = splitGeneratedDraftStructure(source, { itemId: "energy" });

  assert.equal(result.tableCount, 2);
  assert.equal(result.content, "风险等级采用高 | 中 | 低三级，不属于表格。");
  assert.equal(result.tableData.tables[0].name, "能源数据表");
  assert.equal(result.tableData.tables[1].rows[0].column_3, "月度台账|异常清单");
});

test("没有有效分隔行时保留原文且不创建表格", () => {
  const source = "正文包含 A | B | C 的表达，但没有 Markdown 表格分隔行。";
  const result = splitGeneratedDraftStructure(source, { itemId: "plain" });

  assert.equal(result.content, source);
  assert.equal(result.tableData, null);
  assert.equal(result.tableCount, 0);
});
