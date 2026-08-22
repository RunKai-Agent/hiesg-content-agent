import { ModelAdapter } from "../model-adapter.mjs";

export class ChatProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    const url = new URL(this.baseUrl);
    url.pathname = url.pathname.replace(/\/$/, "");
    if (!/\/v1\/chat\/completions$/i.test(url.pathname)) {
      url.pathname = /\/v1$/i.test(url.pathname) ? `${url.pathname}/chat/completions` : `${url.pathname || ""}/v1/chat/completions`;
    }
    this._chatUrl = url.toString();

    const imgUrl = new URL(this.baseUrl);
    imgUrl.pathname = imgUrl.pathname.replace(/\/$/, "");
    if (!/\/v1\/images\/generations$/i.test(imgUrl.pathname)) {
      imgUrl.pathname = /\/v1$/i.test(imgUrl.pathname) ? `${imgUrl.pathname}/images/generations` : `${imgUrl.pathname || ""}/v1/images/generations`;
    }
    this._imagesUrl = imgUrl.toString();
  }

  async generate(messages, options = {}) {
    const { model, temperature = 0.7, maxTokens = 4096, stream = false } = options;

    const body = {
      model: model || this.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream,
    };

    const response = await this._fetch(this.apiKey, this._chatUrl, {
      method: "POST",
      body: JSON.stringify(body),
    });

    let text = "";
    if (response.choices && response.choices[0]) {
      const msg = response.choices[0].message;
      text = msg?.content || msg?.text || "";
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
    const { model, size = "1024x1024" } = options;
    const body = {
      model: model || this.model || "gpt-image-2",
      prompt,
      size,
      n: 1,
    };

    const response = await this._fetch(this.apiKey, this._imagesUrl, {
      method: "POST",
      body: JSON.stringify(body),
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
    let response;
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        response = await fetch(endpoint, {
          ...options,
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            ...(options.headers || {}),
          },
        });
        break;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise(r => setTimeout(r, attempt * 750));
      }
    }
    if (!response) throw new Error(`网络连续 3 次失败: ${lastError?.message || "未知错误"}`);

    const body = await response.text();
    if (!response.ok) {
      let msg = body.slice(0, 1200);
      try {
        const decoded = JSON.parse(body);
        msg = decoded?.error?.message || decoded?.message || decoded?.msg || msg;
      } catch { /* keep raw */ }
      throw new Error(`HTTP ${response.status}: ${msg}`);
    }

    try { return JSON.parse(body); }
    catch { throw new Error(`返回内容不是有效 JSON`); }
  }
}
