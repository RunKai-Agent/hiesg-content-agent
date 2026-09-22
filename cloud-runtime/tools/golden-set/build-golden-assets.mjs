import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getTemplateItems, TEMPLATE_ID, TEMPLATE_VERSION } from "../../src/templates/chengjian-template.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(here, "item-catalog.json");
const checkOnly = process.argv.includes("--check");
const items = await getTemplateItems();
const uniqueIds = new Set(items.map(item => String(item.id)));
if (items.length !== 192) throw new Error(`模板披露项数量应为 192，实际为 ${items.length}`);
if (uniqueIds.size !== items.length) throw new Error("模板披露项存在重复 item_id");

const catalog = {
  catalog_version: `${TEMPLATE_ID}:${TEMPLATE_VERSION}`,
  generated_at: new Date().toISOString(),
  item_count: items.length,
  items: items.map(item => ({
    item_id: String(item.id),
    page_index: item.pageIndex,
    section: item.l1,
    subsection: item.l2,
    title: String(item.item || "").trim(),
    guidance_sha256: createHash("sha256").update(String(item.guidance || ""), "utf8").digest("hex"),
  })),
};

if (checkOnly) {
  const existing = JSON.parse(await fs.readFile(output, "utf8"));
  if (existing.item_count !== 192 || existing.items?.length !== 192) throw new Error("item-catalog.json 不是完整 192 项目录");
  for (const item of catalog.items) {
    const old = existing.items.find(candidate => candidate.item_id === item.item_id);
    if (!old || old.title !== item.title || old.guidance_sha256 !== item.guidance_sha256) throw new Error(`目录与模板不一致：item_id=${item.item_id}`);
  }
  console.log("[PASS] 192 项模板目录与当前模板一致");
} else {
  await fs.writeFile(output, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  console.log(`[PASS] 已生成 ${output}（${catalog.item_count} 项）`);
}
