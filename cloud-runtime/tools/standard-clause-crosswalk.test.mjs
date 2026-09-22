import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getClauseCrosswalk, getTemplateItems } from "../src/templates/chengjian-template.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSET_PATH = path.join(HERE, "../src/templates/generation-templates/esg-clause-crosswalk.json");
const MAINLINE_ASSET_PATHS = [
  path.join(HERE, "../runtime-fixtures/esg-clause-crosswalk.json"),
  path.join(HERE, "../tasks/mainline-20260831/template/esg-clause-crosswalk.json"),
  path.join(HERE, "../../tasks/mainline-20260831/template/esg-clause-crosswalk.json"),
];
const REQUIRED_STANDARD_IDS = [
  "china_mof_basic_standard_trial_2024",
  "china_mof_basic_application_guide_2025",
  "china_mof_climate_standard_no1_trial_2025",
  "csrc_governance_code_2025",
  "sasac_social_responsibility_guide_trial",
  "tcfd_2017_recommendations",
  "ifrs_s1",
  "ifrs_s2",
  "gri_standards",
  "sasb_sics",
  "sse_guideline_14",
  "szse_guideline_17",
  "bse_guideline_11",
];
const REQUIRED_PRIORITIES = [
  "company_verified",
  "company_pending",
  "peer_industry",
  "adjacent_industry",
  "standard_requirement",
  "model_suggested",
];

test("ESG 条款对照资产满足 179→192 静态契约", async () => {
  const raw = await fs.readFile(ASSET_PATH, "utf8");
  const asset = JSON.parse(raw);
  let mainlineRaw;
  let lastError;
  for (const candidate of MAINLINE_ASSET_PATHS) {
    try { mainlineRaw = await fs.readFile(candidate, "utf8"); break; } catch (error) { lastError = error; }
  }
  if (!mainlineRaw) throw lastError;
  const mainline = JSON.parse(mainlineRaw);

  assert.equal(asset.schema_version, "esg-clause-crosswalk-v1");
  assert.equal(asset.template_source.count, 179);
  assert.equal(asset.target_requirement.count, 192);
  assert.equal(asset.difference_count, 13);
  assert.equal(asset.difference_items.length, asset.difference_count);
  assert.equal(asset.full_item_contract.runtime_item_count, 192);
  assert.deepEqual(asset.full_item_contract.runtime_id_range, [0, 191]);
  assert.deepEqual(asset.full_item_contract.base_runtime_id_range, [0, 178]);
  assert.deepEqual(asset.full_item_contract.difference_runtime_id_range, [179, 191]);
  assert.equal(mainline.schema_version, asset.schema_version);
  assert.equal(mainline.template_source.count, asset.template_source.count);
  assert.equal(mainline.target_requirement.count, asset.target_requirement.count);
  assert.equal(mainline.difference_count, asset.difference_count);
  assert.equal(mainline.full_item_contract.runtime_item_count, asset.full_item_contract.runtime_item_count);
  assert.deepEqual(mainline.full_item_contract.runtime_id_range, asset.full_item_contract.runtime_id_range);
  assert.deepEqual(mainline.full_item_contract.base_runtime_id_range, asset.full_item_contract.base_runtime_id_range);
  assert.deepEqual(mainline.full_item_contract.difference_runtime_id_range, asset.full_item_contract.difference_runtime_id_range);
  assert.equal(mainline.full_item_contract.mapping_resolution, asset.full_item_contract.mapping_resolution);
  assert.deepEqual(mainline.difference_items.map(item => item.target_item_no), asset.difference_items.map(item => item.target_item_no));
  assert.deepEqual(mainline.standard_registry_ids, REQUIRED_STANDARD_IDS);
  assert.equal(mainline.reference_completion_policy.source_sample_count, 211);
  assert.equal(mainline.reference_completion_policy.source_preservation, "never_delete_original_samples");

  const runtimeIds = asset.difference_items.map(item => item.runtime_id);
  const targetNumbers = asset.difference_items.map(item => item.target_item_no);
  assert.deepEqual(runtimeIds, Array.from({ length: 13 }, (_, index) => index + 179));
  assert.deepEqual(targetNumbers, Array.from({ length: 13 }, (_, index) => index + 180));
  assert.equal(new Set(runtimeIds).size, 13);
  assert.equal(new Set(targetNumbers).size, 13);

  for (const item of asset.difference_items) {
    assert.ok(item.title, `差异项 ${item.target_item_no} 缺少标题`);
    assert.equal(item.status, "pending_review");
    assert.ok(Array.isArray(item.standard_binding_ids) && item.standard_binding_ids.length > 0, `${item.title} 缺少标准绑定`);
    assert.ok(Array.isArray(item.binding_dimensions) && item.binding_dimensions.length > 0, `${item.title} 缺少绑定维度`);
    assert.equal(item.clause_mapping_status, "standard_level_pending_clause_review");
  }

  const standardIds = asset.standard_registry.map(standard => standard.id);
  for (const id of REQUIRED_STANDARD_IDS) assert.ok(standardIds.includes(id), `缺少重点标准 ${id}`);
  assert.equal(new Set(standardIds).size, standardIds.length, "标准注册表 ID 不得重复");
  for (const standard of asset.standard_registry) {
    assert.ok(standard.name && standard.source_ref, `标准 ${standard.id} 缺少名称或来源引用`);
    assert.ok(["current_authority", "transition_reference", "metadata_only", "license_review"].includes(standard.status), `标准 ${standard.id} 状态不受控`);
    assert.ok(["mandatory", "authority", "transition", "methodology"].includes(standard.priority), `标准 ${standard.id} 优先级不受控`);
    assert.ok(Object.hasOwn(standard, "published_date"), `标准 ${standard.id} 缺少发布日期字段`);
    assert.ok(Object.hasOwn(standard, "effective_date"), `标准 ${standard.id} 缺少实施日期字段`);
    assert.ok(standard.applicability_status, `标准 ${standard.id} 缺少适用状态`);
  }

  const basic = asset.standard_registry.find(standard => standard.id === "china_mof_basic_standard_trial_2024");
  assert.equal(basic.document_no, "财会〔2024〕17号");
  assert.equal(basic.published_date, "2024-11-20");
  assert.equal(basic.effective_date, null);
  assert.equal(basic.applicability_status, "voluntary_until_scope_defined");
  assert.equal(basic.article_count, 31);
  assert.deepEqual(basic.core_elements, ["治理", "战略", "风险和机遇管理", "指标和目标"]);

  const climate = asset.standard_registry.find(standard => standard.id === "china_mof_climate_standard_no1_trial_2025");
  assert.equal(climate.document_no, "财会〔2025〕34号");
  assert.equal(climate.published_date, "2025-12-19");
  assert.equal(climate.effective_date, null);
  assert.equal(climate.applicability_status, "voluntary_until_scope_defined");
  assert.equal(climate.article_count, 47);
  assert.ok(climate.known_clause_refs.includes(41));

  const bse = asset.standard_registry.find(standard => standard.id === "bse_guideline_11");
  assert.equal(bse.document_no, "北证公告〔2025〕21号");
  assert.equal(bse.published_date, "2025-04-25");
  assert.equal(bse.effective_date, "2025-04-25");
  assert.equal(bse.applicability_status, "voluntary_disclosure_for_bse_listed_companies");

  const policy = asset.reference_completion_policy;
  assert.equal(policy.source_sample_count, 211);
  assert.equal(policy.task_type, "reference_completion");
  assert.equal(policy.source_preservation, "never_delete_original_samples");
  assert.deepEqual(policy.priority.map(entry => entry.id), REQUIRED_PRIORITIES);
  assert.equal(policy.route, "peer_industry -> adjacent_industry -> standard_requirement -> model_suggested");
  assert.ok(policy.non_fact_use_rules.every(rule => rule.never_promote_to_company_fact === true));

  const loaded = await getClauseCrosswalk();
  assert.deepEqual(loaded, asset, "生成链路读取的资产应与磁盘资产一致");

  const runtimeItems = await getTemplateItems();
  assert.equal(runtimeItems.length, asset.full_item_contract.runtime_item_count, "运行模板必须提供完整 192 项目录");
  assert.deepEqual(runtimeItems.map(row => Number(row.id)), Array.from({ length: 192 }, (_, index) => index), "运行模板 ID 必须连续且唯一");
  const differencesById = new Map(asset.difference_items.map(row => [Number(row.runtime_id), row]));
  for (const row of runtimeItems) {
    for (const field of asset.full_item_contract.required_runtime_fields) assert.ok(Object.hasOwn(row, field), `运行模板 ${row.id} 缺少字段 ${field}`);
    if (Number(row.id) >= asset.template_source.count) {
      const mapping = differencesById.get(Number(row.id));
      assert.ok(mapping, `运行模板新增项 ${row.id} 缺少差异映射`);
      assert.equal(row.item, mapping.title, `运行模板 ${row.id} 与差异映射标题不一致`);
    }
  }
});
