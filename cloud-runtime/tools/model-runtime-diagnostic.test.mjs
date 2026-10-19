import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { getModelRuntimeStatus, loadModelConfig, testProvider } from "../src/service/model-service.mjs";

test("模型诊断只返回非敏感运行元数据并保留真实调用入口", async () => {
  const service = await readFile(new URL("../src/service/model-service.mjs", import.meta.url), "utf8");
  const routes = await readFile(new URL("../src/routes/filing.mjs", import.meta.url), "utf8");
  assert.match(service, /getModelRuntimeStatus/);
  assert.match(service, /Never expose the endpoint or key/);
  assert.match(routes, /router\.get\("\/model-status"/);
  assert.match(routes, /router\.post\("\/model-test"/);
  assert.match(routes, /testProvider\(/);
  assert.doesNotMatch(routes, /res\.json\([^\n]*apiKey/);
});

test("模型适配器会实际发出一次兼容接口请求并返回成功", async () => {
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    for await (const _chunk of request) { /* consume request body */ }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "1" } }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await loadModelConfig({ env: {
      ESG_MODEL_API_URL: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      ESG_MODEL_API_KEY: "test-only-key",
      ESG_MODEL_NAME: "test-compatible-model",
      ESG_MODEL_PROTOCOL: "chat",
      ESG_MODEL_REASONING_EFFORT: "low",
    } });
    assert.equal(await testProvider("draft"), true);
    const status = getModelRuntimeStatus();
    assert.equal(status.loaded, true);
    assert.equal(status.textModelConfigured, true);
    assert.equal(status.tasks.draft.model, "test-compatible-model");
    assert.equal(status.tasks.draft.reasoningEffort, "low");
    assert.doesNotMatch(JSON.stringify(status), /test-only-key/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("DeepSeek Flash 正文路由发送非思考 JSON 请求且不影响资料分析路由", async () => {
  let receivedBody = null;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    receivedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: '{"items":[]}' } }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await loadModelConfig({ env: {
      ESG_MODEL_API_URL: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      ESG_MODEL_API_KEY: "analysis-test-key",
      ESG_MODEL_NAME: "analysis-model",
      ESG_MODEL_PROTOCOL: "chat",
      ESG_DRAFT_API_URL: `http://127.0.0.1:${address.port}/chat/completions`,
      ESG_DRAFT_API_KEY: "draft-test-key",
      ESG_DRAFT_MODEL: "deepseek-v4-flash",
      ESG_DRAFT_PROTOCOL: "chat",
      ESG_DRAFT_THINKING_MODE: "disabled",
      ESG_DRAFT_INPUT_PRICE_PER_TOKEN: "0.000001",
      ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN: "0.000002",
    } });
    const { generate } = await import("../src/service/model-service.mjs");
    await generate("draft", [{ role: "user", content: "返回JSON" }], { responseFormat: "json_object" });
    assert.equal(receivedBody.model, "deepseek-v4-flash");
    assert.deepEqual(receivedBody.thinking, { type: "disabled" });
    assert.deepEqual(receivedBody.response_format, { type: "json_object" });
    assert.equal(receivedBody.reasoning_effort, undefined);
    const status = getModelRuntimeStatus();
    assert.equal(status.tasks.chat.model, "analysis-model");
    assert.equal(status.tasks.draft.model, "deepseek-v4-flash");
    assert.equal(status.tasks.draft.thinkingMode, "disabled");
    assert.doesNotMatch(JSON.stringify(status), /analysis-test-key|draft-test-key/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
