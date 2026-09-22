import fs from "node:fs/promises";
import { getTemplateItems, TEMPLATE_VERSION } from "../src/templates/chengjian-template.mjs";

const file = new URL("../outputs/esg-report-static-view.html", import.meta.url);
const html = await fs.readFile(file, "utf8");
const items = await getTemplateItems();
const payload = `window.CHENGJIAN_TEMPLATE_VERSION=${JSON.stringify(TEMPLATE_VERSION)};window.CHENGJIAN_ITEMS=${JSON.stringify(items)};`;
const updated = html.replace(/window\.CHENGJIAN_TEMPLATE_VERSION=.*?window\.CHENGJIAN_ITEMS=.*?;\s*<\/script>/s, `${payload}</script>`);
if (updated === html) throw new Error("没有找到静态报告数据段，未修改页面文件");
await fs.writeFile(file, updated, "utf8");
console.log(JSON.stringify({ items: items.length, rows: items.reduce((total, item) => total + (item.tableTemplate?.length || 0), 0) }));
