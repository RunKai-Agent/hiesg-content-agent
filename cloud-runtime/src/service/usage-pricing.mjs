// Versioned local tariff calculations, not reconciliation with supplier bills.
export const BILLING_PROFILE = 'relay-sol-deepseek-flash-v1';
const PRICING_SOURCE = 'https://api-docs.deepseek.com/quick_start/pricing/';
const HOLIDAY_SOURCE = 'https://www.gov.cn/zhengce/content/202511/content_7047090.htm';
const holidays = new Set();
for (const [start, end] of [['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']]) {
  for (let day = Date.parse(`2026-${start}T00:00:00Z`); day <= Date.parse(`2026-${end}T00:00:00Z`); day += 86400000) holidays.add(new Date(day).toISOString().slice(0, 10));
}
const count = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const first = (...values) => values.find(value => value !== undefined && value !== null);

export function normalizeUsage(raw = {}) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const input = count(first(raw.inputTokens, raw.prompt_tokens, raw.input_tokens));
  const output = count(first(raw.outputTokens, raw.completion_tokens, raw.output_tokens));
  const reportedTotal = count(first(raw.totalTokens, raw.total_tokens));
  const inputTokens = input ?? Math.max(0, (reportedTotal ?? 0) - (output ?? 0));
  const outputTokens = output ?? 0;
  const hitValue = first(raw.cachedInputTokens, raw.prompt_cache_hit_tokens, raw.prompt_tokens_details?.cached_tokens, raw.input_tokens_details?.cached_tokens);
  const missValue = first(raw.uncachedInputTokens, raw.prompt_cache_miss_tokens);
  let hit = count(hitValue), miss = count(missValue);
  let cacheKnown = raw.cacheBreakdownKnown !== false && (hit !== null || miss !== null);
  if ((hitValue !== undefined && hit === null) || (missValue !== undefined && miss === null)) cacheKnown = false;
  if (cacheKnown) {
    hit ??= inputTokens - miss;
    miss ??= inputTokens - hit;
    if (hit < 0 || miss < 0 || hit + miss !== inputTokens) cacheKnown = false;
  }
  return {
    inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
    reportedTotalTokens: raw.reportedTotalTokens ?? reportedTotal,
    cachedInputTokens: cacheKnown ? hit : 0,
    uncachedInputTokens: cacheKnown ? miss : inputTokens,
    cacheBreakdownKnown: cacheKnown,
    usageComplete: raw.usageComplete !== false && input !== null && output !== null && (reportedTotal === null || reportedTotal === inputTokens + outputTokens),
    requestStartedAt: raw.requestStartedAt || '', responseCreatedAt: raw.responseCreatedAt || '', receivedAt: raw.receivedAt || '',
  };
}

export function billingPeriod(at) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) throw new Error('计费时间无效');
  const iso = date.toISOString().slice(0, 10), weekday = date.getUTCDay(), hour = date.getUTCHours() + date.getUTCMinutes() / 60;
  const peakWindow = weekday >= 1 && weekday <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  return { period: peakWindow && !holidays.has(iso) ? 'peak' : 'off_peak', calendarVerified: !peakWindow || date.getUTCFullYear() === 2026, calendarYear: date.getUTCFullYear() };
}

export function profilePricing(env, route, { model, apiUrl } = {}) {
  if (!env.ESG_BILLING_PROFILE) return null;
  if (env.ESG_BILLING_PROFILE !== BILLING_PROFILE) throw new Error('未知的 ESG_BILLING_PROFILE');
  if (env.ESG_BILLING_CURRENCY && env.ESG_BILLING_CURRENCY !== 'USD') throw new Error('当前费率方案使用美元；ESG_BILLING_CURRENCY 必须为 USD');
  const host = new URL(apiUrl).hostname.toLowerCase();
  if (route === 'analysis') {
    if (model !== 'gpt-5.6-sol' || host === 'api.deepseek.com') throw new Error('当前中转费率方案仅适用于 gpt-5.6-sol 中转路由');
    return { profile: BILLING_PROFILE, strategy: 'relay_estimate', input: 1 / 1e6, output: 5 / 1e6, currency: 'USD', rateVersion: 'relay-user-confirmed-20261019', source: '用户确认：输入$1/M、输出$5/M；未知缓存写入加价不计入' };
  }
  if (host !== 'api.deepseek.com' || !['deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-v4.1-flash','deepseek-v4.1-flash-1017'].includes(model)) throw new Error('当前正文费率方案仅适用于 DeepSeek 官方 Flash 路由');
  return { profile: BILLING_PROFILE, strategy: 'deepseek_flash_tariff', input: .15 / 1e6, output: .6 / 1e6, currency: 'USD', rateVersion: 'deepseek-flash-checked-20261019', source: PRICING_SOURCE,
    off_peak: { input: .15 / 1e6, cachedInput: .003 / 1e6, output: .6 / 1e6 }, peak: { input: .3 / 1e6, cachedInput: .006 / 1e6, output: 1.2 / 1e6 } };
}

export function calculateUsageCharge(pricing, raw, now = new Date()) {
  if (!pricing) throw new Error('模型费率未配置，不能记为零费用');
  const usage = normalizeUsage(raw), reasons = [];
  let rates = pricing, period = 'flat', calendarVerified = true, billingAt = usage.requestStartedAt || now.toISOString(), timeBasis = usage.requestStartedAt ? 'request_started' : 'recorded_at';
  const startMs = Date.parse(usage.requestStartedAt), createdMs = Date.parse(usage.responseCreatedAt), endMs = Date.parse(usage.receivedAt);
  if (Number.isFinite(startMs) && Number.isFinite(createdMs) && Number.isFinite(endMs) && createdMs >= startMs - 300000 && createdMs <= endMs + 300000) { billingAt = usage.responseCreatedAt; timeBasis = 'provider_created'; }
  if (!usage.usageComplete) reasons.push('用量字段缺失或不一致');
  if (pricing.strategy === 'deepseek_flash_tariff') {
    const selected = billingPeriod(billingAt); period = selected.period; calendarVerified = selected.calendarVerified;
    rates = pricing[period];
    if (!calendarVerified) reasons.push('该年度节假日日历未核实，工作日高峰窗口按高峰估算');
    if (!usage.cacheBreakdownKnown) reasons.push('缓存细分缺失或不一致，输入按缓存未命中估算');
    if (timeBasis === 'recorded_at') reasons.push('请求计价时间缺失');
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && billingPeriod(startMs).period !== billingPeriod(endMs).period) reasons.push('请求跨越峰谷边界，按记录的计价时间估算');
  } else if (pricing.strategy === 'relay_estimate') {
    reasons.push('中转按总输入/输出估算，未查询缓存账单，未知缓存写入加价未计入');
  } else reasons.push('按配置单价估算');
  const splitCache = pricing.strategy === 'deepseek_flash_tariff' && usage.cacheBreakdownKnown;
  const inputCost = splitCache ? usage.uncachedInputTokens * rates.input + usage.cachedInputTokens * rates.cachedInput : usage.inputTokens * rates.input;
  const cost = Number((inputCost + usage.outputTokens * rates.output).toFixed(12));
  return { cost, snapshot: {
    currency: pricing.currency || '部署计价单位', calculation_mode: pricing.strategy || 'configured_estimate', estimated: reasons.length > 0, estimate_reasons: reasons,
    input_price_per_token: rates.input, output_price_per_token: rates.output, cached_input_price_per_token: rates.cachedInput ?? null,
    input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cached_input_tokens: usage.cacheBreakdownKnown ? usage.cachedInputTokens : null,
    uncached_input_tokens: usage.cacheBreakdownKnown ? usage.uncachedInputTokens : null, cache_breakdown_known: usage.cacheBreakdownKnown,
    reported_total_tokens: usage.reportedTotalTokens, usage_complete: usage.usageComplete, period, calendar_verified: calendarVerified,
    billing_at: billingAt, time_basis: timeBasis, request_started_at: usage.requestStartedAt, response_created_at: usage.responseCreatedAt, received_at: usage.receivedAt,
    pricing_profile: pricing.profile || '', tariff_version: pricing.rateVersion || '', pricing_source: pricing.source || 'deployment-config',
    ...(pricing.strategy === 'deepseek_flash_tariff' ? { holiday_source: HOLIDAY_SOURCE, holiday_calendar_version: 'CN-2026-state-council-20251104' } : {}),
  } };
}
