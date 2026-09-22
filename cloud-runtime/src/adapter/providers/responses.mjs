import { ModelAdapter } from "../model-adapter.mjs";
import { fetchJson, responsesEndpoint, imageGenerationsEndpoint, imageEditsEndpoint, reasoningEffort } from "../openai-compatible.mjs";

export class ResponsesProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    this._responsesUrl = responsesEndpoint(this.baseUrl);
    this._imagesUrl = imageGenerationsEndpoint(this.baseUrl);
    this._imageEditsUrl = imageEditsEndpoint(this.baseUrl);
  }

  async generate(messages, options = {}) {
    const { model, temperature = 0.7, maxTokens = 4096, timeoutMs = 45000, maxAttempts = 1 } = options;
    const endpoint = this._responsesUrl;

    const body = {
      model: model || this.model,
      input: messages,
      temperature,
      max_output_tokens: maxTokens,
      reasoning: { effort: reasoningEffort(options.reasoningEffort || this.reasoningEffort) },
      store: false,
    };

    const response = await fetchJson(this.apiKey, endpoint, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs,
      maxAttempts,
    });

    const text = this._extractText(response);
    const usage = response.usage || {};
    return {
      text,
      usage: {
        inputTokens: usage.input_tokens || usage.prompt_tokens || 0,
        outputTokens: usage.output_tokens || usage.completion_tokens || 0,
        totalTokens: usage.total_tokens || (usage.input_tokens || usage.prompt_tokens || 0) + (usage.output_tokens || usage.completion_tokens || 0),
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
