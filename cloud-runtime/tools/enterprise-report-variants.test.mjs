import test from "node:test";
import assert from "node:assert/strict";

import {
  COMPANY_KEY,
  DISCLOSURE_ITEM_COUNT,
  LEGAL_NAME_STATUS,
  SOURCE_CATEGORIES,
  SOURCE_NOTE_CONTRACT,
  assertVariantFamilyInvariant,
  buildReportVariantMetadata,
  getEnterpriseProfile,
  getReportVariants,
  getSourceNoteContract,
} from "../src/service/enterprise-report-variants.mjs";

test("固定用户主体，并保留 PDF 正文名称差异为待确认", () => {
  const profile = getEnterpriseProfile();

  assert.equal(profile.company_key, COMPANY_KEY);
  assert.equal(profile.legal_name, "北京市金言玉策管理咨询有限公司");
  assert.equal(profile.pdf_name_variant, "北京金言玉策管理咨询有限公司");
  assert.equal(profile.legal_name_status, LEGAL_NAME_STATUS.PENDING_CONFIRMATION);
  assert.equal(profile.source_pdf_name, "北京金言玉策管理咨询有限公司-简介(1).pdf");
  assert.equal(profile.source_pdf_sha256, "5ba41efd9c9fded439664bd3e9083fd071312c11e48c942f8b1ec80c054c7466");
  assert.ok(profile.source_notes.length >= 8);
  assert.ok(profile.source_notes.some(note => note.source_locator.includes("#p5") && note.note.includes("CSR/ESG")));
  assert.ok(profile.source_notes.some(note => note.source_locator.includes("#p6") && note.note.includes("信息采集模板")));
  const trainingClaim = profile.source_notes.find(note => note.source_locator.includes("#p10") && note.note.includes("数百家"));
  assert.equal(trainingClaim?.verification_status, "pending_confirmation");
  assert.ok(profile.source_notes.filter(note => note.category === "enterprise_profile").every(note => ["verified", "pending_confirmation"].includes(note.verification_status)));
});

test("三种风格彼此独立，但共享同一家公司和事实集约束", () => {
  const variants = getReportVariants();
  const styleCodes = variants.map((variant) => variant.style_code);

  assert.deepEqual(styleCodes, ["compliance", "strategy", "practice"]);
  assert.equal(new Set(styleCodes).size, 3);
  assert.equal(new Set(variants.map((variant) => variant.company_key)).size, 1);
  assert.equal(new Set(variants.map((variant) => variant.source_pdf_name)).size, 1);
  assert.equal(new Set(variants.map((variant) => variant.source_pdf_sha256)).size, 1);
  assert.equal(new Set(variants.map((variant) => variant.source_fact_policy)).size, 1);
  assert.deepEqual(
    [...new Set(variants.map((variant) => variant.disclosure_item_count))],
    [DISCLOSURE_ITEM_COUNT],
  );
  assert.deepEqual(variants[0].standards, variants[1].standards);
  assert.notStrictEqual(variants[0], variants[1]);
  assert.notStrictEqual(variants[0].standards, variants[1].standards);

  variants[0].standards.push({ standard_code: "test-only" });
  assert.equal(getReportVariants()[0].standards.some((item) => item.standard_code === "test-only"), false);
});

test("来源分类完整，并为每类提供可执行的来源备注契约", () => {
  assert.deepEqual(SOURCE_CATEGORIES, [
    "enterprise_profile",
    "company_fact",
    "evidence",
    "standard_requirement",
    "peer_reference",
    "model_suggestion",
  ]);

  for (const category of SOURCE_CATEGORIES) {
    const contract = getSourceNoteContract(category);
    assert.equal(contract.category, category);
    assert.ok(Array.isArray(contract.required_fields));
    assert.ok(contract.required_fields.includes("source_locator"));
    assert.ok(contract.required_fields.includes("note"));
    assert.ok(contract.note_guidance.length > 0);
  }
  assert.deepEqual(SOURCE_NOTE_CONTRACT, getEnterpriseProfile().source_note_contract);
});

test("风格叙事不能改变共享数值、事实或标准", () => {
  const variants = getReportVariants();
  assert.doesNotThrow(() => assertVariantFamilyInvariant(variants));

  const changedCount = getReportVariants();
  changedCount[1].disclosure_item_count = 193;
  assert.throws(
    () => assertVariantFamilyInvariant(changedCount),
    /disclosure_item_count/,
  );

  const changedStandards = getReportVariants();
  changedStandards[2].standards[0].standard_name = "未经批准的标准";
  assert.throws(
    () => assertVariantFamilyInvariant(changedStandards),
    /standards/,
  );
});

test("构建报告元数据时保留共享来源备注契约", () => {
  const metadata = buildReportVariantMetadata("compliance");

  assert.equal(metadata.style_code, "compliance");
  assert.equal(metadata.company_key, COMPANY_KEY);
  assert.equal(metadata.disclosure_item_count, DISCLOSURE_ITEM_COUNT);
  assert.equal(metadata.legal_name_status, LEGAL_NAME_STATUS.PENDING_CONFIRMATION);
  assert.deepEqual(metadata.source_note_contract, SOURCE_NOTE_CONTRACT);
  assert.match(metadata.title_suggestion, /合规审慎版/);
  assert.ok(metadata.narrative_description.length > 0);
});

test("未知 style_code 被明确拒绝", () => {
  assert.throws(
    () => buildReportVariantMetadata("invented-style"),
    (error) => error?.code === "UNKNOWN_STYLE_CODE" && /invented-style/.test(error.message),
  );
  assert.throws(() => getSourceNoteContract("invented-source"), /invented-source/);
});
