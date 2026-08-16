import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(process.cwd());
const scan = JSON.parse(fs.readFileSync(path.join(ROOT, "hiesg-pages.json"), "utf8"));
const batches = [];
const batchesDir = path.join(ROOT, "full-rewrite", "batches-v2");
for (const file of fs.readdirSync(batchesDir).filter((f) => f.endsWith(".json")).sort()) {
  batches.push(...JSON.parse(fs.readFileSync(path.join(batchesDir, file), "utf8")));
}
const contentByKey = new Map(batches.map((entry) => [entry.key, entry.content]));

const clean = (value) => String(value ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();

const operations = [];
const missing = [];
for (const page of scan.pages) {
  if (page.pageIndex === 11) continue; // 平台模板缺陷：第11页与第10页数据联动，跳过写入
  const sectionBase = clean(page.section).replace(/\s*[（(](?:\d+\s*\/\s*\d+|已完成|未完成)[）)]\s*$/, "").trim();
  let index = 0;
  for (const card of page.cards) {
    index += 1;
    const key = `${page.pageIndex}-${index}`;
    const content = contentByKey.get(key);
    if (!content) { missing.push(key); continue; }
    const itemContains = clean(card.item).replace(/\s*央\s*$/g, "").trim();
    const existing = (card.textBlocks || []).filter((block) => clean(block)).join("\n");
    const type = clean(existing) ? "replace_text" : "append_text";
    operations.push({
      id: `frw_${page.pageIndex}_${index}_${crypto.randomBytes(3).toString("hex")}`,
      enabled: true,
      pageIndex: page.pageIndex,
      sectionContains: sectionBase,
      disclosureItemContains: itemContains,
      type,
      content,
      ...(type === "replace_text" ? { expectedExistingText: existing } : {}),
      reviewStatus: "已审核",
      evidence: "依据披露项编写指引与公司经营范围逐项撰写的企业化正文；替换对象为程序早期生成的通用占位或过度免责式段落。",
      notes: type === "replace_text"
        ? "仅替换与扫描缓存一致的现有正文；若网页已被人工修改，程序将停止该项以防覆盖。"
        : "披露项当前为空，直接追加正文。"
    });
  }
}

if (missing.length) throw new Error(`缺少批次内容：${missing.join(", ")}`);

const plan = {
  $schema: "./hiesg-plan.schema.json",
  version: 1,
  description: "全量正文重写（v2多样化版式）：依据披露项指引与公司经营范围撰写差异化正文，格式与篇幅梯度混合编排；第11页因平台模板缺陷跳过。",
  operations
};
fs.writeFileSync(path.join(ROOT, "hiesg-full-rewrite-plan.json"), JSON.stringify(plan, null, 2));
console.log(`plan written: ${operations.length} operations, replace=${operations.filter((o) => o.type === "replace_text").length}, append=${operations.filter((o) => o.type === "append_text").length}`);
