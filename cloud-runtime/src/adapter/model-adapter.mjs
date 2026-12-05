import { calculateUsageCharge } from "../service/usage-pricing.mjs";

export function createModelError(message, {
  code = "MODEL_ERROR",
  status = 0,
  retryable = false,
  category = "invalid_request",
  cause = undefined,
} = {}) {
  const error = new Error(message);
  error.code = code;
  if (status) error.status = status;
  error.retryable = Boolean(retryable);
  error.category = category;
  if (cause !== undefined) error.cause = cause;
  return error;
}

export function classifyHttpModelError(status, message = "", { code = "" } = {}) {
  const text = String(message || "");
  if (status === 429) {
    return { code: code || "MODEL_RATE_LIMITED", retryable: true, category: "rate_limited" };
  }
  if (/maximum context length|context_length_exceeded|too many tokens|token limit/iu.test(text)) {
    return { code: code || "MODEL_CONTEXT_OVERFLOW", retryable: false, category: "context_overflow" };
  }
  if (/tool_choice|tools?.*not supported|invalid.*function|schema.*unsupported|strict.*not supported/iu.test(text)) {
    return { code: code || "MODEL_TOOL_SCHEMA_UNSUPPORTED", retryable: false, category: "tool_schema_unsupported" };
  }
  if (status === 408 || status === 409 || status === 425 || status >= 500) {
    return { code: code || `MODEL_HTTP_${status}`, retryable: true, category: "transient" };
  }
  return { code: code || `MODEL_HTTP_${status}`, retryable: false, category: "invalid_request" };
}

export function parseToolCallArguments(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { parsed: raw, rawArguments: JSON.stringify(raw), parseError: null };
  }
  const rawArguments = typeof raw === "string" ? raw : String(raw ?? "");
  const trimmed = rawArguments.trim();
  if (!trimmed) {
    return { parsed: {}, rawArguments: "", parseError: null };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { parsed, rawArguments, parseError: null };
    }
    return {
      parsed: null,
      rawArguments,
      parseError: "工具参数必须是 JSON 对象",
    };
  } catch (error) {
    return {
      parsed: null,
      rawArguments,
      parseError: `工具参数 JSON 解析失败: ${error.message}`,
    };
  }
}

export function resolveProviderCapabilities({ id = "", protocol = "chat", model = "", baseUrl = "" } = {}) {
  const normalizedProtocol = String(protocol || "chat").trim().toLowerCase();
  const normalizedModel = String(model || "").trim().toLowerCase();
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const isDeepSeek = host === "api.deepseek.com" || /deepseek/i.test(normalizedModel);
  const isOfficialOpenAI = host === "api.openai.com" || host === "openai.com";
  const isRelay = Boolean(host && !isDeepSeek && !isOfficialOpenAI);

  return Object.freeze({
    providerId: id,
    protocol: normalizedProtocol,
    model: String(model || "").trim(),
    nativeTools: normalizedProtocol === "chat" || normalizedProtocol === "responses",
    strictToolSchema: isOfficialOpenAI && normalizedProtocol === "responses",
    cacheTokensField: isDeepSeek
      ? "prompt_cache_hit_tokens"
      : normalizedProtocol === "responses"
        ? "input_tokens_details.cached_tokens"
        : "prompt_tokens_details.cached_tokens",
    supportsIdempotencyLookup: false,
    supportsAbortSignal: true,
    isDeepSeek,
    isRelay,
  });
}

export class ModelAdapter {
  constructor(config) {
    this.id = config.id;
    this.protocol = config.protocol;
    this.baseUrl = config.baseUrl;
    // Keep the configured model on the adapter so direct provider calls and
    // connection checks still send a model when the caller omits an option.
    this.model = config.model || "";
    this.reasoningEffort = config.reasoningEffort || "";
    this.thinkingMode = config.thinkingMode || "";
    this.pricing = config.pricing || { input: 0, output: 0 };
    this.apiKey = config.apiKey || "";
  }

  getCapabilities() {
    return resolveProviderCapabilities({
      id: this.id,
      protocol: this.protocol,
      model: this.model,
      baseUrl: this.baseUrl,
    });
  }

  async generate(messages, options = {}) {
    throw new Error(`generate not implemented for ${this.id}`);
  }

  async generateWithTools(messages, tools = [], options = {}) {
    throw new Error(`generateWithTools not implemented for ${this.id}`);
  }

  async generateImage(prompt, options = {}) {
    throw new Error(`generateImage not implemented for ${this.id}`);
  }

  async editImage(imageBase64, prompt, options = {}) {
    throw new Error(`editImage not implemented for ${this.id}`);
  }

  async testConnection() {
    throw new Error(`testConnection not implemented for ${this.id}`);
  }

  calculateCost(usage) {
    return this.calculateCharge(usage).cost;
  }

  calculateCharge(usage) { return calculateUsageCharge(this.pricing, usage); }
}
