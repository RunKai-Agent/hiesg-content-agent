import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getClauseCrosswalk } from "../src/templates/chengjian-template.mjs";
import { formatStandardReferences, selectStandardReferences } from "../src/service/standard-reference-policy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("一般披露项采用0至11资料包中的基础准则", async () => {
  const crosswalk = await getClauseCrosswalk();
  const selected = selectStandardReferences(crosswalk, {
    itemTitle: "报告编制原则",
    guidance: "披露报告范围、重要性和信息质量。",
  });

  assert.ok(selected.some(row => row.id === "china_mof_basic_standard_trial_2024"));
  assert.ok(selected.some(row => row.id === "ifrs_s1"));
});

test("标准来源落在0至11资料目录且不会把企业样本当标准", async () => {
  const raw = await fs.readFile(path.resolve(here, "../runtime-fixtures/document-registry-screened.jsonl"), "utf8");
  const registry = new Map(raw.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line)).map(row => [row.record_id, row]));
  const crosswalk = await getClauseCrosswalk();

  for (const standard of crosswalk.standard_registry) {
    const record = registry.get(standard.source_record_id);
    assert.ok(record, `缺少标准来源登记：${standard.source_record_id}`);
    assert.match(record.source_category, /^(?:0[1-9]|1[01])_/u);
    assert.doesNotMatch(record.source_category, /^10_企业报告样本/u);
  }
});

test("治理项优先采用证监会治理准则", async () => {
  const crosswalk = await getClauseCrosswalk();
  const selected = selectStandardReferences(crosswalk, {
    itemTitle: "可持续发展治理架构",
    guidance: "披露管理层监督、内部控制和信息披露责任。",
  });

  assert.equal(selected[0]?.id, "csrc_governance_code_2025");
});

test("社会责任项纳入国资委指引作为条件性参考", async () => {
  const crosswalk = await getClauseCrosswalk();
  const selected = selectStandardReferences(crosswalk, {
    itemTitle: "社会责任报告编制与利益相关方沟通",
    guidance: "披露员工、客户和供应链责任。",
  });

  assert.ok(selected.some(row => row.id === "sasac_social_responsibility_guide_trial"));
});

test("气候披露项优先匹配气候准则、IFRS S2与TCFD", async () => {
  const crosswalk = await getClauseCrosswalk();
  const selected = selectStandardReferences(crosswalk, {
    itemTitle: "气候相关风险、机遇与情景分析",
    guidance: "披露温室气体排放、转型风险和气候韧性。",
  });
  const ids = selected.map(row => row.id);

  assert.ok(ids.includes("china_mof_climate_standard_no1_trial_2025"));
  assert.ok(ids.includes("ifrs_s2"));
  assert.ok(ids.includes("tcfd_2017_recommendations"));
  assert.match(formatStandardReferences(selected), /适用边界/u);
});
