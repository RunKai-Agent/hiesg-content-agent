import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readSafeApiSettings, resolveApiSettingsBridge } from "../src/config/api-settings-bridge.mjs";

test("api-settings bridge 只保留非敏感字段并移除 URL 中的认证信息", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-api-settings-bridge-"));
  const filePath = path.join(tempRoot, "api-settings.json");
  try {
    await writeFile(filePath, JSON.stringify({
      provider: "custom",
      baseUrl: "https://example.test/v1?api_key=do-not-return",
      model: "gpt-test",
      imageModel: "image-test",
      apiKey: "do-not-return",
      password: "do-not-return",
      nestedSecret: { token: "do-not-return" },
    }), "utf8");
    const safe = await readSafeApiSettings(filePath);
    assert.deepEqual(safe, {
      provider: "custom",
      baseUrl: "https://example.test/v1",
      model: "gpt-test",
      imageModel: "image-test",
      reasoningEffort: "",
      networkMode: "",
      disableResponseStorage: false,
      imageSize: "",
      imageQuality: "",
    });
    assert.equal(Object.hasOwn(safe, "apiKey"), false);
    assert.equal(Object.hasOwn(safe, "password"), false);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("api-settings bridge 只检查 ESG_MODEL_API_KEY 是否存在，不返回密钥值", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "esg-api-settings-bridge-"));
  const filePath = path.join(tempRoot, "api-settings.json");
  try {
    await writeFile(filePath, JSON.stringify({ provider: "custom", baseUrl: "https://example.test", model: "gpt-test" }), "utf8");
    const enabled = await resolveApiSettingsBridge({ filePath, env: { ESG_MODEL_API_KEY: "unit-test-key" } });
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.reason, "enabled");
    assert.equal(enabled.apiKeyEnv, "ESG_MODEL_API_KEY");
    assert.equal(Object.hasOwn(enabled, "apiKey"), false);
    assert.equal(Object.hasOwn(enabled.settings, "apiKey"), false);

    const disabled = await resolveApiSettingsBridge({ filePath, env: {} });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.reason, "api_key_missing");
    assert.equal(Object.hasOwn(disabled, "apiKey"), false);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
