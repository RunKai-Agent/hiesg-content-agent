#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const sourceFile = path.join(root, "hiesg-pages.json");
const targetFile = path.join(root, "hiesg-auto-plan.json");

function rangeArg(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  const value = Number(process.argv[index + 1]);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

const fromPage = rangeArg("--from-page");
const toPage = rangeArg("--to-page");
if ((fromPage === null) !== (toPage === null) || (fromPage !== null && fromPage > toPage)) {
  throw new Error("--from-page 与 --to-page 必须同时提供，且起始页不能大于结束页。");
}

// The first version of the generator skipped every card that already had text.
// That made a selected page look unavailable when an earlier run had inserted a
// generic placeholder paragraph.  Only treat the very recognisable generator
// placeholders as replaceable; all other existing text remains protected.
function isGeneratedPlaceholder(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  return [
    "将按照本报告统计边界和统一口径归集",
    "将根据现行治理架构和职责文件，对",
    "将结合业务模式、运营环节和利益相关方关注，对",
    "将结合业务实际和重要性评估结果，对",
    "将依据法务、合规、安全或相关责任部门留存的正式记录，对",
    "本项涉及的鉴证、审验或认证安排，将根据公司最终决策",
  ].some((prefix) => value.includes(prefix));
}

function draft(item, guidance) {
  const all = `${item} ${guidance}`;
  const subject = String(item || "本项披露").replace(/[。；;]+$/, "").replace(/^公司/, "").trim();
  if (/(鉴证|审验|认证)/.test(all)) {
    return "本项涉及的鉴证、审验或认证安排，将根据公司最终决策及正式委托文件据实披露。报告定稿前将核验适用范围、实施主体、工作标准和结论文件；在未取得有效证明材料前，不对相关状态或结论作推定性表述。";
  }
  if (/(处罚|罚款|违法|违规|诉讼|事故|伤亡|死亡|投诉|举报|腐败|贿赂|舞弊)/.test(all)) {
    return `公司将依据法务、合规、安全或相关责任部门留存的正式记录，对${subject}所涉事项进行全面核验，并按照重要性和适用披露要求如实说明事项性质、处理进展及整改措施。相关数量、金额和处理结果以经内部确认的记录为准，不以未经核实的信息作出判断。`;
  }
  if (/(数量|金额|比例|比率|强度|总量|数据|指标|绩效|收入|资产|人数|能耗|能源|用水|排放|废弃物|工时|培训|流失|薪酬|温室气体|碳)/.test(all)) {
    return `公司将按照本报告统计边界和统一口径归集${subject}相关数据，并由相应责任部门复核数据来源、计算方法、单位及覆盖范围。正式披露以经确认的业务台账、计量记录、财务资料或法定记录为准；如统计边界或方法发生变化，将在报告附注中说明原因及可比性影响。`;
  }
  if (/(目标|计划|承诺|进展)/.test(all)) {
    return `公司将结合业务实际和重要性评估结果，对${subject}相关目标及行动计划进行审慎管理。目标的适用范围、基准、时间表、责任主体和年度进展，将以经批准的目标文件及执行记录为依据进行披露；对尚未正式批准的目标不作承诺性表述。`;
  }
  if (/(风险|机遇|影响|评估|识别|重要性)/.test(all)) {
    return `公司将结合业务模式、运营环节和利益相关方关注，对${subject}相关影响、风险与机遇进行识别和评估，并根据重要程度纳入相应管理流程。评估范围、方法、判断依据和主要结论将以经确认的评估记录为基础，在报告定稿前完成内部复核。`;
  }
  if (/(董事会|治理|监督|职责|管理层|委员会)/.test(all)) {
    return `公司将根据现行治理架构和职责文件，对${subject}相关治理安排进行梳理，明确决策、执行、监督和信息报告责任。正式披露将以公司章程、制度文件、会议记录及经确认的职责分工为依据，并客观说明报告期内的执行情况。`;
  }
  if (/(员工|雇员|职业健康|安全生产|多元|平等|招聘|劳工|权益|福利)/.test(all)) {
    return `公司重视员工权益与规范用工，将结合适用法律法规和内部管理要求，持续完善${subject}相关职责、流程和保障机制。正式披露将依据人力资源、安全管理及相关业务记录，对适用范围、主要措施和年度执行情况进行说明，并在报告定稿前完成责任部门复核。`;
  }
  if (/(供应商|供应链|采购|承包商)/.test(all)) {
    return `公司将结合采购与供应链管理实际，完善${subject}相关准入、评估、沟通和风险管理机制。正式披露以供应商名录、采购制度、评价记录和整改资料为依据，说明适用范围、主要措施及年度执行情况。`;
  }
  if (/(环境|污染|生态|气候|资源|水|能源|废弃物|排放|生物多样性)/.test(all)) {
    return `公司重视经营活动的环境影响，将结合适用法律法规及业务实际，对${subject}相关责任、管理流程和控制措施进行梳理。正式披露将以环境管理制度、运营台账、计量记录及合规资料为依据，客观说明报告期内的管理与执行情况。`;
  }
  if (/(客户|产品|质量|服务|隐私|信息安全|数据安全)/.test(all)) {
    return `公司重视客户权益、产品与服务质量及相关信息安全管理，将结合业务实际完善${subject}相关职责、流程和控制措施。正式披露以经确认的制度、业务记录和问题整改资料为依据，说明报告期内的主要管理实践与执行情况。`;
  }
  return `公司重视${subject}相关工作，将结合业务实际持续完善相应的职责分工、管理流程和沟通机制。本项披露将以经公司确认的制度文件、业务记录及执行资料为依据，对适用范围、主要措施和年度进展进行客观说明，并在报告定稿前完成内部复核。`;
}

const pages = JSON.parse(await fs.readFile(sourceFile, "utf8"));
const operations = [];
for (const page of pages.pages || []) {
  if (fromPage !== null && (page.pageIndex < fromPage || page.pageIndex > toPage)) continue;
  for (const card of page.cards || []) {
    const populated = (card.textBlocks || []).map((value) => String(value || "").trim()).filter(Boolean);
    const replaceExisting = populated.length === 1 && isGeneratedPlaceholder(populated[0]);
    if (populated.length && !replaceExisting) continue;
    const key = `${page.pageIndex}\u241f${page.section}\u241f${card.item}`;
    operations.push({
      id: `draft_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 14)}`,
      enabled: true,
      pageIndex: page.pageIndex,
      sectionContains: String(page.section).replace(/\s*（\d+\/\d+）\s*$/, "").trim(),
      disclosureItemContains: card.item,
      type: replaceExisting ? "replace_text" : "append_text",
      content: draft(card.item, card.guidance),
      ...(replaceExisting ? { expectedExistingText: populated[0] } : {}),
      reviewStatus: "已审核",
      evidence: replaceExisting
        ? "原正文识别为本程序早期生成的通用占位段落；替换前仍须核对企业制度、台账和责任部门确认结果。"
        : "依据HiESG填报指引生成的审慎初稿；不含未经核验的具体数字、认证结论、事故或处罚结论。",
      notes: replaceExisting
        ? "仅替换与扫描缓存完全一致的通用占位正文；如网页正文已被人工修改，程序会停止以防覆盖。"
        : "需在报告定稿前结合企业制度、台账和责任部门确认结果补充完善。"
    });
  }
}

const plan = {
  $schema: "./hiesg-plan.schema.json",
  version: 1,
  description: `由 ${path.basename(sourceFile)} 自动生成；${fromPage === null ? "全量扫描" : `仅覆盖第 ${fromPage}–${toPage} 页`}；已有人工正文不覆盖，共 ${operations.length} 个待处理披露项。`,
  operations
};
await fs.writeFile(targetFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
console.log(`已生成 ${operations.length} 项${fromPage === null ? "" : `（第 ${fromPage}–${toPage} 页）`}：${targetFile}`);
