import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

test('员工指引由服务端保存、只迁移一次、跨设备及客户不重播', { skip: process.env.ONBOARDING_INTEGRATION_DB !== '1', timeout: 60000 }, async () => {
  assert.equal(process.env.PG_DATABASE, 'verify_db');
  assert.match(process.env.PG_HOST || '', /^\/tmp\/hiesg-verify\./);
  process.env.JWT_SECRET = 'onboarding-isolated-test-only';
  const [{ default: pool }, { default: bcrypt }, { default: express }, { chromium }, { ensureOnboardingSchema }] = await Promise.all([
    import('../src/db/pool.mjs'), import('bcryptjs'), import('express'), import('playwright'), import('../src/db/onboarding-schema.mjs'),
  ]);
  let browser, server;
  const password = 'isolated-guide-password';
  const hash = await bcrypt.hash(password, 4), prefix = 'guide_' + Date.now();
  const makeStaff = async (name, logged = false) => (await pool.query("INSERT INTO users(username,password_hash,role,last_login_at) VALUES($1,$2,'staff',CASE WHEN $3 THEN NOW() ELSE NULL END) RETURNING *", [prefix + name, hash, logged])).rows[0];
  const clientFor = async (staff, name) => (await pool.query("INSERT INTO users(username,password_hash,role,manager_user_id,login_enabled) VALUES($1,$2,'client',$3,FALSE) RETURNING *", [prefix + name, hash, staff.id])).rows[0];
  try {
    await pool.query('ALTER TABLE users DROP COLUMN onboarding_completed_at');
    const old = await makeStaff('_old', true), fresh = await makeStaff('_fresh');
    await ensureOnboardingSchema(pool);
    assert.ok((await pool.query('SELECT onboarding_completed_at FROM users WHERE id=$1', [old.id])).rows[0].onboarding_completed_at);
    assert.equal((await pool.query('SELECT onboarding_completed_at FROM users WHERE id=$1', [fresh.id])).rows[0].onboarding_completed_at, null);
    await pool.query('UPDATE users SET last_login_at=NOW() WHERE id=$1', [fresh.id]);
    await ensureOnboardingSchema(pool);
    assert.equal((await pool.query('SELECT onboarding_completed_at FROM users WHERE id=$1', [fresh.id])).rows[0].onboarding_completed_at, null, '后续启动不能把已登录的新员工自动标成完成');
    const staff = await makeStaff('_staff'), other = await makeStaff('_other');
    const [{ default: auth }, { default: staffRoutes }, { default: filing }] = await Promise.all([import('../src/routes/auth.mjs'), import('../src/routes/staff.mjs'), import('../src/routes/filing.mjs')]);
    const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const source = await readFile(path.join(runtime, 'src/server/server.mjs'), 'utf8');
    const transforms = source.match(/const versionedHtml = html([\s\S]*?);\s*res\.setHeader/)[1];
    const html = vm.runInNewContext(`html${transforms}`, { html: await readFile(path.join(runtime, 'outputs/esg-report-static-view.html'), 'utf8') });
    const app = express(); app.use(express.json());
    app.use('/api/auth', auth); app.use('/api/staff', staffRoutes); app.use('/api/filing', filing);
    app.get('/', (_, res) => res.type('html').send(html)); app.use(express.static(path.join(runtime, 'outputs')));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (url, token, body) => {
      const res = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, body: await res.json() };
    };
    const staffToken = (await request('/api/auth/login', '', { username: staff.username, password })).body.token;
    const otherToken = (await request('/api/auth/login', '', { username: other.username, password })).body.token;
    assert.equal((await request('/api/staff/onboarding')).status, 401);
    assert.equal((await request('/api/staff/onboarding', staffToken)).body.data.completed, false);
    browser = await chromium.launch({ headless: true, ...(process.env.ESG_TEST_BROWSER_CHANNEL ? { channel: process.env.ESG_TEST_BROWSER_CHANNEL } : {}) });
    const errors = [];
    const open = async (user = staff) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
      await page.goto(base); await page.locator('[name=username]').fill(user.username); await page.locator('[name=password]').fill(password); await page.locator('#authButton').click();
      return { context, page };
    };
    let session = await open();
    await session.page.locator('.staff-empty').waitFor();
    assert.equal(await session.page.locator('.cj-onboarding-mask').count(), 0);
    await session.context.close();
    const a = await clientFor(staff, '_client_a'), b = await clientFor(staff, '_client_b');
    const delegated = (await request(`/api/staff/clients/${a.id}/workspace`, staffToken, {})).body.data.token;
    assert.equal((await request('/api/staff/onboarding', delegated)).status, 403);
    assert.equal((await request('/api/staff/onboarding/complete', delegated, {})).status, 403);
    session = await open();
    await session.page.locator('.cj-onboarding-mask[data-positioned=true]').waitFor();
    // Closing the browser without completing must preserve pending state.
    await session.context.close();
    assert.equal((await request('/api/staff/onboarding', staffToken)).body.data.completed, false);
    session = await open();
    await session.page.locator('.cj-onboarding-mask[data-positioned=true]').waitFor();
    // Failed save keeps the guide visible and allows a retry.
    await session.page.route('**/api/staff/onboarding/complete', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: '测试保存失败，请重试' }) }));
    await session.page.locator('[data-tutorial-skip]').click();
    await session.page.waitForFunction(() => !document.querySelector('.cj-onboarding-mask')?.hasAttribute('aria-busy'));
    assert.equal(await session.page.locator('.cj-onboarding-mask').count(), 1);
    assert.equal((await request('/api/staff/onboarding', staffToken)).body.data.completed, false);
    await session.page.unroute('**/api/staff/onboarding/complete');
    await session.page.locator('[data-tutorial-skip]').click();
    await session.page.locator('.cj-onboarding-mask').waitFor({ state: 'detached' });
    assert.equal((await request('/api/staff/onboarding', staffToken)).body.data.completed, true);
    const completedAt = (await pool.query('SELECT onboarding_completed_at FROM users WHERE id=$1', [staff.id])).rows[0].onboarding_completed_at;
    await request('/api/staff/onboarding/complete', staffToken, { userId: other.id });
    assert.equal((await request('/api/staff/onboarding', otherToken)).body.data.completed, false, '不能通过传入其他员工ID修改别人的状态');
    assert.equal((await pool.query('SELECT onboarding_completed_at FROM users WHERE id=$1', [staff.id])).rows[0].onboarding_completed_at.getTime(), completedAt.getTime());
    await session.page.locator('#staffClientSelect').selectOption(String(b.id), { force: true });
    await session.page.waitForTimeout(900);
    assert.equal(await session.page.locator('.cj-onboarding-mask').count(), 0, '切换客户不重播');
    await clientFor(staff, '_client_c');
    await session.context.close();
    session = await open();
    await session.page.locator('#staffClientSelect').waitFor(); await session.page.waitForTimeout(900);
    assert.equal(await session.page.locator('.cj-onboarding-mask').count(), 0, '新增客户及换设备后不重播');
    await session.page.locator('#onboardingLaunch').click();
    await session.page.locator('.cj-onboarding-mask').waitFor(); await session.page.keyboard.press('Escape');
    await session.page.locator('.cj-onboarding-mask').waitFor({ state: 'detached' });
    await session.context.close();
    await clientFor(other, '_other_client');
    session = await open(other);
    await session.page.locator('.cj-onboarding-mask').waitFor();
    for (let step = 0; step < 5; step++) await session.page.locator('[data-tutorial-next]').click();
    await session.page.locator('.cj-onboarding-mask').waitFor({ state: 'detached' });
    assert.equal((await request('/api/staff/onboarding', otherToken)).body.data.completed, true);
    await session.context.close();
    const escStaff = await makeStaff('_esc'); await clientFor(escStaff, '_esc_client');
    session = await open(escStaff); await session.page.locator('.cj-onboarding-mask').waitFor(); await session.page.keyboard.press('Escape');
    await session.page.locator('.cj-onboarding-mask').waitFor({ state: 'detached' });
    const escToken = (await request('/api/auth/login', '', { username: escStaff.username, password })).body.token;
    assert.equal((await request('/api/staff/onboarding', escToken)).body.data.completed, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});
