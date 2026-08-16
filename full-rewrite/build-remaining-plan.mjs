import fs from "node:fs";

const plan = JSON.parse(fs.readFileSync("hiesg-full-rewrite-plan.json", "utf8"));
const ops = plan.operations.filter((operation) => operation.pageIndex >= 12);
fs.writeFileSync("hiesg-remaining-plan.json", JSON.stringify({
  $schema: plan.$schema,
  version: 1,
  description: "全量正文重写（第二批）：第12-33页；第2-10页已完成，第11页因平台模板缺陷暂缓",
  operations: ops
}, null, 2));
console.log("remaining ops:", ops.length);
