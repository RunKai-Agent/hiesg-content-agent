import { ModelAdapter } from "../model-adapter.mjs";
import { fetchJson, normalizeBaseUrl } from "../openai-compatible.mjs";

function endpoint(baseUrl, suffix) {
  const url = new URL(normalizeBaseUrl(baseUrl));
  let pathname = url.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/(compatible-mode\/v1|api\/v1|v1)$/i, "");
  url.pathname = `${pathname}/api/v1/${suffix}`.replace(/\/+/g, "/");
  return url.toString();
}

export class DashScopeImageProvider extends ModelAdapter {
  constructor(config) {
    super(config);
    this._generationUrl = endpoint(this.baseUrl, "services/aigc/multimodal-generation/generation");
    this._modelsUrl = endpoint(this.baseUrl, "models");
  }

  async generateImage(prompt, options = {}) {
    const model = options.model || this.model || "qwen-image-3.0";
    const size = String(options.size || "1344*768").replace("x", "*");
    const response = await fetchJson(this.apiKey, this._generationUrl, {
      method: "POST",
      body: JSON.stringify({
        model,
        input: { messages: [{ role: "user", content: [{ text: prompt }] }] },
        parameters: { size, n: 1, prompt_extend: false, watermark: false }
      })
    });
    const content = response?.output?.choices?.[0]?.message?.content || [];
    const image = content.find((part) => typeof part?.image === "string")?.image || "";
    if (!image) throw new Error("百炼图片接口未返回图片 URL。");
    return { base64: "", url: image, usage: { inputTokens: 0, outputTokens: Number(response?.usage?.image_count || 1), totalTokens: Number(response?.usage?.image_count || 1) } };
  }

  async editImage() {
    throw new Error("当前工作台尚未开放视觉配图编辑，仅支持生成候选配图。");
  }

  async testConnection() {
    try {
      await fetchJson(this.apiKey, this._modelsUrl, { method: "GET" });
      return true;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
}
