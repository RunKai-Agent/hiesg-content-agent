import {
  ModelAdapter,
  classifyHttpModelError,
  createModelError,
  parseToolCallArguments,
} from "../model-adapter.mjs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { normalizeUsage } from "../../service/usage-pricing.mjs";

const curlConfigValue = value => String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
const contentText = value => {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(part => {
    if (typeof part === "string") return part;
    return typeof part?.text === "string" ? part.text : "";
  }).filter(Boolean).join("\n");
};

function isLoopbackHost(endpoint) {
  try {
    return ["localhost", "127.0.0.1", "::1"].includes(new URL(endpoint).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function toChatToolDefinitions(tools = []) {
  return (Array.isArray(tools) ? tools : []).map(tool => {
    if (tool?.type === "function" && tool?.function?.name) return tool;
    return {
      type: "function",
      function: {
        name: String(tool?.name || "").trim(),
        description: String(tool?.description || "").trim(),
        parameters: tool?.parameters || { type: "object", properties: {} },
      },
    };
  }).filter(tool => tool.function?.name);
}

function toChatMessages(messages = []) {
  return (Array.isArray(messages) ? messages : []).map(msg => {
    if (msg?.role === "tool") {
      return {
        role: "tool",
        tool_call_id: String(msg.toolCallId || msg.tool_call_id || ""),
        content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
      };
    }
    if (msg?.role === "assistant" && Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
      return {
        role: "assistant",
        content: msg.content ?? null,
        tool_calls: msg.toolCalls.map(call => ({
          id: String(call.id || ""),
          type: "function",
          function: {
            name: String(call.name || ""),
            arguments: typeof call.rawArguments === "string"
              ? call.rawArguments
              : typeof call.arguments === "string"
                ? call.arguments
                : JSON.stringify(call.arguments ?? {}),
          },
        })),
      };
    }
    return msg;
  });
}

function extractChatToolCalls(rawMessage = {}) {
  const calls = Array.isArray(rawMessage?.tool_calls) ? rawMessage.tool_calls : [];
  return calls.map((call, index) => {
    const fn = call?.function || {};
    const parsed = parseToolCallArguments(fn.arguments);
    return {
      id: String(call?.id || `call_${index}`),
      name: String(fn.name || "").trim(),
      arguments: parsed.parsed,
      rawArguments: parsed.rawArguments,
      parseError: parsed.parseError,
    };
  }).filter(call => call.name);
}

async function curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs, externalSignal = null) {
  if (externalSignal?.aborted) {
    throw createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted" });
  }
  const extraHeaders = Object.entries(requestOptions.headers || {})
    .filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== "")
    .map(([key, val]) => `header = "${curlConfigValue(key)}: ${curlConfigValue(val)}"`);
  const config = [
    "silent",
    "show-error",
    isLoopbackHost(endpoint) ? `noproxy = "*"` : "",
    `max-time = ${Math.ceil(timeoutMs / 1000)}`,
    `url = "${curlConfigValue(endpoint)}"`,
    `request = "${curlConfigValue(requestOptions.method || "GET")}"`,
    `header = "Authorization: Bearer ${curlConfigValue(apiKey)}"`,
    `header = "Accept: application/json"`,
    `header = "Content-Type: application/json"`,
    `header = "Accept-Encoding: identity"`,
    `user-agent = "undici"`,
    ...extraHeaders,
  ].filter(Boolean).join("\n") + "\n";
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "hiesg-model-curl-"));
  const configPath = path.join(tempDir, "request.conf");
  const bodyPath = path.join(tempDir, "request.body");
  await writeFile(configPath, config, { encoding: "utf8", mode: 0o600 });
  const args = ["--config", configPath, "--write-out", "__HIESG_STATUS__%{http_code}"];
  if (typeof requestOptions.body === "string") {
    await writeFile(bodyPath, requestOptions.body, { encoding: "utf8", mode: 0o600 });
    args.push("--data-binary", `@${bodyPath}`);
  }
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.platform === "win32" ? "curl.exe" : "curl", args, { stdio: ["ignore", "pipe", "pipe"] });
      const output = [];
      const errors = [];
      let settled = false;
      let abortHandler = null;
      const cleanup = async () => {
        if (abortHandler && externalSignal) externalSignal.removeEventListener("abort", abortHandler);
        try { await rm(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
      };
      const settle = async callback => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        await cleanup();
        callback();
      };
      if (externalSignal) {
        abortHandler = () => {
          child.kill("SIGTERM");
          void settle(() => reject(createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted" })));
        };
        if (externalSignal.aborted) {
          abortHandler();
          return;
        }
        externalSignal.addEventListener("abort", abortHandler, { once: true });
      }
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        void settle(() => reject(createModelError(`模型兼容传输超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回。`, { code: "MODEL_REQUEST_TIMEOUT", retryable: true, category: "transient" })));
      }, timeoutMs + 5000);
      child.stdout.on("data", chunk => output.push(Buffer.from(chunk)));
      child.stderr.on("data", chunk => errors.push(Buffer.from(chunk)));
      child.on("error", error => { void settle(() => reject(error)); });
      child.on("close", code => {
        void settle(() => {
          const raw = Buffer.concat(output).toString("utf8");
          const marker = raw.lastIndexOf("__HIESG_STATUS__");
          if (code !== 0 || marker < 0) return reject(new Error(`模型兼容传输失败${errors.length ? `：${Buffer.concat(errors).toString("utf8").slice(0, 240)}` : "。"}`));
          const status = Number(raw.slice(marker + 16).trim()) || 500;
          const body = raw.slice(0, marker);
          resolve({ ok: status >= 200 && status < 300, status, text: async () => body });
        });
      });
    });
  } finally {
    try { await rm(tempDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  }
}

export class ChatProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    const url = new URL(this.baseUrl);
    const basePath = url.pathname.replace(/\/+$/, "");
    if (!/\/(?:v1\/)?chat\/completions$/i.test(basePath)) {
      url.pathname = /\/v1$/i.test(basePath) ? `${basePath}/chat/completions` : `${basePath}/v1/chat/completions`;
    } else {
      url.pathname = basePath;
    }
    this._chatUrl = url.toString();

    const imgUrl = new URL(this.baseUrl);
    const imageBasePath = imgUrl.pathname.replace(/\/+$/, "");
    if (!/\/v1\/images\/generations$/i.test(imageBasePath)) {
      imgUrl.pathname = /\/v1$/i.test(imageBasePath) ? `${imageBasePath}/images/generations` : `${imageBasePath}/v1/images/generations`;
    } else {
      imgUrl.pathname = imageBasePath;
    }
    this._imagesUrl = imgUrl.toString();
  }

  _buildChatPayload(messages, options = {}, tools = []) {
    const { model, temperature = 0.7, maxTokens = 4096, stream = false } = options;
    const body = {
      model: model || this.model,
      messages: toChatMessages(messages),
      temperature,
      max_tokens: maxTokens,
      stream,
    };
    const selectedReasoning = options.reasoningEffort || this.reasoningEffort;
    const selectedThinking = options.thinkingMode || this.thinkingMode;
    if (["enabled", "disabled"].includes(selectedThinking)) body.thinking = { type: selectedThinking };
    if (selectedThinking !== "disabled" && selectedReasoning && selectedReasoning !== "none") body.reasoning_effort = selectedReasoning;
    if (options.responseFormat === "json_object") body.response_format = { type: "json_object" };
    const chatTools = toChatToolDefinitions(tools);
    if (chatTools.length) {
      body.tools = chatTools;
      if (options.toolChoice !== undefined) body.tool_choice = options.toolChoice;
    }
    return body;
  }

  async generate(messages, options = {}) {
    const result = await this.generateWithTools(messages, [], options);
    return {
      text: result.text,
      usage: result.usage,
    };
  }

  async generateWithTools(messages, tools = [], options = {}) {
    const { timeoutMs = 45000, maxAttempts = 1, signal = null, providerRequestId = "" } = options;
    const body = this._buildChatPayload(messages, options, tools);
    const headers = providerRequestId ? { "X-Client-Request-Id": String(providerRequestId) } : {};

    const requestStartedAt = new Date().toISOString();
    const response = await this._fetch(this.apiKey, this._chatUrl, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
      timeoutMs,
      maxAttempts,
      signal,
    });

    let text = "";
    let toolCalls = [];
    let finishReason = "stop";
    if (response.choices && response.choices[0]) {
      const msg = response.choices[0].message;
      text = contentText(msg?.content ?? msg?.text ?? response.choices[0].text).trim();
      toolCalls = extractChatToolCalls(msg);
      finishReason = response.choices[0].finish_reason || (toolCalls.length ? "tool_calls" : "stop");
    }

    const usage = response.usage || {};
    return {
      content: text,
      text,
      toolCalls,
      finishReason,
      providerRequestId: String(providerRequestId || ""),
      usage: normalizeUsage({
        ...usage,
        requestStartedAt,
        receivedAt: new Date().toISOString(),
        responseCreatedAt: Number.isSafeInteger(response.created) && response.created > 0
          ? new Date(response.created * 1000).toISOString()
          : "",
      }),
      rawProviderMeta: {
        responseId: response.id || "",
        model: response.model || body.model,
        protocol: "chat",
      },
    };
  }

  async generateImage(prompt, options = {}) {
    const { model, size = "1024x1024", quality = "low", timeoutMs = 90000, maxAttempts = 2 } = options;
    const body = {
      model: model || this.model || "gpt-image-2",
      prompt,
      size,
      quality,
      n: 1,
    };

    const response = await this._fetch(this.apiKey, this._imagesUrl, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs,
      maxAttempts,
    });

    let base64 = "";
    let url = "";
    if (response.data && response.data[0]) {
      base64 = response.data[0].b64_json || "";
      url = response.data[0].url || "";
    }

    const usage = response.usage || {};
    return {
      base64,
      url,
      usage: {
        inputTokens: usage.prompt_tokens || usage.input_tokens || 0,
        outputTokens: usage.completion_tokens || usage.output_tokens || 0,
        totalTokens: usage.total_tokens || 0,
      },
    };
  }

  async editImage() {
    throw new Error(`editImage not supported by ${this.id} (Chat Completions protocol)`);
  }

  async testConnection(options = {}) {
    try {
      await this._fetch(this.apiKey, this._chatUrl, {
        method: "POST",
        body: JSON.stringify({
          model: options.model || this.model || "deepseek-chat",
          messages: [{ role: "user", content: "回复数字 1" }],
          max_tokens: 10,
        }),
      });
      return true;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async _fetch(apiKey, endpoint, options = {}) {
    const timeoutMs = Math.max(1000, Number(options.timeoutMs || process.env.MODEL_REQUEST_TIMEOUT_MS || 90000));
    const maxAttempts = Math.max(1, Number(options.maxAttempts || process.env.MODEL_REQUEST_MAX_ATTEMPTS || 1));
    const externalSignal = options.signal || null;
    const requestOptions = { ...options };
    delete requestOptions.timeoutMs;
    delete requestOptions.maxAttempts;
    delete requestOptions.signal;
    const transportMode = String(process.env.ESG_MODEL_TRANSPORT || "auto").trim().toLowerCase();
    const endpointHost = (() => {
      try { return new URL(endpoint).hostname.toLowerCase(); } catch { return ""; }
    })();
    const useCurl = transportMode === "curl"
      || (transportMode === "auto" && endpointHost && !["api.openai.com", "openai.com"].includes(endpointHost));
    const requestOnce = async () => {
      if (externalSignal?.aborted) {
        throw createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted" });
      }
      const controller = new AbortController();
      let abortHandler = null;
      if (externalSignal) {
        abortHandler = () => controller.abort(externalSignal.reason);
        externalSignal.addEventListener("abort", abortHandler, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = useCurl
          ? await curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs, externalSignal)
          : await fetch(endpoint, {
            ...requestOptions,
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: "application/json",
              "User-Agent": "undici",
              "Accept-Encoding": "identity",
              "Content-Type": "application/json",
              ...(requestOptions.headers || {}),
            },
          });
        const body = await res.text();
        return { ok: res.ok, status: res.status, body };
      } catch (error) {
        if (error?.category === "aborted" || externalSignal?.aborted) {
          throw createModelError("模型请求已被取消。", { code: "MODEL_REQUEST_ABORTED", retryable: false, category: "aborted", cause: error });
        }
        if (controller.signal.aborted) {
          throw createModelError(`模型请求超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回，请检查接口地址或稍后重试。`, { code: "MODEL_REQUEST_TIMEOUT", retryable: true, category: "transient", cause: error });
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (abortHandler && externalSignal) externalSignal.removeEventListener("abort", abortHandler);
      }
    };
    let response;
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        response = await requestOnce();
        break;
      } catch (error) {
        if (error?.category === "aborted" || externalSignal?.aborted) throw error;
        lastError = error;
        if (attempt < maxAttempts) await new Promise(r => setTimeout(r, attempt * 750));
      }
    }
    if (!response) throw new Error(`模型请求失败（尝试 ${maxAttempts} 次）: ${lastError?.message || "未知错误"}`);

    const body = response.body;
    if (!response.ok) {
      let msg = body.slice(0, 1200);
      try {
        const decoded = JSON.parse(body);
        msg = decoded?.error?.message || decoded?.message || decoded?.msg || msg;
      } catch { /* keep raw */ }
      if (response.status === 403 && /API Key.*分组.*停用|group.*disabled|group.*deactivated/iu.test(msg)) {
        throw createModelError(`上游模型账号分组已停用：${msg}。请在模型服务商后台启用该分组或更换有效密钥，系统不会自动切换模型。`, {
          code: "MODEL_UPSTREAM_GROUP_DISABLED",
          status: response.status,
          retryable: false,
          category: "upstream_unavailable",
        });
      }
      if (response.status === 503 && /no available channel|没有可用通道|channel.*unavailable/iu.test(msg)) {
        throw createModelError(`模型通道不可用：${msg}。请检查上游模型通道配置，系统不会自动切换到未授权模型。`, {
          code: "MODEL_CHANNEL_UNAVAILABLE",
          status: response.status,
          retryable: false,
          category: "upstream_unavailable",
        });
      }
      const classified = classifyHttpModelError(response.status, msg);
      throw createModelError(`HTTP ${response.status}: ${msg}`, {
        code: classified.code,
        status: response.status,
        retryable: classified.retryable,
        category: classified.category,
      });
    }

    try { return JSON.parse(body); }
    catch {
      if (maxAttempts > 1) {
        if (useCurl) {
          try {
            const alternate = await curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs, externalSignal);
            const alternateBody = await alternate.text();
            if (alternate.ok) return JSON.parse(alternateBody);
          } catch (error) {
            console.warn(`[MODEL] curl image retry failed: ${error.message}`);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 900));
        return this._fetch(apiKey, endpoint, { ...options, maxAttempts: maxAttempts - 1 });
      }
      const first = body.slice(0, 12).split("").map(char => char.charCodeAt(0)).join(",");
      const last = body.slice(-12).split("").map(char => char.charCodeAt(0)).join(",");
      console.warn(`[MODEL] JSON parse failed status=${response.status} length=${body.length} firstCodes=${first} lastCodes=${last}`);
      throw new Error("返回内容不是有效 JSON");
    }
  }
}
