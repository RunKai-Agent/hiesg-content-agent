import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider } from "../adapter/provider-factory.mjs";
import { API_MODEL_KEY_ENV, resolveApiSettingsBridge } from "../config/api-settings-bridge.mjs";

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.resolve(SERVICE_DIR, "../config/model-providers.json");

let providers = null;
let taskMap = null;
let config = null;

export const STRICT_TEXT_MODEL_ENV = Object.freeze([
  "ESG_MODEL_API_URL",
  "ESG_MODEL_API_KEY",
  "ESG_MODEL_NAME",
  "ESG_MODEL_PROTOCOL",
]);

const VALID_PROTOCOLS = Object.freeze(["chat", "responses"]);
const VALID_REASONING_EFFORTS = Object.freeze(["none", "low", "medium", "high", "xhigh"]);

/**
 * Validate the only text-model configuration accepted by the service.
 *
 * This deliberately does not return the key value. The caller reads the key
 * only at provider construction time, while tests and diagnostics can safely
 * inspect the returned non-secret metadata. Keeping this gate in the service
 * (in addition to preflight) prevents a direct `npm start` from silently
 * falling back to model-providers.json or a legacy api-settings.json.
 */
export function validateStrictTextModelEnv(env = process.env) {
  const missing = STRICT_TEXT_MODEL_ENV.filter(name => !String(env?.[name] || "").trim());
  if (missing.length) {
    throw new Error(`严格模型配置缺失：${missing.join("、")}；服务不会回退到旧 Provider。`);
  }

  const apiUrl = String(env.ESG_MODEL_API_URL).trim().replace(/\/$/, "");
  const model = String(env.ESG_MODEL_NAME).trim();
  const modelPolicy = String(env.ESG_MODEL_POLICY || "").trim().toLowerCase();
  if (modelPolicy === "chatgpt_gateway") {
    if (/deepseek/iu.test(`${apiUrl} ${model}`)) {
      throw new Error("调试模型策略禁止调用 DeepSeek；请改用中转站 ChatGPT 模型。 ");
    }
    if (!/(?:gpt|chatgpt|openai)/iu.test(model)) {
      throw new Error("调试模型策略要求使用 ChatGPT 兼容模型名称。 ");
    }
  }
  const protocol = String(env.ESG_MODEL_PROTOCOL).trim().toLowerCase();
  if (!VALID_PROTOCOLS.includes(protocol)) {
    throw new Error(`ESG_MODEL_PROTOCOL 不受支持：${protocol}；仅支持 chat 或 responses。`);
  }
  const expectedSuffix = protocol === "chat" ? /\/v1\/chat\/completions$/i : /\/v1\/responses$/i;
  if (!expectedSuffix.test(apiUrl)) {
    const expected = protocol === "chat" ? "/v1/chat/completions" : "/v1/responses";
    throw new Error(`ESG_MODEL_API_URL 与 ESG_MODEL_PROTOCOL 不一致：${protocol} 必须以 ${expected} 结尾。`);
  }
  const reasoningEffort = String(env.ESG_MODEL_REASONING_EFFORT || "medium").trim().toLowerCase();
  if (!VALID_REASONING_EFFORTS.includes(reasoningEffort)) {
    throw new Error(`ESG_MODEL_REASONING_EFFORT 不受支持：${reasoningEffort}；仅支持 ${VALID_REASONING_EFFORTS.join("、")}。`);
  }

  return Object.freeze({
    apiUrl,
    model,
    protocol,
    reasoningEffort,
    apiKeyConfigured: true,
  });
}

export async function loadModelConfig({ env = process.env } = {}) {
  const strictTextModel = validateStrictTextModelEnv(env);
  const raw = await fs.readFile(CONFIG_FILE, "utf8");
  config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  taskMap = structuredClone(config.taskModelMap || {});
  const apiSettingsBridge = await resolveApiSettingsBridge({ env }).catch(() => ({ enabled: false, settings: null }));
  // Text tasks are intentionally never sourced from api-settings.json or the
  // legacy TEXT_* variables. The strict ESG_* environment is the sole source
  // of truth for the commercial model endpoint, protocol, model and key.
  for (const task of ["chat", "draft", "rewrite"]) if (taskMap[task]) taskMap[task].model = strictTextModel.model;
  if (env.IMAGE_MODEL) {
    for (const task of ["image", "image_edit"]) if (taskMap[task]) taskMap[task].imageModel = env.IMAGE_MODEL;
  } else if (apiSettingsBridge.enabled && apiSettingsBridge.settings?.imageModel) {
    for (const task of ["image", "image_edit"]) if (taskMap[task]) taskMap[task].imageModel = apiSettingsBridge.settings.imageModel;
  }
  providers = {};
  for (const p of config.providers || []) {
    const envKey = p.apiKeyEnv || `MODEL_${String(p.id).toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
    const isText = p.id === "responses";
    const isImage = p.id === "images";
    const useApiSettingsBridge = apiSettingsBridge.enabled && isImage;
    const bridgeSettings = apiSettingsBridge.settings || {};
    providers[p.id] = createProvider({
      ...p,
      protocol: isText ? strictTextModel.protocol : ((isImage && env.IMAGE_PROVIDER_PROTOCOL) || p.protocol),
      baseUrl: isText
        ? strictTextModel.apiUrl
        : ((isImage && env.IMAGE_API_BASE_URL) || (useApiSettingsBridge ? bridgeSettings.baseUrl : p.baseUrl)),
      model: isText
        ? strictTextModel.model
        : ((isImage && env.IMAGE_MODEL) || (useApiSettingsBridge ? bridgeSettings.imageModel || p.model : p.model)),
      reasoningEffort: isText
        ? strictTextModel.reasoningEffort
        : (useApiSettingsBridge ? bridgeSettings.reasoningEffort : p.reasoningEffort),
      apiKey: isText
        ? env.ESG_MODEL_API_KEY
        : ((useApiSettingsBridge ? env[API_MODEL_KEY_ENV] : env[envKey]) || p.apiKey || ""),
    });
  }
  return config;
}

export function getProvider(taskType) {
  const mapping = taskMap[taskType];
  if (!mapping) throw new Error(`未知的任务类型: ${taskType}`);
  const provider = providers[mapping.provider];
  if (!provider) throw new Error(`Provider 未找到: ${mapping.provider}`);
  return { provider, model: mapping.model, imageModel: mapping.imageModel };
}

export async function generate(taskType, messages, options = {}) {
  const { provider, model } = getProvider(taskType);
  const result = await provider.generate(messages, { model, ...options });
  return result;
}

export async function generateImage(taskType, prompt, options = {}) {
  const { provider, imageModel } = getProvider(taskType);
  const result = await provider.generateImage(prompt, { model: imageModel, ...options });
  return result;
}

export async function editImage(taskType, imageBase64, prompt, options = {}) {
  const { provider, imageModel } = getProvider(taskType);
  const result = await provider.editImage(imageBase64, prompt, { model: imageModel, ...options });
  return result;
}

export async function testProvider(taskType) {
  const { provider, model, imageModel } = getProvider(taskType);
  return provider.testConnection({ model: model || imageModel });
}

export function getPricing(taskType) {
  const { provider } = getProvider(taskType);
  return provider.pricing;
}
