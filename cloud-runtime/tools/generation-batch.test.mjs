import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  DEFAULT_GENERATION_BATCH_SIZE,
  DEFAULT_GENERATION_CONCURRENCY,
  runGenerationBatch,
  splitGenerationBatches,
} from "../src/service/generation-batch.mjs";

test("披露项按最多10项分组并保持原顺序", () => {
  const items = Array.from({ length: 23 }, (_, index) => ({ id: index + 1 }));
  const batches = splitGenerationBatches(items);

  assert.equal(DEFAULT_GENERATION_BATCH_SIZE, 10);
  assert.deepEqual(batches.map(batch => batch.length), [10, 10, 3]);
  assert.deepEqual(batches.flat().map(item => item.id), items.map(item => item.id));
});

test("批次内有限并发，单项失败不阻塞其他披露项", async () => {
  const active = { value: 0, peak: 0 };
  const settled = [];
  const items = Array.from({ length: 9 }, (_, index) => index + 1);
  const result = await runGenerationBatch(items, async item => {
    active.value += 1;
    active.peak = Math.max(active.peak, active.value);
    await new Promise(resolve => setTimeout(resolve, item === 3 ? 3 : 1));
    active.value -= 1;
    if (item === 3) throw new Error("模拟单项失败");
    return `ok-${item}`;
  }, { concurrency: 3, onSettled: row => settled.push(row.index) });

  assert.equal(DEFAULT_GENERATION_CONCURRENCY, 6);
  assert.ok(active.peak <= 3);
  assert.equal(result.stopped, false);
  assert.equal(result.results.filter(row => row.status === "fulfilled").length, 8);
  assert.equal(result.results.filter(row => row.status === "rejected").length, 1);
  assert.equal(settled.length, 9);
});

test("停止信号只返回已开始或已完成的结果，并标记批次已停止", async () => {
  const controller = new AbortController();
  const resultPromise = runGenerationBatch([1, 2, 3, 4, 5], async item => {
    await new Promise(resolve => setTimeout(resolve, 12));
    return item;
  }, { concurrency: 2, signal: controller.signal });
  setTimeout(() => controller.abort(), 2);
  const result = await resultPromise;

  assert.equal(result.stopped, true);
  assert.ok(result.results.length <= 2);
});

test("快速填报页面使用分组并发，并把质量约束传给每一项", async () => {
  const source = await readFile(new URL("../outputs/ux-v5.js", import.meta.url), "utf8");

  assert.match(source, /GENERATION_BATCH_SIZE\s*=\s*10/);
  assert.match(source, /GENERATION_CONCURRENCY\s*=\s*6/);
  assert.match(source, /splitGenerationBatches\(todo\)/);
  assert.match(source, /runGenerationWorkers\(batch/);
  assert.match(source, /Promise\.all\(Array\.from\(\{ length: Math\.min\(concurrency, source\.length\)/);
  assert.match(source, /不得使用“暂未、尚未、待补充、待核实、正在完善”替代作答/);
  assert.match(source, /不得出现同行企业名称、标准名称、来源码、训练过程或生成说明/);
  assert.match(source, /generated\.draft\?\.validationStatus/);
  assert.match(source, /质量检查提示，已照常保存/);
  assert.doesNotMatch(source, /按模板快速填写参考稿/);
  assert.match(source, /每项单独调用轻量模型生成/);
  assert.match(source, /每组最多10项、每组6项并行调用轻量模型/);
  assert.match(source, /QUICK_REVEAL_CHARS_PER_SECOND\s*=\s*1000/);
  assert.match(source, /quickRevealTasks\.push\(queueQuickReveal/);
  assert.match(source, /qf-log-link/);
  assert.match(source, /tone, row\.value\.item/);
  assert.match(source, /qualityWarning/);
  assert.match(source, /质量检查提示，已照常保存/);
  assert.doesNotMatch(source, /质量门未通过，候选稿已保留在审批区/);
  assert.match(source, /已有正文默认覆盖/);
  assert.match(source, /generationProfile/);
  assert.match(source, /formal_quick_fill/);
  assert.match(source, /applyMode/);
  assert.match(source, /writeMode/);
  assert.match(source, /fallbackApplied/);
  assert.match(source, /未获得外部模型结果，已停止写入/);
  assert.match(source, /value=\"overwrite\" checked/);
  assert.match(source, /数据表已自动创建并填写/);
  assert.match(source, /Object\.entries\(row \|\| \{\}\)/);
  assert.doesNotMatch(source, /runQuickFillOneClick[\s\S]{0,400}skip\.checked\s*=\s*true/);
  assert.doesNotMatch(source, /companyProfile:\s*profile/);
});

test("开始时聚焦进度区，停止时中断请求和逐字显示队列", async () => {
  const source = await readFile(new URL("../outputs/ux-v5.js", import.meta.url), "utf8");
  const style = await readFile(new URL("../outputs/formal-filing-ui.css", import.meta.url), "utf8");

  assert.match(source, /updateProgress\(mask, 0, selected\.length, "准备生成…"/);
  assert.match(source, /showQuickProgress\(mask\);/);
  assert.match(source, /mask\.classList\.add\("qf-progress-focus"\)/);
  assert.match(style, /\.assistant-quick-panel-ready\.qf-progress-focus > \.qf-primary-action/);
  assert.match(source, /quickFillRunId \+= 1/);
  assert.match(source, /quickFillAbortController\?\.abort\(\)/);
  assert.match(source, /if \(!quickFillActive\(runId\)\) \{/);
  assert.match(source, /requireQuickFillActive\(runId\);\s*if \(generated\.skipped\)/);
  assert.match(source, /queueQuickReveal\(row\.value\.item, row\.value\.content, runId\)/);
  assert.doesNotMatch(source, /progress\.scrollIntoView\(\{ behavior: "smooth"/);
});

test("快速生成默认走逐项模型链路，不静默回退旧模板", async () => {
  const [routes, harnessSvc, app] = await Promise.all([
    readFile(new URL("../src/routes/filing.mjs", import.meta.url), "utf8"),
    readFile(new URL("../src/harness/filing-harness-service.mjs", import.meta.url), "utf8"),
    readFile(new URL("../outputs/app.js", import.meta.url), "utf8"),
  ]);
  const backend = `${routes}\n${harnessSvc}`;

  assert.match(backend, /executeFilingGeneration/);
  assert.doesNotMatch(app, /editor-foot|id="saveButton"|id="completeButton"/);
  assert.match(app, /setTimeout\(\(\) => persistCurrent\(true\), 900\)/);
  assert.doesNotMatch(app, /快速填写按模板直接写入/);
  assert.match(backend, /report\.industry_name\s*\|\|\s*report\.industry_code/);
  assert.match(backend, /companyProfile 不作为企业事实或主体依据/);
  assert.match(backend, /splitGeneratedDraftStructure\(renderedGeneratedContent/);
  assert.match(backend, /generated_table_data/);
  assert.match(backend, /INSERT INTO report_tables/);
  assert.match(backend, /generation_profile:\s*generationProfile/);
  assert.match(backend, /apply_mode:\s*applyMode/);
  assert.match(backend, /const applyMode/);
  assert.match(backend, /正式填报采用候选稿时只支持覆盖写入/);
  assert.match(backend, /revision = revision \+ 1, content = \$1/);
  assert.match(backend, /const saveAsDraft = true/);
  assert.match(backend, /batchMode \? "ready" : "adopted"/);
});
