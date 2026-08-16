import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(process.cwd());
const tasklist = JSON.parse(fs.readFileSync(path.join(ROOT, "full-rewrite", "tasklist.json"), "utf8"));
const batches = [];
const batchesDir = path.join(ROOT, "full-rewrite", "batches-v2");
for (const file of fs.readdirSync(batchesDir).filter((f) => f.endsWith(".json")).sort()) {
  batches.push(...JSON.parse(fs.readFileSync(path.join(batchesDir, file), "utf8")));
}
const contentByKey = new Map(batches.map((entry) => [entry.key, entry.content]));

const groups = new Map();
for (const task of tasklist) {
  if (!groups.has(task.section)) groups.set(task.section, []);
  groups.get(task.section).push(task);
}

const now = new Date();
const stamp = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;

const lines = [];
lines.push("# 北京宝凯成建筑科技有限公司2026年度环境、社会和公司治理报告");
lines.push("");
lines.push("## 填报内容总档案（本地文本留档）");
lines.push("");
lines.push(`- 报告平台：HiESG 智能报告助手（www.hiesg.com）`);
lines.push(`- 留档时间：${stamp}`);
lines.push(`- 覆盖范围：33 个栏目、170 个披露项正文（v2 多样化版式：单段、多段、编号、冒号引导等混合编排，篇幅约 200–2000 字梯度分布；拟写入网站 164 项——当前为审阅稿，尚未写入，第 11 页 6 项因平台缺陷不写入，见下方说明）`);
lines.push(`- 编写依据：各披露项编写指引 + 公司营业执照经营范围；未虚构任何未经核实的量化数据、认证与奖项`);
lines.push(`- 写入工具：hiesg-content-agent.mjs（计划文件 hiesg-full-rewrite-plan.json，替换前页面已自动备份至 backups/）`);
lines.push("");
lines.push("> 特别说明（第 11 页「污染物排放」）：该栏目在平台模板中被误绑定为水资源议题的同一批披露数据——页面显示的题目与正文均与第 10 页「水资源利用」完全相同，两页数据联动（写入第 10 页后第 11 页同步变化）。为避免覆盖水资源披露，本批污染物排放正文未写入网站，完整内容保留在本档案中，可待平台修复模板后直接使用，或在平台侧重新配置污染物排放议题后再填报。");
lines.push("");
lines.push("---");
lines.push("");

let counter = 0;
for (const [section, tasks] of groups) {
  counter += 1;
  lines.push(`## ${counter}. ${section}（第 ${tasks[0].pageIndex} 页）`);
  lines.push("");
  for (const task of tasks) {
    const content = contentByKey.get(task.key);
    lines.push(`### 【${task.key}】${task.item}`);
    lines.push("");
    const skipped = task.pageIndex === 11;
    const opType = skipped ? "不写入网站（平台缺陷，详见档案开头说明）" : task.existing ? "待写入：替换原正文" : "待写入：新增正文";
    const extras = [];
    if (task.hasTable) extras.push("该披露项下已有管理表，本次仅处理正文");
    if (task.hasFlow) extras.push("该披露项下已有流程图，本次仅处理正文");
    lines.push(`*操作：${opType}${extras.length ? "；" + extras.join("；") : ""}*`);
    lines.push("");
    const bodyLines = content.split("\n").map((line) => line.trim()).filter(Boolean);
    lines.push(bodyLines.join("  \n"));
  }
}

fs.writeFileSync(path.join(ROOT, "HiESG填报内容总档案.md"), lines.join("\n"), "utf8");
console.log(`archive written: HiESG填报内容总档案.md (${lines.length} lines)`);
