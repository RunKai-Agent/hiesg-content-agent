import test from 'node:test';
import assert from 'node:assert/strict';
import { BILLING_PROFILE, profilePricing, normalizeUsage, billingPeriod, calculateUsageCharge } from '../src/service/usage-pricing.mjs';
import { ModelAdapter } from '../src/adapter/model-adapter.mjs';
import { ChatProvider } from '../src/adapter/providers/chat.mjs';
import { ResponsesProvider } from '../src/adapter/providers/responses.mjs';
import http from 'node:http';
import { loadModelConfig, getProvider, getPricing } from '../src/service/model-service.mjs';

const env = { ESG_BILLING_PROFILE: BILLING_PROFILE, ESG_BILLING_CURRENCY: 'USD' };
const ds = profilePricing(env, 'draft', { model: 'deepseek-v4-flash', apiUrl: 'https://api.deepseek.com/chat/completions' });
const relay = profilePricing(env, 'analysis', { model: 'gpt-5.6-sol', apiUrl: 'https://relay.example/v1/responses' });
const usage = { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60, prompt_cache_hit_tokens: 30, prompt_cache_miss_tokens: 20, requestStartedAt: '2026-10-19T04:01:00Z', receivedAt: '2026-10-19T04:02:00Z' };

test('缓存包含在输入内，零命中有效，多种字段均兼容且归一化幂等', () => {
  const normalized = normalizeUsage(usage);
  assert.equal(normalized.totalTokens, 60);
  assert.equal(normalized.cachedInputTokens, 30);
  assert.deepEqual(normalizeUsage(normalized), normalized);
  assert.equal(normalizeUsage({ prompt_tokens: 5, completion_tokens: 2, prompt_cache_hit_tokens: 0 }).cacheBreakdownKnown, true);
  assert.equal(normalizeUsage({ input_tokens: 5, output_tokens: 2, input_tokens_details: { cached_tokens: 4 } }).uncachedInputTokens, 1);
  assert.equal(normalizeUsage({ ...usage, prompt_cache_miss_tokens: 25 }).cacheBreakdownKnown, false);
  assert.equal(normalizeUsage({ ...usage, prompt_cache_hit_tokens: -1 }).cacheBreakdownKnown, false);
  assert.equal(normalizeUsage(null).usageComplete, false);
});

test('UTC半开区间、周末、国庆春节和调休周六；未来日历不得冒充已核实', () => {
  for (const [time, expected] of [['00:59:59','off_peak'],['01:00:00','peak'],['03:59:59','peak'],['04:00:00','off_peak'],['06:00:00','peak'],['09:59:59','peak'],['10:00:00','off_peak']]) assert.equal(billingPeriod(`2026-10-19T${time}Z`).period, expected);
  for (const date of ['2026-10-17','2026-10-01','2026-02-23','2026-10-10']) assert.equal(billingPeriod(`${date}T02:00:00Z`).period, 'off_peak');
  assert.equal(billingPeriod('2027-01-04T02:00:00Z').calendarVerified, false);
  assert.equal(billingPeriod('2027-01-04T12:00:00Z').calendarVerified, true);
});

test('DeepSeek实际缓存分摊，不重复计输入；高峰两倍；0输出与极小费用保留', () => {
  const off = calculateUsageCharge(ds, usage);
  assert.equal(off.cost, .00000909);
  assert.equal(off.snapshot.estimated, false);
  const peak = calculateUsageCharge(ds, { ...usage, requestStartedAt: '2026-10-19T02:01:00Z', receivedAt: '2026-10-19T02:02:00Z' });
  assert.equal(peak.cost, off.cost * 2);
  assert.equal(peak.snapshot.period, 'peak');
  assert.equal(calculateUsageCharge(ds, { ...usage, prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, prompt_cache_hit_tokens: 1, prompt_cache_miss_tokens: 0 }).cost, .000000003);
});

test('缺失或矛盾缓存、跨峰谷、未核实日历都保留估算标记', () => {
  const missing = calculateUsageCharge(ds, { inputTokens: 50, outputTokens: 10, requestStartedAt: usage.requestStartedAt, receivedAt: usage.receivedAt });
  assert.equal(missing.cost, .0000135);
  assert.equal(missing.snapshot.estimated, true);
  assert.equal(missing.snapshot.cached_input_tokens, null);
  assert.equal(calculateUsageCharge(ds, { ...usage, requestStartedAt: '2026-10-19T03:59:00Z', receivedAt: '2026-10-19T04:01:00Z' }).snapshot.estimated, true);
  assert.equal(calculateUsageCharge(ds, { ...usage, requestStartedAt: '2027-01-04T02:00:00Z', receivedAt: '2027-01-04T02:01:00Z' }).snapshot.estimated, true);
});

test('中转仅总输入×$1/M＋输出×$5/M，不猜缓存写入、不应用命中折扣', () => {
  const a = calculateUsageCharge(relay, usage);
  const b = calculateUsageCharge(relay, { ...usage, cache_creation_input_tokens: 50000 });
  assert.equal(a.cost, .0001);
  assert.equal(b.cost, a.cost);
  assert.equal(a.snapshot.calculation_mode, 'relay_estimate');
  assert.equal(a.snapshot.estimated, true);
  assert.match(a.snapshot.estimate_reasons.join(''), /未知缓存写入加价未计入/);
});

test('配置绑定模型与官方端点，不错误套价给Pro/第三方；旧配置可继续使用', async () => {
  assert.throws(() => profilePricing(env, 'draft', { model: 'deepseek-v4-pro', apiUrl: 'https://api.deepseek.com/chat/completions' }));
  assert.throws(() => profilePricing(env, 'draft', { model: 'deepseek-flash', apiUrl: 'https://relay.example/v1/chat/completions' }));
  assert.throws(() => profilePricing({ ...env, ESG_BILLING_CURRENCY: 'CNY' }, 'analysis', { model: 'gpt-5.6-sol', apiUrl: 'https://relay.example/v1/responses' }));
  await loadModelConfig({ env: { ...env, ESG_MODEL_API_URL: 'https://relay.example/v1/responses', ESG_MODEL_API_KEY: 'test', ESG_MODEL_NAME: 'gpt-5.6-sol', ESG_MODEL_PROTOCOL: 'responses', ESG_DRAFT_API_KEY: 'test' } });
  assert.equal(getPricing('chat').strategy, 'relay_estimate');
  assert.equal(getPricing('draft').strategy, 'deepseek_flash_tariff');
  assert.equal(getProvider('chat').model, 'gpt-5.6-sol');
  assert.equal(new ModelAdapter({ pricing: { input: .01, output: .02 } }).calculateCost({ inputTokens: 2, outputTokens: 3 }), .08);
});

test('真实适配器返回缓存与时间元数据，不额外发起账单接口请求', async () => {
  const provider = new ChatProvider({ id: 'test', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', pricing: ds });
  let calls = 0;
  provider._fetch = async () => { calls++; return { created: Math.floor(Date.now() / 1000), choices: [{ message: { content: '正文' } }], usage }; };
  const result = await provider.generate([{ role: 'user', content: 'test' }]);
  assert.equal(calls, 1);
  assert.equal(result.usage.cachedInputTokens, 30);
  assert.equal(result.usage.totalTokens, 60);
  assert.ok(result.usage.requestStartedAt && result.usage.receivedAt && result.usage.responseCreatedAt);
});

test('中转Responses通道保留用量元数据，但不额外查询缓存账单', async () => {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    calls++; for await (const chunk of req) { /* consume local test body */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: 'gpt-5.6-sol', created_at: Math.floor(Date.now() / 1000), output_text: '资料摘要', usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60, input_tokens_details: { cached_tokens: 30 } } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const provider = new ResponsesProvider({ id: 'test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'gpt-5.6-sol', pricing: relay });
    const result = await provider.generate([{ role: 'user', content: '资料' }]);
    assert.equal(calls, 1);
    assert.equal(result.usage.cachedInputTokens, 30);
    assert.equal(provider.calculateCharge(result.usage).cost, .0001);
    assert.equal(result.text, '资料摘要');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
