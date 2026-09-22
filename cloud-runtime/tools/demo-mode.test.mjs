import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const appUrl = new URL("../outputs/app.js", import.meta.url);
const quickUrl = new URL("../outputs/ux-v5.js", import.meta.url);
const uploadUrl = new URL("../outputs/ux-v6.js", import.meta.url);
const demoFileUrl = new URL("../outputs/chengjian-esg-demo-company-profile.docx", import.meta.url);

test("快速演示限定六个代表性披露项并保留独立报告", async () => {
  const source = await readFile(appUrl, "utf8");
  assert.match(source, /DEMO_ITEM_IDS = new Set\(\["0", "1", "7", "22", "108", "126"\]\)/);
  assert.match(source, /data-workspace-mode="demo"/);
  assert.match(source, /快速演示 ESG 报告/);
  assert.match(source, /生成 6 项内容/);
  assert.match(source, /chengjianGetActiveItems/);
});

test("快速填写和上传入口读取演示披露项范围", async () => {
  const quickSource = await readFile(quickUrl, "utf8");
  const uploadSource = await readFile(uploadUrl, "utf8");
  assert.match(quickSource, /window\.chengjianGetActiveItems/);
  assert.match(uploadSource, /chengjian:demo-upload/);
  assert.match(uploadSource, /enterpriseFileInput/);
});

test("演示企业资料可直接从网站下载", async () => {
  await access(demoFileUrl);
  const source = await readFile(appUrl, "utf8");
  assert.match(source, /\/chengjian-esg-demo-company-profile\.docx/);
});
