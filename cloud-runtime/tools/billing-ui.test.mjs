import test from 'node:test';
import assert from 'node:assert/strict';

test('真实账户页显示中转估算、DeepSeek用量计价及极小费用，不向外部发请求', { skip: process.env.BILLING_BROWSER_TEST !== '1', timeout: 30000 }, async () => {
  assert.equal(process.env.PG_DATABASE, 'verify_db'); assert.match(process.env.PG_HOST || '', /^\/tmp\/hiesg-verify\./);
  const [{ default: pool }, { default: bcrypt }, { chromium }, service, accounting] = await Promise.all([import('../src/db/pool.mjs'), import('bcryptjs'), import('playwright'), import('../src/service/model-service.mjs'), import('../src/service/accounting-service.mjs')]);
  let browser;
  try {
    const password = 'local-billing-test', username = 'billing_ui_' + Date.now();
    const user = (await pool.query("INSERT INTO users(username,password_hash,role) VALUES($1,$2,'employee') RETURNING id", [username, await bcrypt.hash(password, 4)])).rows[0];
    await service.loadModelConfig({ env: { ESG_BILLING_PROFILE: 'relay-sol-deepseek-flash-v1', ESG_BILLING_CURRENCY: 'USD', ESG_MODEL_API_URL: 'https://relay.example/v1/responses', ESG_MODEL_API_KEY: 'test-only', ESG_MODEL_NAME: 'gpt-5.6-sol', ESG_MODEL_PROTOCOL: 'responses', ESG_DRAFT_API_KEY: 'test-only' } });
    await accounting.recordUsage(user.id, 'chat', { inputTokens: 50, outputTokens: 10 });
    await accounting.recordUsage(user.id, 'draft', { prompt_tokens: 1, completion_tokens: 0, total_tokens: 1, prompt_cache_hit_tokens: 1, prompt_cache_miss_tokens: 0, requestStartedAt: '2026-10-19T04:01:00Z', receivedAt: '2026-10-19T04:02:00Z' });
    const auth = await fetch('http://127.0.0.1:4173/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) }).then(response => response.json());
    assert.ok(auth.ok);
    browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await context.addInitScript(token => sessionStorage.setItem('chengjian_token', token), auth.token);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:4173/account');
    await page.locator('.usage-fee-note').first().waitFor();
    const rows = await page.locator('tbody').innerText();
    assert.match(rows, /0\.000000003/);
    assert.match(rows, /中转估算（未含未知缓存写入加价）/);
    assert.match(rows, /DeepSeek按用量计价 · 非高峰/);
    assert.match(rows, /缓存命中 1 \/ 未命中 0/);
    assert.doesNotMatch(rows, /test-only/);
    if (process.env.BILLING_EVIDENCE_DIR) await page.screenshot({ path: process.env.BILLING_EVIDENCE_DIR + '/billing-desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.BILLING_EVIDENCE_DIR) await page.screenshot({ path: process.env.BILLING_EVIDENCE_DIR + '/billing-mobile.png' });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await pool.end(); }
});
