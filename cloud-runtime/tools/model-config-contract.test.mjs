import assert from "node:assert/strict";
import test from "node:test";
import {
  STRICT_TEXT_MODEL_ENV,
  getProvider,
  loadModelConfig,
  resolveDraftModelConfig,
  resolveTextModelConfig,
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

test("legacy cloud text config is accepted as a migration bridge", async () => {
  const env = {
    TEXT_API_BASE_URL: "https://api.kensoft.top",
    RESPONSES_API_KEY: "legacy-test-key",
    TEXT_MODEL: "gpt-5.5",
    TEXT_PROVIDER_PROTOCOL: "chat",
    TEXT_REASONING_EFFORT: "low",
  };
  const resolved = resolveTextModelConfig(env);
  assert.equal(resolved.source, "legacy-compatible");
  assert.equal(resolved.apiUrl, "https://api.kensoft.top/v1/chat/completions");
  assert.equal(resolved.protocol, "chat");
  await loadModelConfig({ env });
  const configured = getProvider("draft");
  assert.equal(configured.provider.protocol, "chat");
  assert.equal(configured.provider.apiKey, "legacy-test-key");
  assert.equal(configured.provider.model, "gpt-5.5");
});

test("dedicated DeepSeek Flash route only replaces draft and rewrite", async () => {
  const env = {
    ...PLACEHOLDER_ENV,
    ESG_DRAFT_API_KEY: "deepseek-test-key",
  };
  const draft = resolveDraftModelConfig(env);
  assert.equal(draft.apiUrl, "https://api.deepseek.com/chat/completions");
  assert.equal(draft.model, "deepseek-v4-flash");
  assert.equal(draft.thinkingMode, "disabled");

  await loadModelConfig({ env });
  assert.equal(getProvider("chat").provider.id, "responses");
  assert.equal(getProvider("chat").model, PLACEHOLDER_ENV.ESG_MODEL_NAME);
  assert.equal(getProvider("draft").provider.id, "draft-fast");
  assert.equal(getProvider("draft").model, "deepseek-v4-flash");
  assert.equal(getProvider("draft").provider.thinkingMode, "disabled");
  assert.equal(getProvider("rewrite").provider.id, "draft-fast");
});

test("dedicated draft route rejects partial non-secret configuration without a key", () => {
  assert.throws(
    () => resolveDraftModelConfig({ ESG_DRAFT_MODEL: "deepseek-v4-flash" }),
    error => error instanceof Error && /ESG_MODEL_API_KEY/.test(error.message),
  );
});
