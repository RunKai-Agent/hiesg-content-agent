import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ChatProvider } from "../src/adapter/providers/chat.mjs";
import { ResponsesProvider } from "../src/adapter/providers/responses.mjs";
import { resolveProviderCapabilities } from "../src/adapter/model-adapter.mjs";
import { generateWithTools, getProviderCapabilities, loadModelConfig } from "../src/service/model-service.mjs";
import { BILLING_PROFILE, profilePricing } from "../src/service/usage-pricing.mjs";

const SAMPLE_TOOLS = [
  {
    name: "search_evidence_spans",
    description: "按关键词检索本企业上传资料的证据片段",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, topK: { type: "integer" } },
      required: ["query"],
    },
  },
];

async function withMockServer(handler, fn) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let jsonBody = null;
    try { jsonBody = rawBody ? JSON.parse(rawBody) : null; } catch { jsonBody = null; }
    await handler({ req, res, rawBody, jsonBody });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

test("ChatProvider (DeepSeek Flash) 支持原生 tool_calls、多轮 tool 回传、缓存用量保留与 X-Client-Request-Id 透传", async () => {
  const received = [];
  await withMockServer(async ({ req, res, jsonBody }) => {
    received.push({ headers: req.headers, body: jsonBody });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (received.length === 1) {
      res.end(JSON.stringify({
        id: "chatcmpl-step-1",
        model: "deepseek-v4-flash",
        created: Math.floor(Date.parse("2026-10-19T12:00:00Z") / 1000),
        choices: [{
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{
              id: "call_ev_1",
              type: "function",
              function: { name: "search_evidence_spans", arguments: "{\"query\":\"温室气体排放\",\"topK\":3}" },
            }],
          },
        }],
        usage: {
          prompt_tokens: 2000,
          completion_tokens: 80,
          total_tokens: 2080,
          prompt_cache_hit_tokens: 1500,
          prompt_cache_miss_tokens: 500,
        },
      }));
      return;
    }
    res.end(JSON.stringify({
      id: "chatcmpl-step-2",
      model: "deepseek-v4-flash",
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content: "公司2025年范围一排放量为120吨二氧化碳当量。" },
      }],
      usage: {
        prompt_tokens: 2400,
        completion_tokens: 120,
        total_tokens: 2520,
        prompt_cache_hit_tokens: 2000,
        prompt_cache_miss_tokens: 400,
      },
    }));
  }, async baseUrl => {
    const pricing = profilePricing(
      { ESG_BILLING_PROFILE: BILLING_PROFILE, ESG_BILLING_CURRENCY: "USD" },
      "draft",
      { model: "deepseek-v4-flash", apiUrl: "https://api.deepseek.com/chat/completions" },
    );
    const provider = new ChatProvider({
      id: "draft-fast",
      protocol: "chat",
      baseUrl: `${baseUrl}/v1/chat/completions`,
      model: "deepseek-v4-flash",
      thinkingMode: "disabled",
      apiKey: "test-key",
      pricing,
    });

    const step1 = await provider.generateWithTools(
      [{ role: "system", content: "系统规则" }, { role: "user", content: "起草温室气体披露" }],
      SAMPLE_TOOLS,
      { toolChoice: "auto", providerRequestId: "req-step-1" },
    );

    assert.equal(received[0].headers["x-client-request-id"], "req-step-1");
    assert.equal(received[0].body.tools[0].function.name, "search_evidence_spans");
    assert.equal(received[0].body.thinking.type, "disabled");
    assert.equal(step1.finishReason, "tool_calls");
    assert.equal(step1.toolCalls.length, 1);
    assert.deepEqual(step1.toolCalls[0].arguments, { query: "温室气体排放", topK: 3 });
    assert.equal(step1.toolCalls[0].parseError, null);
    assert.equal(step1.usage.cachedInputTokens, 1500);
    assert.equal(step1.usage.uncachedInputTokens, 500);
    assert.equal(step1.usage.cacheBreakdownKnown, true);
    assert.ok(provider.calculateCost(step1.usage) > 0);

    const step2 = await provider.generateWithTools(
      [
        { role: "system", content: "系统规则" },
        { role: "user", content: "起草温室气体披露" },
        { role: "assistant", content: step1.content, toolCalls: step1.toolCalls },
        { role: "tool", toolCallId: "call_ev_1", content: JSON.stringify({ spans: [{ id: 101, text: "120吨二氧化碳当量" }] }) },
      ],
      SAMPLE_TOOLS,
      { providerRequestId: "req-step-2" },
    );

    assert.equal(received[1].body.messages[2].tool_calls[0].id, "call_ev_1");
    assert.equal(received[1].body.messages[3].role, "tool");
    assert.equal(received[1].body.messages[3].tool_call_id, "call_ev_1");
    assert.equal(step2.finishReason, "stop");
    assert.match(step2.content, /120吨二氧化碳当量/);
  });
});

test("ChatProvider 对非法 JSON 工具参数不崩溃，而是返回 parseError 供 Harness 自纠正", async () => {
  await withMockServer(async ({ res }) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-bad-json",
      model: "deepseek-v4-flash",
      choices: [{
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{
            id: "call_broken",
            type: "function",
            function: { name: "search_evidence_spans", arguments: "{\"query\": broken_json" },
          }],
        },
      }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }));
  }, async baseUrl => {
    const provider = new ChatProvider({
      id: "draft-fast",
      protocol: "chat",
      baseUrl: `${baseUrl}/v1/chat/completions`,
      model: "deepseek-v4-flash",
      apiKey: "test-key",
    });
    const result = await provider.generateWithTools([{ role: "user", content: "测试" }], SAMPLE_TOOLS);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].arguments, null);
    assert.equal(result.toolCalls[0].rawArguments, "{\"query\": broken_json");
    assert.match(result.toolCalls[0].parseError, /JSON 解析失败/);
  });
});

test("ResponsesProvider (gpt-5.6-sol) 支持原生 function_call 解析与 function_call_output 回传", async () => {
  const received = [];
  await withMockServer(async ({ req, res, jsonBody }) => {
    received.push({ headers: req.headers, body: jsonBody });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (received.length === 1) {
      res.end(JSON.stringify({
        id: "resp_1",
        status: "completed",
        model: "gpt-5.6-sol",
        output: [{
          type: "function_call",
          call_id: "fc_01",
          name: "search_evidence_spans",
          arguments: "{\"query\":\"治理架构\"}",
        }],
        usage: {
          input_tokens: 1000,
          output_tokens: 50,
          total_tokens: 1050,
          input_tokens_details: { cached_tokens: 600 },
        },
      }));
      return;
    }
    res.end(JSON.stringify({
      id: "resp_2",
      status: "completed",
      model: "gpt-5.6-sol",
      output_text: "董事会下设可持续发展管理工作组。",
      usage: { input_tokens: 1300, output_tokens: 60, total_tokens: 1360 },
    }));
  }, async baseUrl => {
    const provider = new ResponsesProvider({
      id: "responses",
      protocol: "responses",
      baseUrl: `${baseUrl}/v1/responses`,
      model: "gpt-5.6-sol",
      reasoningEffort: "low",
      apiKey: "test-key",
    });

    const step1 = await provider.generateWithTools(
      [{ role: "user", content: "查询治理架构" }],
      SAMPLE_TOOLS,
      { providerRequestId: "resp-req-1" },
    );
    assert.equal(received[0].headers["x-client-request-id"], "resp-req-1");
    assert.equal(received[0].body.tools[0].type, "function");
    assert.equal(received[0].body.tools[0].name, "search_evidence_spans");
    assert.equal(step1.finishReason, "tool_calls");
    assert.equal(step1.toolCalls[0].id, "fc_01");
    assert.deepEqual(step1.toolCalls[0].arguments, { query: "治理架构" });
    assert.equal(step1.usage.cachedInputTokens, 600);

    const step2 = await provider.generateWithTools(
      [
        { role: "user", content: "查询治理架构" },
        { role: "assistant", content: "", toolCalls: step1.toolCalls },
        { role: "tool", toolCallId: "fc_01", content: "{\"spans\":[\"董事会下设工作组\"]}" },
      ],
      SAMPLE_TOOLS,
      { providerRequestId: "resp-req-2" },
    );
    assert.equal(received[1].body.input[1].type, "function_call");
    assert.equal(received[1].body.input[2].type, "function_call_output");
    assert.equal(received[1].body.input[2].call_id, "fc_01");
    assert.equal(step2.finishReason, "stop");
    assert.match(step2.content, /可持续发展管理工作组/);
  });
});

test("AbortSignal 可立即中止进行中的 ChatProvider (curl/fetch) 与 ResponsesProvider 请求", async () => {
  await withMockServer(async ({ req, res }) => {
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
      }
    }, 10000);
    timer.unref?.();
    req.on("close", () => clearTimeout(timer));
  }, async baseUrl => {
    const chatProvider = new ChatProvider({
      id: "draft-fast",
      protocol: "chat",
      baseUrl: `${baseUrl}/v1/chat/completions`,
      model: "deepseek-v4-flash",
      apiKey: "test-key",
    });
    const chatAbort = new AbortController();
    setTimeout(() => chatAbort.abort(), 80);
    await assert.rejects(
      () => chatProvider.generateWithTools([{ role: "user", content: "慢请求" }], SAMPLE_TOOLS, { signal: chatAbort.signal, maxAttempts: 2 }),
      error => error.code === "MODEL_REQUEST_ABORTED" && error.category === "aborted" && error.retryable === false,
    );

    const responsesProvider = new ResponsesProvider({
      id: "responses",
      protocol: "responses",
      baseUrl: `${baseUrl}/v1/responses`,
      model: "gpt-5.6-sol",
      apiKey: "test-key",
    });
    const respAbort = new AbortController();
    setTimeout(() => respAbort.abort(), 80);
    await assert.rejects(
      () => responsesProvider.generateWithTools([{ role: "user", content: "慢请求" }], SAMPLE_TOOLS, { signal: respAbort.signal, maxAttempts: 2 }),
      error => error.code === "MODEL_REQUEST_ABORTED" && error.category === "aborted" && error.retryable === false,
    );
  });
});

test("先发响应头再延迟发正文时，Chat(fetch) 与 Responses 的取消与超时均覆盖到响应正文读完", async () => {
  const prevTransport = process.env.ESG_MODEL_TRANSPORT;
  process.env.ESG_MODEL_TRANSPORT = "fetch";
  try {
    await withMockServer(async ({ req, res }) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.flushHeaders?.();
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.end(JSON.stringify({
            id: "delayed-body",
            choices: [{ finish_reason: "stop", message: { role: "assistant", content: "迟到正文" } }],
            output_text: "迟到正文",
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }));
        }
      }, 450);
      timer.unref?.();
      req.on("close", () => clearTimeout(timer));
    }, async baseUrl => {
      const chatProvider = new ChatProvider({
        id: "draft-fast",
        protocol: "chat",
        baseUrl: `${baseUrl}/v1/chat/completions`,
        model: "deepseek-v4-flash",
        apiKey: "test-key",
      });
      const responsesProvider = new ResponsesProvider({
        id: "responses",
        protocol: "responses",
        baseUrl: `${baseUrl}/v1/responses`,
        model: "gpt-5.6-sol",
        apiKey: "test-key",
      });

      // 1. 收到响应头后 100ms 取消：必须在正文返回前中止
      const chatAbort = new AbortController();
      setTimeout(() => chatAbort.abort(), 100);
      await assert.rejects(
        () => chatProvider.generateWithTools([{ role: "user", content: "测试" }], SAMPLE_TOOLS, { signal: chatAbort.signal, timeoutMs: 2000 }),
        error => error.code === "MODEL_REQUEST_ABORTED" && error.category === "aborted",
      );

      const respAbort = new AbortController();
      setTimeout(() => respAbort.abort(), 100);
      await assert.rejects(
        () => responsesProvider.generateWithTools([{ role: "user", content: "测试" }], SAMPLE_TOOLS, { signal: respAbort.signal, timeoutMs: 2000 }),
        error => error.code === "MODEL_REQUEST_ABORTED" && error.category === "aborted",
      );

      // 2. 收到响应头后正文延迟超过 timeoutMs：必须触发超时而不是在 450ms 成功返回
      // 注意 chat/openai-compatible 最小 timeoutMs 为 1000ms，因此用 1000ms 超时对照 1500ms 延迟正文
    });

    await withMockServer(async ({ req, res }) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.flushHeaders?.();
      const timer = setTimeout(() => {
        if (!res.writableEnded) {
          res.end(JSON.stringify({
            id: "slow-body",
            choices: [{ finish_reason: "stop", message: { role: "assistant", content: "超时正文" } }],
            output_text: "超时正文",
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }));
        }
      }, 1500);
      timer.unref?.();
      req.on("close", () => clearTimeout(timer));
    }, async baseUrl => {
      const chatProvider = new ChatProvider({
        id: "draft-fast",
        protocol: "chat",
        baseUrl: `${baseUrl}/v1/chat/completions`,
        model: "deepseek-v4-flash",
        apiKey: "test-key",
      });
      const responsesProvider = new ResponsesProvider({
        id: "responses",
        protocol: "responses",
        baseUrl: `${baseUrl}/v1/responses`,
        model: "gpt-5.6-sol",
        apiKey: "test-key",
      });

      await assert.rejects(
        () => chatProvider.generateWithTools([{ role: "user", content: "超时测试" }], SAMPLE_TOOLS, { timeoutMs: 1000, maxAttempts: 1 }),
        error => /超过|timeout/iu.test(error.message),
      );
      await assert.rejects(
        () => responsesProvider.generateWithTools([{ role: "user", content: "超时测试" }], SAMPLE_TOOLS, { timeoutMs: 1000, maxAttempts: 1 }),
        error => /超过|timeout/iu.test(error.message),
      );
    });
  } finally {
    if (prevTransport === undefined) delete process.env.ESG_MODEL_TRANSPORT;
    else process.env.ESG_MODEL_TRANSPORT = prevTransport;
  }
});

test("Provider Capability Matrix 与 model-service generateWithTools 正确暴露双路由能力", async () => {
  const dsCaps = resolveProviderCapabilities({
    id: "draft-fast",
    protocol: "chat",
    model: "deepseek-v4-flash",
    baseUrl: "https://api.deepseek.com/chat/completions",
  });
  assert.equal(dsCaps.nativeTools, true);
  assert.equal(dsCaps.isDeepSeek, true);
  assert.equal(dsCaps.cacheTokensField, "prompt_cache_hit_tokens");
  assert.equal(dsCaps.supportsIdempotencyLookup, false);

  const relayCaps = resolveProviderCapabilities({
    id: "responses",
    protocol: "responses",
    model: "gpt-5.6-sol",
    baseUrl: "https://relay.example.com/v1/responses",
  });
  assert.equal(relayCaps.nativeTools, true);
  assert.equal(relayCaps.isRelay, true);
  assert.equal(relayCaps.supportsIdempotencyLookup, false);

  await withMockServer(async ({ res }) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-svc",
      model: "deepseek-v4-flash",
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "完成" } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
  }, async baseUrl => {
    await loadModelConfig({
      env: {
        ESG_MODEL_API_URL: `${baseUrl}/v1/responses`,
        ESG_MODEL_API_KEY: "relay-key",
        ESG_MODEL_NAME: "gpt-5.6-sol",
        ESG_MODEL_PROTOCOL: "responses",
        ESG_DRAFT_API_URL: `${baseUrl}/v1/chat/completions`,
        ESG_DRAFT_API_KEY: "ds-key",
        ESG_DRAFT_MODEL: "deepseek-v4-flash",
        ESG_DRAFT_PROTOCOL: "chat",
        ESG_DRAFT_INPUT_PRICE_PER_TOKEN: "0.00000015",
        ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN: "0.0000006",
      },
    });
    const caps = getProviderCapabilities("draft");
    assert.equal(caps.protocol, "chat");
    assert.equal(caps.nativeTools, true);
    const out = await generateWithTools("draft", [{ role: "user", content: "hi" }], SAMPLE_TOOLS);
    assert.equal(out.content, "完成");
  });
});
