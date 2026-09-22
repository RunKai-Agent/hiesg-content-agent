import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { getTemplateItems } from "../src/templates/chengjian-template.mjs";
import { PRIORITY_SCHEMA_VERSION, prioritizeFocusItems } from "../src/service/focus-prioritizer.mjs";

const loadJson = async relativePath => JSON.parse(await readFile(new URL(relativePath, import.meta.url), "utf8"));

test("基于 192 项模板返回默认 20 项、四维评分和五类主题覆盖", async () => {
  const [items, crosswalk, metricDictionary] = await Promise.all([
    getTemplateItems(),
    loadJson("../src/templates/generation-templates/esg-clause-crosswalk.json"),
    loadJson("../src/templates/generation-templates/esg-metric-dictionary.json"),
  ]);

  const queue = prioritizeFocusItems({ items, crosswalk, metricDictionary, rows: items });

  assert.equal(queue.schema_version, PRIORITY_SCHEMA_VERSION);
  assert.equal(queue.items.length, 20);
  assert.equal(queue.total_items, 192);
  assert.ok(new Set(queue.items.map(item => item.theme)).has("governance"));
  assert.ok(new Set(queue.items.map(item => item.theme)).has("environment_climate"));
  assert.ok(new Set(queue.items.map(item => item.theme)).has("employee_safety"));
  assert.ok(new Set(queue.items.map(item => item.theme)).has("supply_chain"));
  assert.ok(new Set(queue.items.map(item => item.theme)).has("compliance"));

  for (const entry of queue.items) {
    assert.equal(Number.isInteger(entry.score), true);
    assert.ok(entry.score >= 0 && entry.score <= 100);
    for (const dimension of ["regulatory_intensity", "materiality_business_signal", "data_risk", "current_gap"]) {
      assert.ok(entry.dimensions[dimension] >= 0 && entry.dimensions[dimension] <= 100);
      assert.match(entry.dimension_explanations[dimension], /\d+\/100/);
    }
    assert.ok(entry.explanation.length > 0);
  }
  assert.deepEqual(queue.items.map(item => item.score), [...queue.items.map(item => item.score)].sort((a, b) => b - a));
});

test("监管标准按 mandatory、authority、transition、methodology 排序并影响分数", () => {
  const queue = prioritizeFocusItems({
    items: [
      { id: "authority", item: "治理安排", theme: "governance" },
      { id: "mandatory", item: "治理安排", theme: "governance" },
      { id: "methodology", item: "治理安排", theme: "governance" },
    ],
    crosswalk: {
      standard_registry: [
        { id: "std-authority", name: "权威标准", priority: "authority", status: "current_authority" },
        { id: "std-mandatory", name: "强制规则", priority: "mandatory", status: "current_authority" },
        { id: "std-methodology", name: "方法参考", priority: "methodology", status: "license_review" },
      ],
      difference_items: [
        { runtime_id: "authority", standard_binding_ids: ["std-authority"] },
        { runtime_id: "mandatory", standard_binding_ids: ["std-mandatory"] },
        { runtime_id: "methodology", standard_binding_ids: ["std-methodology"] },
      ],
    },
    limit: 3,
  });

  assert.deepEqual(queue.items.map(item => item.item_id), ["mandatory", "authority", "methodology"]);
  assert.deepEqual(queue.items[0].standards.map(standard => standard.id), ["std-mandatory"]);
  assert.ok(queue.items[0].dimensions.regulatory_intensity > queue.items[1].dimensions.regulatory_intensity);
  assert.ok(queue.items[1].dimensions.regulatory_intensity > queue.items[2].dimensions.regulatory_intensity);
});

test("缺证据和待复核事实会升权，但输出只保留状态与缺口理由", () => {
  const queue = prioritizeFocusItems({
    items: [
      { id: "complete", item: "职业健康与安全指标", theme: "employee_safety" },
      { id: "pending", item: "职业健康与安全指标", theme: "employee_safety" },
    ],
    metricDictionary: {
      metrics: [
        { code: "safety_complete", name: "安全指标", item_ids: ["complete"], category: "occupational_health_safety", review_status: "approved" },
        { code: "safety_pending", name: "安全指标", item_ids: ["pending"], category: "occupational_health_safety", review_status: "pending_enterprise_confirmation" },
      ],
    },
    facts: [
      { id: "fact-complete", item_id: "complete", approval_status: "approved", value: "已核实企业数值" },
      { id: "fact-pending", item_id: "pending", approval_status: "pending", value: "不可直接披露的内部数值" },
    ],
    evidence: [{ id: "evidence-complete", item_id: "complete", company_fact_id: "fact-complete" }],
    limit: 2,
  });

  const complete = queue.items.find(item => item.item_id === "complete");
  const pending = queue.items.find(item => item.item_id === "pending");
  assert.ok(pending.score > complete.score);
  assert.equal(pending.fact_status, "pending_review");
  assert.equal(pending.evidence_status, "missing");
  assert.match(pending.reasons.join(" "), /待复核|证据/);
  assert.doesNotMatch(JSON.stringify(queue), /已核实企业数值|不可直接披露的内部数值/);
  assert.equal(Object.hasOwn(pending, "value"), false);
  assert.equal(Object.hasOwn(pending, "fact_value"), false);
});

test("limit 有安全边界，且相同分数保持输入顺序", () => {
  const items = [
    { id: "first", item: "同一事项", theme: "governance" },
    { id: "second", item: "同一事项", theme: "governance" },
    { id: "third", item: "同一事项", theme: "governance" },
  ];

  const base = { items, limit: 2.9 };
  const first = prioritizeFocusItems(base);
  const second = prioritizeFocusItems(base);
  assert.deepEqual(first, second);
  assert.deepEqual(first.items.map(item => item.item_id), ["first", "second"]);
  assert.deepEqual(prioritizeFocusItems({ ...base, limit: -1 }).items, []);
  assert.equal(prioritizeFocusItems({ ...base, limit: 999999 }).items.length, 3);
});

test("只有企业事实可确认时才改变状态；无事实时输出缺口和待核实理由", () => {
  const queue = prioritizeFocusItems({
    items: [{ id: "missing", item: "温室气体排放数据", theme: "environment_climate" }],
    metricDictionary: {
      metrics: [{ code: "ghg_scope1", name: "范围一排放", item_ids: ["missing"], category: "climate", review_status: "pending_enterprise_confirmation" }],
    },
    rows: [{ item_id: "missing", item_title: "温室气体排放数据" }],
    limit: 1,
  });

  const entry = queue.items[0];
  assert.equal(entry.fact_status, "missing");
  assert.equal(entry.evidence_status, "missing");
  assert.match(entry.reasons.join(" "), /缺少企业事实/);
  assert.match(entry.reasons.join(" "), /待核实/);
  assert.equal(Object.hasOwn(entry, "value"), false);
  assert.equal(Object.hasOwn(entry, "facts"), false);
  assert.equal(Object.hasOwn(entry, "enterprise_fact"), false);
});
