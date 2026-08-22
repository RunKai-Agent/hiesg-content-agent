#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, "outputs");
const data = JSON.parse(await fs.readFile(path.join(ROOT, "hiesg-card-templates.json"), "utf8"));
const sections = [
  [2,"报告编制说明","公司信息","#5B8DEF"],[3,"议题重要性评估","双重重要性分析","#EF9F36"],[4,"议题重要性评估","尽职调查","#EF9F36"],[5,"议题重要性评估","利益相关方沟通","#EF9F36"],[6,"议题重要性评估","议题重要性分析结论","#EF9F36"],[7,"公司ESG治理安排","ESG治理架构","#D76889"],[8,"环境维度议题","环境合规管理","#3F9E8A"],[9,"环境维度议题","能源利用","#3F9E8A"],[10,"环境维度议题","水资源利用","#3F9E8A"],[11,"环境维度议题","污染物排放","#3F9E8A"],[12,"环境维度议题","废弃物处理","#3F9E8A"],[13,"环境维度议题","应对气候变化","#3F9E8A"],[14,"环境维度议题","循环经济","#3F9E8A"],[15,"环境维度议题","生态系统和生物多样性保护","#3F9E8A"],[16,"社会维度议题","员工雇佣与权益","#9368C9"],[17,"社会维度议题","职业健康与安全","#9368C9"],[18,"社会维度议题","员工培训与发展","#9368C9"],[19,"社会维度议题","创新驱动","#9368C9"],[20,"社会维度议题","科技伦理","#9368C9"],[21,"社会维度议题","产品和服务安全","#9368C9"],[22,"社会维度议题","数据安全与客户隐私","#9368C9"],[23,"社会维度议题","供应链安全","#9368C9"],[24,"社会维度议题","平等对待中小企业","#9368C9"],[25,"社会维度议题","乡村振兴","#9368C9"],[26,"社会维度议题","社会贡献","#9368C9"],[27,"可持续发展治理","反商业贿赂及反贪污","#9A795D"],[28,"可持续发展治理","反不正当竞争","#9A795D"],[29,"ESG数据表和附注","ESG数据表","#63768B"]
].map(([page,l1,l2,color]) => ({ page,l1,l2,color }));
const lookup = new Map(sections.map(row => [row.page, row]));
const items = data.cards.filter(card => lookup.has(card.pageIndex)).map((card, index) => ({
  id: String(index), pageIndex: card.pageIndex, item: card.item, guidance: card.guidance,
  templates: card.templates || [], ...lookup.get(card.pageIndex)
}));
const normalizedItems = items.map(item => ({
  ...item,
  templates: item.templates.map(template => ({
    ...template,
    source: String(template.source || "澄见 ESG 通用模板参考").replace(/HiESG/gi, "澄见 ESG"),
    text: String(template.text || template.note || "").replace(/HiESG/gi, "澄见 ESG"),
  })),
}));
const serialized = JSON.stringify(normalizedItems).replace(/</g, "\\u003c");
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>澄见 ESG · 智能填报工作台</title><meta name="description" content="澄见 ESG 智能填报工作台，支持 AI 草稿、审核与安全填报。"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/ui-fixes.css"><link rel="stylesheet" href="/ai-modes.css"></head>
<body><div id="app"></div><script>window.CHENGJIAN_ITEMS=${serialized};</script><script src="/app.js" defer></script><script src="/ai-modes.js" defer></script></body></html>`;
await fs.mkdir(OUT, { recursive: true });
await fs.writeFile(path.join(OUT, "esg-report-static-view.html"), html);
console.log(`Generated ${items.length} filing items.`);
