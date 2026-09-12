import { ModelAdapter } from "../model-adapter.mjs";
import https from "node:https";
import { spawn } from "node:child_process";

const curlConfigValue = value => String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
const contentText = value => {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(part => {
    if (typeof part === "string") return part;
    return typeof part?.text === "string" ? part.text : "";
  }).filter(Boolean).join("\n");
};
function curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs) {
  const config = [
    "silent = true",
    "show-error = true",
    `max-time = ${Math.ceil(timeoutMs / 1000)}`,
    `url = "${curlConfigValue(endpoint)}"`,
    `request = "${curlConfigValue(requestOptions.method || "GET")}"`,
    `header = "Authorization: Bearer ${curlConfigValue(apiKey)}"`,
    `header = "Accept: application/json"`,
    `header = "Content-Type: application/json"`,
    `header = "Accept-Encoding: identity"`,
    `user-agent = "undici"`,
    typeof requestOptions.body === "string" ? `data-raw = "${curlConfigValue(requestOptions.body)}"` : "",
    `write-out = "__HIESG_STATUS__%{http_code}"`,
  ].filter(Boolean).join("\n");
  return new Promise((resolve, reject) => {
    const child = spawn("curl", ["--config", "-"], { stdio: ["pipe", "pipe", "pipe"] });
    const output = [], errors = [];
    let settled = false;
    const timer = setTimeout(() => { child.kill("SIGTERM"); if (!settled) { settled = true; reject(new Error(`图片备用传输超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回。`)); } }, timeoutMs + 5000);
    child.stdout.on("data", chunk => output.push(Buffer.from(chunk)));
    child.stderr.on("data", chunk => errors.push(Buffer.from(chunk)));
    child.on("error", error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } });
    child.on("close", code => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      const raw = Buffer.concat(output).toString("utf8");
      const marker = raw.lastIndexOf("__HIESG_STATUS__");
      if (code !== 0 || marker < 0) return reject(new Error(`图片备用传输失败${errors.length ? `：${Buffer.concat(errors).toString("utf8").slice(0, 240)}` : "。"}`));
      const status = Number(raw.slice(marker + 16).trim()) || 500;
      const body = raw.slice(0, marker);
      resolve({ ok: status >= 200 && status < 300, status, text: async () => body });
    });
    child.stdin.end(config);
  });
}

export class ChatProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    const url = new URL(this.baseUrl);
    const basePath = url.pathname.replace(/\/+$/, "");
    if (!/\/v1\/chat\/completions$/i.test(basePath)) {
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

  async generate(messages, options = {}) {
    const { model, temperature = 0.7, maxTokens = 4096, stream = false, timeoutMs = 45000, maxAttempts = 1 } = options;

    const body = {
      model: model || this.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream,
    };
    // NewAPI/OpenAI-compatible gateways may expose reasoning controls under
    // Chat Completions. Keep the field opt-in so ordinary compatible models
    // receive the same payload as before.
    const selectedReasoning = options.reasoningEffort || this.reasoningEffort;
    // `none` is the neutral/default setting. Omitting it keeps the payload
    // compatible with providers such as DeepSeek that do not expose this
    // optional field on ordinary chat completions.
    if (selectedReasoning && selectedReasoning !== "none") body.reasoning_effort = selectedReasoning;

    const response = await this._fetch(this.apiKey, this._chatUrl, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs,
      maxAttempts,
    });

    let text = "";
    if (response.choices && response.choices[0]) {
      const msg = response.choices[0].message;
      text = contentText(msg?.content ?? msg?.text ?? response.choices[0].text);
    }

    const usage = response.usage || {};
    return {
      text: text.trim(),
      usage: {
        inputTokens: usage.prompt_tokens || usage.input_tokens || 0,
        outputTokens: usage.completion_tokens || usage.output_tokens || 0,
        totalTokens: usage.total_tokens || (usage.prompt_tokens || usage.input_tokens || 0) + (usage.completion_tokens || usage.output_tokens || 0),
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
    const requestOptions = { ...options };
    delete requestOptions.timeoutMs;
    delete requestOptions.maxAttempts;
    const useNativeHttps = /\/images\/generations/i.test(endpoint);
    const requestOnce = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        if (useNativeHttps) return await curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs);
        if (useNativeHttps) {
          const nativeHeaders = { ...(requestOptions.headers || {}), "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json", "Accept": "application/json", "User-Agent": "undici", "Accept-Encoding": "identity" };
          if (typeof requestOptions.body === "string" && !nativeHeaders["Content-Length"] && !nativeHeaders["content-length"]) nativeHeaders["Content-Length"] = Buffer.byteLength(requestOptions.body);
          return await new Promise((resolve, reject) => {
            const request = https.request(endpoint, { method: requestOptions.method || "GET", headers: nativeHeaders }, response => {
              const chunks = [];
              response.on("data", chunk => chunks.push(Buffer.from(chunk)));
              response.on("end", () => {
                const body = Buffer.concat(chunks).toString("utf8");
                resolve({ ok: (response.statusCode || 500) >= 200 && (response.statusCode || 500) < 300, status: response.statusCode || 500, text: async () => body });
              });
            });
            request.setTimeout(timeoutMs, () => request.destroy(new Error(`模型请求超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回，请检查接口地址或稍后重试。`)));
            request.on("error", reject);
            if (typeof requestOptions.body === "string") request.write(requestOptions.body);
            request.end();
          });
        }
        return await fetch(endpoint, {
          ...requestOptions,
          signal: controller.signal,
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Accept": "application/json",
            "User-Agent": "undici",
            "Accept-Encoding": "identity",
            "Content-Type": "application/json",
            ...(requestOptions.headers || {}),
          },
        });
      } catch (error) {
        if (controller.signal.aborted) throw new Error(`模型请求超过 ${Math.ceil(timeoutMs / 1000)} 秒未返回，请检查接口地址或稍后重试。`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
    let response;
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        response = await requestOnce();
        break;
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts) await new Promise(r => setTimeout(r, attempt * 750));
      }
    }
    if (!response) throw new Error(`模型请求失败（尝试 ${maxAttempts} 次）: ${lastError?.message || "未知错误"}`);

    const body = await response.text();
    if (!response.ok) {
      let msg = body.slice(0, 1200);
      try {
        const decoded = JSON.parse(body);
        msg = decoded?.error?.message || decoded?.message || decoded?.msg || msg;
      } catch { /* keep raw */ }
      if (response.status === 403 && /API Key.*分组.*停用|group.*disabled|group.*deactivated/iu.test(msg)) {
        const error = new Error(`上游模型账号分组已停用：${msg}。请在模型服务商后台启用该分组或更换有效密钥，系统不会自动切换模型。`);
        error.code = "MODEL_UPSTREAM_GROUP_DISABLED";
        error.status = response.status;
        error.retryable = false;
        throw error;
      }
      if (response.status === 503 && /no available channel|没有可用通道|channel.*unavailable/iu.test(msg)) {
        const error = new Error(`模型通道不可用：${msg}。请检查上游模型通道配置，系统不会自动切换到未授权模型。`);
        error.code = "MODEL_CHANNEL_UNAVAILABLE";
        error.status = response.status;
        error.retryable = false;
        throw error;
      }
      const error = new Error(`HTTP ${response.status}: ${msg}`);
      error.code = `MODEL_HTTP_${response.status}`;
      error.status = response.status;
      error.retryable = response.status === 408 || response.status === 409 || response.status === 425 || response.status === 429 || response.status >= 500;
      throw error;
    }

    try { return JSON.parse(body); }
    catch {
      if (maxAttempts > 1) {
        if (useNativeHttps) {
          try {
            const alternate = await curlJsonRequest(apiKey, endpoint, requestOptions, timeoutMs);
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
      throw new Error(`返回内容不是有效 JSON`);
    }
  }
}
