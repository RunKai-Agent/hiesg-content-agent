import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const configDir = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_API_SETTINGS_FILES = [
  path.join(configDir, "api-settings.json"),
  path.resolve(configDir, "../../../api-settings.json"),
];

export const API_MODEL_KEY_ENV = "ESG_MODEL_API_KEY";
export const API_SETTINGS_FILES = Object.freeze([...DEFAULT_API_SETTINGS_FILES]);

const safeString = (value, maxLength) => typeof value === "string" ? value.trim().slice(0, maxLength) : "";

function safeBaseUrl(value) {
  const candidate = safeString(value, 500);
  if (!candidate) return "";
  try {
    const url = new URL(candidate);
    if (!/^https?:$/.test(url.protocol)) return "";
    // api-settings.json is non-secret metadata, but never carry userinfo,
    // query parameters, or fragments into the provider configuration.
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

function pickSafeFields(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return Object.freeze({
    provider: safeString(raw.provider, 80),
    baseUrl: safeBaseUrl(raw.baseUrl),
    model: safeString(raw.model, 160),
    imageModel: safeString(raw.imageModel, 160),
    reasoningEffort: safeString(raw.reasoningEffort, 32),
    networkMode: safeString(raw.networkMode, 32),
    disableResponseStorage: raw.disableResponseStorage === true,
    imageSize: safeString(raw.imageSize, 32),
    imageQuality: safeString(raw.imageQuality, 32),
  });
}

/**
 * Read only non-sensitive API metadata. No key, token, Authorization header,
 * or unfiltered JSON field is returned from this function.
 */
export async function readSafeApiSettings(filePath) {
  const candidates = filePath ? [filePath] : DEFAULT_API_SETTINGS_FILES;
  for (const candidate of candidates) {
    try {
      const raw = await fs.readFile(candidate, "utf8");
      return pickSafeFields(JSON.parse(raw.replace(/^\uFEFF/, "")));
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw new Error("api-settings.json 无法解析；请检查非敏感 provider/baseUrl/model 配置格式。");
    }
  }
  return null;
}

/**
 * Resolve whether the bridge may be enabled. The secret is checked only for
 * presence; its value never enters the returned object or a log message.
 */
export async function resolveApiSettingsBridge({ filePath, env = process.env } = {}) {
  const settings = await readSafeApiSettings(filePath);
  const apiKeyConfigured = typeof env?.[API_MODEL_KEY_ENV] === "string" && env[API_MODEL_KEY_ENV].trim().length > 0;
  const settingsUsable = Boolean(settings?.baseUrl && settings?.model);
  const reason = !settings
    ? "settings_missing"
    : !settingsUsable
      ? "settings_incomplete"
      : !apiKeyConfigured
        ? "api_key_missing"
        : "enabled";
  return Object.freeze({
    enabled: settingsUsable && apiKeyConfigured,
    reason,
    apiKeyEnv: API_MODEL_KEY_ENV,
    settings,
  });
}
