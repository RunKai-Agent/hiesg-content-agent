import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = file => fs.readFile(new URL(file, root), "utf8");

test("质量测试页改为逐项人工审批并保留训练审查状态", async () => {
  const server = await read("src/server/server.mjs");
  const routes = await read("src/routes/admin.mjs");
  const schema = await read("src/db/runtime-schema.mjs");
  const html = await read("outputs/quality-test-review.html");
  const script = await read("outputs/quality-test-review.js");
  const style = await read("outputs/quality-test-review.css");
  assert.match(server, /"quality-test-review\.html"/);
  assert.doesNotMatch(server, /app\.get\("\/quality-test"/);
  assert.match(routes, /router\.get\("\/quality-test"/);
  assert.match(routes, /router\.post\("\/quality-test\/:itemId\/review"/);
  assert.match(routes, /router\.post\("\/quality-test\/:itemId\/retract"/);
  assert.match(routes, /router\.use\(authMiddleware\)/);
  assert.doesNotMatch(routes, /PUBLIC_TRAINING_REVIEW/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS quality_test_reviews/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS quality_test_review_events/);
  assert.match(html, /quality-test-review\.js/);
  assert.match(script, /候选正文/);
  assert.match(script, /标准核查提示/);
  assert.match(script, /data-review="approved"/);
  assert.match(script, /data-review="rejected"/);
  assert.match(script, /data-review="not_applicable"/);
  assert.match(script, /data-retract/);
  assert.match(script, /快捷处理理由/);
  assert.match(script, /reviewNote/);
  assert.match(script, /status: "pending_review"/);
  assert.match(script, /review-summary/);
  assert.match(script, /review_note/);
  assert.match(script, /usable_for_training/);
  assert.match(script, /undo-review/);
  assert.match(script, /state\.undo/);
  assert.match(script, /content_too_long/);
  assert.match(script, /meaningfulIssues/);
  assert.match(style, /review-summary/);
  assert.match(style, /undo-bar/);
  assert.match(style, /quality-strip \.chip:nth-child\(2\)/);
  assert.match(routes, /usable_for_training/);
  assert.match(style, /@media/);
});

test("质量测试审批快照保留原始企业资料、正文和标准审查上下文", async () => {
  const service = await read("src/service/quality-test-review.mjs");
  assert.match(service, /source_sha256/);
  assert.match(service, /source_file/);
  assert.match(service, /standard_audit/);
  assert.match(service, /schema_version: "quality-test-review-snapshot-v1"/);
  assert.match(service, /qualityTestItem/);
});
