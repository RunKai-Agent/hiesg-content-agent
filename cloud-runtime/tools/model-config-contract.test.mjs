import assert from "node:assert/strict";
import test from "node:test";
import {
  STRICT_TEXT_MODEL_ENV,
  getProvider,
  loadModelConfig,
  validateStrictTextModelEnv,
} from "../src/service/model-service.mjs";

const PLACEHOLDER_ENV = Object.freeze({
  ESG_MODEL_API_URL: "https://worldclaw.example.test/v1/chat/completions",
  ESG_MODEL_API_KEY: "placeholder-key-not-for-network-use",
  ESG_MODEL_NAME: "placeholder-esg-model",
  ESG_MODEL_PROTOCOL: "chat",
  ESG_MODEL_REASONING_EFFORT: "xhigh",
});

test("strict ESG model config requires the four deployment variables without exposing the key", () => {
  assert.deepEqual(STRICT_TEXT_MODEL_ENV, [
    "ESG_MODEL_API_URL",
    "ESG_MODEL_API_KEY",
    "ESG_MODEL_NAME",
    "ESG_MODEL_PROTOCOL",
  ]);
  assert.throws(
    () => validateStrictTextModelEnv({ ESG_MODEL_API_URL: PLACEHOLDER_ENV.ESG_MODEL_API_URL }),
    error => error instanceof Error
      && /ESG_MODEL_API_KEY/.test(error.message)
      && /不会回退到旧 Provider/.test(error.message)
      && !error.message.includes(PLACEHOLDER_ENV.ESG_MODEL_API_KEY),
  );
});

test("placeholder ESG config resolves the commercial model and ignores legacy provider variables", async () => {
  const env = {
    ...PLACEHOLDER_ENV,
    TEXT_API_BASE_URL: "https://legacy.example.test/v1/chat/completions",
    TEXT_MODEL: "legacy-model",
    TEXT_PROVIDER_PROTOCOL: "responses",
    TEXT_REASONING_EFFORT: "low",
    OPENAI_BASE_URL: "https://legacy.example.test/v1",
    OPENAI_REASONING_EFFORT: "low",
  };
  const metadata = validateStrictTextModelEnv(env);
  assert.deepEqual(metadata, {
    apiUrl: PLACEHOLDER_ENV.ESG_MODEL_API_URL,
    model: PLACEHOLDER_ENV.ESG_MODEL_NAME,
    protocol: "chat",
    reasoningEffort: "xhigh",
    apiKeyConfigured: true,
  });

  await loadModelConfig({ env });
  const configured = getProvider("draft");
  assert.equal(configured.provider.id, "responses");
  assert.equal(configured.provider.protocol, "chat");
  assert.equal(configured.provider.baseUrl, PLACEHOLDER_ENV.ESG_MODEL_API_URL);
  assert.equal(configured.model, PLACEHOLDER_ENV.ESG_MODEL_NAME);
  assert.equal(configured.provider.model, PLACEHOLDER_ENV.ESG_MODEL_NAME);
  assert.equal(configured.provider.reasoningEffort, "xhigh");
  assert.equal(configured.provider.apiKey, PLACEHOLDER_ENV.ESG_MODEL_API_KEY);
});

test("strict validation rejects an endpoint/protocol mismatch and invalid reasoning effort", () => {
  assert.throws(
    () => validateStrictTextModelEnv({ ...PLACEHOLDER_ENV, ESG_MODEL_PROTOCOL: "responses" }),
    /必须以 \/v1\/responses 结尾/,
  );
  assert.throws(
    () => validateStrictTextModelEnv({ ...PLACEHOLDER_ENV, ESG_MODEL_REASONING_EFFORT: "experimental" }),
    /ESG_MODEL_REASONING_EFFORT 不受支持/,
  );
});

test("strict ESG model config defaults to low reasoning for faster generation", () => {
  const { ESG_MODEL_REASONING_EFFORT: _omitted, ...env } = PLACEHOLDER_ENV;
  const metadata = validateStrictTextModelEnv(env);
  assert.equal(metadata.reasoningEffort, "low");
});
