import { ModelAdapter, parseToolCallArguments } from "../model-adapter.mjs";
import { fetchJson, responsesEndpoint, imageGenerationsEndpoint, imageEditsEndpoint, reasoningEffort } from "../openai-compatible.mjs";
import { normalizeUsage } from "../../service/usage-pricing.mjs";

function toResponsesToolDefinitions(tools = []) {
  return (Array.isArray(tools) ? tools : []).map(tool => {
    const fn = tool?.type === "function" && tool?.function ? tool.function : tool;
    const name = String(fn?.name || "").trim();
    if (!name) return null;
    return {
      type: "function",
      name,
      description: String(fn?.description || "").trim(),
      parameters: fn?.parameters || { type: "object", properties: {} },
    };
  }).filter(Boolean);
}

function toResponsesInputItems(messages = []) {
  const items = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (msg?.role === "tool") {
      items.push({
        type: "function_call_output",
        call_id: String(msg.toolCallId || msg.tool_call_id || ""),
        output: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
      });
      continue;
    }
    if (msg?.role === "assistant" && Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
      if (msg.content) {
        items.push({ role: "assistant", content: String(msg.content) });
      }
      for (const call of msg.toolCalls) {
        items.push({
          type: "function_call",
          call_id: String(call.id || ""),
          name: String(call.name || ""),
          arguments: typeof call.rawArguments === "string"
            ? call.rawArguments
            : typeof call.arguments === "string"
              ? call.arguments
              : JSON.stringify(call.arguments ?? {}),
        });
      }
      continue;
    }
    items.push(msg);
  }
  return items;
}

function extractResponsesToolCalls(response = {}) {
  const calls = [];
  for (const item of response.output || []) {
    if (item?.type !== "function_call") continue;
    const parsed = parseToolCallArguments(item.arguments);
    calls.push({
      id: String(item.call_id || item.id || `call_${calls.length}`),
      name: String(item.name || "").trim(),
      arguments: parsed.parsed,
      rawArguments: parsed.rawArguments,
      parseError: parsed.parseError,
    });
  }
  return calls.filter(call => call.name);
}

export class ResponsesProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    this._responsesUrl = responsesEndpoint(this.baseUrl);
    this._imagesUrl = imageGenerationsEndpoint(this.baseUrl);
    this._imageEditsUrl = imageEditsEndpoint(this.baseUrl);
  }

  async generate(messages, options = {}) {
    const result = await this.generateWithTools(messages, [], options);
    return {
      text: result.text,
      usage: result.usage,
    };
  }

  async generateWithTools(messages, tools = [], options = {}) {
    const {
      model,
      temperature = 0.7,
      maxTokens = 4096,
      timeoutMs = 45000,
      maxAttempts = 1,
      signal = null,
      providerRequestId = "",
    } = options;
    const endpoint = this._responsesUrl;

    const body = {
      model: model || this.model,
      input: toResponsesInputItems(messages),
      temperature,
      max_output_tokens: maxTokens,
      reasoning: { effort: reasoningEffort(options.reasoningEffort || this.reasoningEffort) },
      store: false,
    };
    const responseTools = toResponsesToolDefinitions(tools);
    if (responseTools.length) {
      body.tools = responseTools;
      if (options.toolChoice !== undefined) body.tool_choice = options.toolChoice;
    }

    const headers = providerRequestId ? { "X-Client-Request-Id": String(providerRequestId) } : {};
    const requestStartedAt = new Date().toISOString();
    const response = await fetchJson(this.apiKey, endpoint, {
      method: "POST",
      body: JSON.stringify(body),
      headers,
      timeoutMs,
      maxAttempts,
      signal,
    });

    const text = this._extractText(response);
    const toolCalls = extractResponsesToolCalls(response);
    const finishReason = toolCalls.length
      ? "tool_calls"
      : response.status === "incomplete"
        ? "length"
        : "stop";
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
        responseCreatedAt: Number.isSafeInteger(response.created_at ?? response.created) && (response.created_at ?? response.created) > 0
          ? new Date((response.created_at ?? response.created) * 1000).toISOString()
          : "",
      }),
      rawProviderMeta: {
        responseId: response.id || "",
        model: response.model || body.model,
        protocol: "responses",
      },
    };
  }

  async generateImage(prompt, options = {}) {
    const { model, size = "1536x1024", quality = "low", timeoutMs = 90000, maxAttempts = 1 } = options;
    const endpoint = this._imagesUrl;

    const body = {
      model: model || "gpt-image-2",
      prompt,
      size,
      quality,
      n: 1,
    };

    const response = await fetchJson(this.apiKey, endpoint, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs,
      maxAttempts,
    });

    let base64 = "";
    if (response.data && response.data[0]) {
      base64 = response.data[0].b64_json || "";
      if (response.data[0].url) base64 = base64 || response.data[0].url;
    }

    const usage = response.usage || {};
    return {
      base64,
      url: response.data?.[0]?.url || "",
      usage: {
        inputTokens: usage.input_tokens || usage.prompt_tokens || 0,
        outputTokens: usage.output_tokens || usage.completion_tokens || 0,
        totalTokens: usage.total_tokens || (usage.input_tokens || usage.prompt_tokens || 0) + (usage.output_tokens || usage.completion_tokens || 0),
      },
    };
  }

  async editImage(imageBase64, prompt, options = {}) {
    const { model } = options;
    const endpoint = this._imageEditsUrl;

    const formData = new FormData();
    formData.append("image", new Blob([imageBase64], { type: "image/png" }), "image.png");
    formData.append("prompt", prompt);
    formData.append("model", model || "gpt-image-2");

    const response = await fetchJson(this.apiKey, endpoint, {
      method: "POST",
      body: formData,
      headers: { "Content-Type": "multipart/form-data" },
      timeoutMs: 90000,
      maxAttempts: 1,
    });

    let base64 = "";
    if (response.data && response.data[0]) {
      base64 = response.data[0].b64_json || response.data[0].url || "";
    }

    return {
      base64,
      url: response.data?.[0]?.url || "",
      usage: {},
    };
  }

  async testConnection(options = {}) {
    const endpoint = this._responsesUrl;
    const body = JSON.stringify({
      model: options.model || this.model || "gpt-5.5",
      input: "回复一个数字 1",
      store: false,
      max_output_tokens: 16,
    });

    try {
      await fetchJson(this.apiKey, endpoint, { method: "POST", body, timeoutMs: 20000, maxAttempts: 1 });
      return true;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  _extractText(response) {
    if (typeof response.output_text === "string") return response.output_text.trim();
    const parts = [];
    for (const item of response.output || []) {
      for (const content of item.content || []) {
        if (content.type === "output_text" && typeof content.text === "string") {
          parts.push(content.text.trim());
        }
      }
    }
    return parts.join("\n\n").trim();
  }
}
