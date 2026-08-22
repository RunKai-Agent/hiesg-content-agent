import fs from "node:fs/promises";
import path from "node:path";
import { createProvider } from "../adapter/provider-factory.mjs";

const CONFIG_FILE = path.join(path.dirname(path.dirname(path.dirname(new URL(import.meta.url).pathname))), "src/config/model-providers.json");

let providers = null;
let taskMap = null;
let config = null;

export async function loadModelConfig() {
  const raw = await fs.readFile(CONFIG_FILE, "utf8");
  config = JSON.parse(raw.replace(/^\uFEFF/, ""));
  taskMap = structuredClone(config.taskModelMap || {});
  if (process.env.TEXT_MODEL) {
    for (const task of ["chat", "draft", "rewrite"]) if (taskMap[task]) taskMap[task].model = process.env.TEXT_MODEL;
  }
  if (process.env.IMAGE_MODEL) {
    for (const task of ["image", "image_edit"]) if (taskMap[task]) taskMap[task].imageModel = process.env.IMAGE_MODEL;
  }
  providers = {};
  for (const p of config.providers || []) {
    const envKey = p.apiKeyEnv || `MODEL_${String(p.id).toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
    const isText = p.id === "responses";
    const isImage = p.id === "images";
    providers[p.id] = createProvider({
      ...p,
      protocol: (isText && process.env.TEXT_PROVIDER_PROTOCOL) || (isImage && process.env.IMAGE_PROVIDER_PROTOCOL) || p.protocol,
      baseUrl: (isText && process.env.TEXT_API_BASE_URL) || (isImage && process.env.IMAGE_API_BASE_URL) || p.baseUrl,
      model: (isText && process.env.TEXT_MODEL) || (isImage && process.env.IMAGE_MODEL) || p.model,
      apiKey: process.env[envKey] || p.apiKey || "",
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
