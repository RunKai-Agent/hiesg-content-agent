import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProvider } from "../adapter/provider-factory.mjs";
import { API_MODEL_KEY_ENV, resolveApiSettingsBridge } from "../config/api-settings-bridge.mjs";
import { profilePricing } from './usage-pricing.mjs';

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

export const DRAFT_TEXT_MODEL_ENV = Object.freeze([
  "ESG_DRAFT_API_URL",
  "ESG_DRAFT_API_KEY",
  "ESG_DRAFT_MODEL",
  "ESG_DRAFT_PROTOCOL",
]);

const VALID_PROTOCOLS = Object.freeze(["chat", "responses"]);
export function configuredPricing(env, prefix, fallback) {
  const input = env[`${prefix}_INPUT_PRICE_PER_TOKEN`], output = env[`${prefix}_OUTPUT_PRICE_PER_TOKEN`];
  if (input === undefined && output === undefined) return fallback;
  if (input === undefined || output === undefined || !String(input).trim() || !String(output).trim() || !Number.isFinite(Number(input)) || !Number.isFinite(Number(output)) || Number(input) < 0 || Number(output) < 0) throw new Error(`${prefix} 定价必须同时提供非负的每 Token 输入和输出单价`);
  return { input: Number(input), output: Number(output), currency: env.ESG_BILLING_CURRENCY || "部署计价单位" };
}
const VALID_REASONING_EFFORTS = Object.freeze(["none", "low", "medium", "high", "xhigh"]);

function firstValue(env, names) {
  for (const name of names) {
    const value = String(env?.[name] || "").trim();
    if (value) return value;
  }
  return "";
}

function completeLegacyEndpoint(baseUrl, protocol) {
  const value = String(baseUrl || "").trim().replace(/\/$/, "");
  if (!value) return "";
  if (protocol === "chat" && /\/v1\/chat\/completions$/i.test(value)) return value;
  if (protocol === "responses" && /\/v1\/responses$/i.test(value)) return value;
  const suffix = protocol === "chat" ? "chat/completions" : "responses";
  return /\/v1$/i.test(value) ? `${value}/${suffix}` : `${value}/v1/${suffix}`;
}

function validateTextModelValues({ apiUrl, apiKey, model, protocol, reasoningEffort, source }) {
  const missing = [
    ["ESG_MODEL_API_URL", apiUrl],
    ["ESG_MODEL_API_KEY", apiKey],
    ["ESG_MODEL_NAME", model],
    ["ESG_MODEL_PROTOCOL", protocol],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error(`严格模型配置缺失：${missing.join("、")}；服务不会回退到本地兜底稿。`);
  const normalizedProtocol = String(protocol).trim().toLowerCase();
  if (!VALID_PROTOCOLS.includes(normalizedProtocol)) {
    throw new Error(`模型协议不受支持：${normalizedProtocol}；仅支持 chat 或 responses。`);
  }
  const normalizedUrl = String(apiUrl).trim().replace(/\/$/, "");
  const expectedSuffix = normalizedProtocol === "chat" ? /\/(?:v1\/)?chat\/completions$/i : /\/v1\/responses$/i;
  if (!expectedSuffix.test(normalizedUrl)) {
    const expected = normalizedProtocol === "chat" ? "/v1/chat/completions" : "/v1/responses";
    throw new Error(`模型接口地址与协议不一致：${normalizedProtocol} 必须以 ${expected} 结尾。`);
  }
  const normalizedReasoning = String(reasoningEffort || "low").trim().toLowerCase();
  if (!VALID_REASONING_EFFORTS.includes(normalizedReasoning)) {
    throw new Error(`推理强度不受支持：${normalizedReasoning}；仅支持 ${VALID_REASONING_EFFORTS.join("、")}。`);
  }
  return Object.freeze({
    apiUrl: normalizedUrl,
    apiKey,
    model: String(model).trim(),
    protocol: normalizedProtocol,
    reasoningEffort: normalizedReasoning,
    source,
    apiKeyConfigured: true,
  });
}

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
  const expectedSuffix = protocol === "chat" ? /\/(?:v1\/)?chat\/completions$/i : /\/v1\/responses$/i;
  if (!expectedSuffix.test(apiUrl)) {
    const expected = protocol === "chat" ? "/v1/chat/completions" : "/v1/responses";
    throw new Error(`ESG_MODEL_API_URL 与 ESG_MODEL_PROTOCOL 不一致：${protocol} 必须以 ${expected} 结尾。`);
  }
  const reasoningEffort = String(env.ESG_MODEL_REASONING_EFFORT || "low").trim().toLowerCase();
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

/**
 * Keep the deployed service compatible with the configuration names used by
 * the previously working cloud runtime. ESG_* remains preferred; the legacy
 * TEXT_* / RESPONSES_API_KEY names are accepted only as a migration bridge.
 */
export function resolveTextModelConfig(env = process.env) {
  const strictValues = {
    apiUrl: firstValue(env, ["ESG_MODEL_API_URL"]),
    apiKey: firstValue(env, ["ESG_MODEL_API_KEY"]),
    model: firstValue(env, ["ESG_MODEL_NAME"]),
    protocol: firstValue(env, ["ESG_MODEL_PROTOCOL"]),
  };
  if (strictValues.apiUrl && strictValues.apiKey && strictValues.model && strictValues.protocol) {
    return { ...validateStrictTextModelEnv(env), source: "strict" };
  }

  const legacyValues = {
    apiUrl: completeLegacyEndpoint(firstValue(env, ["TEXT_API_BASE_URL"]), firstValue(env, ["TEXT_PROVIDER_PROTOCOL"]).toLowerCase()),
    apiKey: firstValue(env, ["RESPONSES_API_KEY", "TEXT_API_KEY"]),
    model: firstValue(env, ["TEXT_MODEL"]),
    protocol: firstValue(env, ["TEXT_PROVIDER_PROTOCOL"]),
    reasoningEffort: firstValue(env, ["TEXT_REASONING_EFFORT", "OPENAI_REASONING_EFFORT"]) || "low",
  };
  if (legacyValues.apiUrl || legacyValues.apiKey || legacyValues.model || legacyValues.protocol) {
    return validateTextModelValues({ ...legacyValues, source: "legacy-compatible" });
  }
  return validateStrictTextModelEnv(env);
}

/**
 * Optionally route disclosure drafting and quality rewrites to a dedicated
 * fast model.  Document analysis remains on the primary ESG_MODEL_* route.
 * Supplying only the secret is sufficient for the official DeepSeek Flash
 * defaults; non-secret values can still be overridden by deployment config.
 */
export function resolveDraftModelConfig(env = process.env) {
  const requested = DRAFT_TEXT_MODEL_ENV.some(name => String(env?.[name] || "").trim());
  if (!requested) return null;
  const apiUrl = firstValue(env, ["ESG_DRAFT_API_URL"]) || "https://api.deepseek.com/chat/completions";
  const apiKey = firstValue(env, ["ESG_DRAFT_API_KEY"]);
  const model = firstValue(env, ["ESG_DRAFT_MODEL"]) || "deepseek-v4-flash";
  const protocol = firstValue(env, ["ESG_DRAFT_PROTOCOL"]) || "chat";
  const reasoningEffort = firstValue(env, ["ESG_DRAFT_REASONING_EFFORT"]) || "low";
  const thinkingMode = firstValue(env, ["ESG_DRAFT_THINKING_MODE"]) || "disabled";
  if (!["enabled", "disabled"].includes(thinkingMode)) throw new Error("ESG_DRAFT_THINKING_MODE 仅支持 enabled 或 disabled。");
  const validated = validateTextModelValues({ apiUrl, apiKey, model, protocol, reasoningEffort, source: "draft-dedicated" });
  return Object.freeze({ ...validated, thinkingMode });
}

export async function loadModelConfig({ env = process.env } = {}) {
  const strictTextModel = resolveTextModelConfig(env);
  const draftTextModel = resolveDraftModelConfig(env);
  if (env.ESG_BILLING_PROFILE && !draftTextModel) throw new Error('当前计费方案要求配置 DeepSeek 专用正文路由 ESG_DRAFT_API_KEY');
  const textModelApiKey = firstValue(env, ["ESG_MODEL_API_KEY", "RESPONSES_API_KEY", "TEXT_API_KEY"]);
  const raw = await fs.readFile(CONFIG_FILE, "utf8");
  config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  config.textModelSource = strictTextModel.source || "strict";
  config.draftTextModelSource = draftTextModel?.source || "shared-with-analysis";
  taskMap = structuredClone(config.taskModelMap || {});
  const apiSettingsBridge = await resolveApiSettingsBridge({ env }).catch(() => ({ enabled: false, settings: null }));
  // ESG_* is the preferred source. The resolved migration bridge is retained
  // here so a previously working cloud deployment keeps its text API while
  // its environment variables are renamed in a controlled release.
  if (taskMap.chat) taskMap.chat.model = strictTextModel.model;
  for (const task of ["draft", "rewrite"]) if (taskMap[task]) {
    taskMap[task].model = draftTextModel?.model || strictTextModel.model;
    if (draftTextModel) taskMap[task].provider = "draft-fast";
  }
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
      pricing: isText ? (profilePricing(env, 'analysis', strictTextModel) || configuredPricing(env, "ESG_MODEL", p.pricing)) : p.pricing,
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
        ? textModelApiKey
        : ((useApiSettingsBridge ? env[API_MODEL_KEY_ENV] : env[envKey]) || p.apiKey || ""),
    });
    if (isText && draftTextModel) {
      const pricing = profilePricing(env, 'draft', draftTextModel) || configuredPricing(env, "ESG_DRAFT", draftTextModel.model === strictTextModel.model ? providers[p.id].pricing : null);
      providers["draft-fast"] = createProvider({
        ...p,
        pricing,
        id: "draft-fast",
        protocol: draftTextModel.protocol,
        baseUrl: draftTextModel.apiUrl,
        model: draftTextModel.model,
        reasoningEffort: draftTextModel.reasoningEffort,
        thinkingMode: draftTextModel.thinkingMode,
        apiKey: draftTextModel.apiKey,
      });
      providers["draft-fast"].pricing = pricing;
    }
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

/**
 * Return non-secret runtime metadata for the authenticated diagnostics page.
 * Never expose the endpoint or key: the useful distinction here is whether the
 * strict text model was loaded and which task/model/protocol will be used.
 */
export function getModelRuntimeStatus() {
  const textTasks = ["chat", "draft", "rewrite"];
  if (!providers || !taskMap) {
    return Object.freeze({ loaded: false, textModelConfigured: false, tasks: {} });
  }
  const tasks = Object.fromEntries(textTasks.map(task => {
    const mapping = taskMap[task] || {};
    const provider = providers[mapping.provider];
    return [task, {
      providerId: provider?.id || mapping.provider || "",
      model: mapping.model || provider?.model || "",
      protocol: provider?.protocol || "",
      reasoningEffort: provider?.reasoningEffort || "",
      thinkingMode: provider?.thinkingMode || "",
      billingProfile: provider?.pricing?.profile || '',
      billingMode: provider?.pricing?.strategy || 'configured_estimate',
      billingCurrency: provider?.pricing?.currency || '',
    }];
  }));
  const draft = tasks.draft || {};
  return Object.freeze({
    loaded: true,
    textModelConfigured: Boolean(draft.providerId && draft.model && draft.protocol),
    configurationSource: config?.textModelSource || "strict",
    draftConfigurationSource: config?.draftTextModelSource || "shared-with-analysis",
    tasks,
  });
}

export async function generate(taskType, messages, options = {}) {
  getPricing(taskType);
  const { provider, model } = getProvider(taskType);
  const result = await provider.generate(messages, { model, ...options });
  return result;
}

export async function generateWithTools(taskType, messages, tools = [], options = {}) {
  getPricing(taskType);
  const { provider, model } = getProvider(taskType);
  const result = await provider.generateWithTools(messages, tools, { model, ...options });
  return result;
}

export function getProviderCapabilities(taskType) {
  const { provider } = getProvider(taskType);
  return provider.getCapabilities();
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
  if (!provider.pricing) throw new Error("快速填报模型与主模型不同，请配置 ESG_DRAFT_INPUT_PRICE_PER_TOKEN 和 ESG_DRAFT_OUTPUT_PRICE_PER_TOKEN（与费用额度使用同一币种），不能沿用主模型费率。");
  return provider.pricing;
}
