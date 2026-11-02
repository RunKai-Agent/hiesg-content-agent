import test from 'node:test';
import assert from 'node:assert/strict';

test('共享看板与账号权限在隔离数据库中运行', { skip: process.env.SHARED_INTEGRATION_DB !== '1', timeout: 45000 }, async () => {
  assert.equal(process.env.PG_DATABASE, 'verify_db');
  assert.match(process.env.PG_HOST || '', /^\/tmp\/hiesg-verify\./);
  const [{ default: pool }, { default: bcrypt }, { chromium }] = await Promise.all([import('../src/db/pool.mjs'), import('bcryptjs'), import('playwright')]);
  const base='http://127.0.0.1:4174', password='isolated-password', hash=await bcrypt.hash(password, 4), suffix=Date.now();
  let browser;
  const req=async (path, token, body) => { const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})}); return { status:response.status, body:await response.json() }; };
  try {
    await pool.query("INSERT INTO users(username,password_hash,role,account_status,login_enabled) VALUES('wang',$1,'owner','active',TRUE) ON CONFLICT(username) DO UPDATE SET password_hash=EXCLUDED.password_hash,role='owner'",[hash]);
    const staff=(await pool.query("INSERT INTO users(username,password_hash,role) VALUES($1,$2,'staff') RETURNING *",['staff'+suffix,hash])).rows[0];
    const client=(await pool.query("INSERT INTO users(username,password_hash,role,login_enabled) VALUES($1,$2,'client',TRUE) RETURNING *",['client'+suffix,hash])).rows[0];
    const other=(await pool.query("INSERT INTO users(username,password_hash,role,login_enabled) VALUES($1,$2,'client',TRUE) RETURNING *",['other'+suffix,hash])).rows[0];
    const login=async user => (await req('/api/auth/login','',{username:user,password})).body.token;
    const st=await login(staff.username), ct=await login(client.username), ot=await login(other.username), owner=await login('wang');
    assert.ok(st && ct && ot && owner);
    assert.equal((await req('/api/staff/shared-overview',ct)).status,403);
    const overview=await req('/api/staff/shared-overview',st); assert.equal(overview.status,200,JSON.stringify(overview.body));
    assert.ok(overview.body.data.some(c=>c.id===client.id)); assert.ok(overview.body.data.some(c=>c.id===other.id));
    assert.equal((await req('/admin/team',st)).status,403); assert.equal((await req('/admin/team',ct)).status,403); assert.equal((await req('/admin/team',owner)).status,200);
    const created=await req('/admin/team/clients',owner,{username:'newclient'+suffix,password,tokenBudget:500000,billingLimit:100});
    assert.equal(created.status,201,JSON.stringify(created.body));
    assert.ok(await login('newclient'+suffix), '新客户可直接登录');
    const disabled=(await pool.query("INSERT INTO users(username,password_hash,role,login_enabled) VALUES($1,$2,'client',FALSE) RETURNING id",['legacy'+suffix,hash])).rows[0];
    assert.equal((await req(`/admin/team/clients/${disabled.id}/login`,st,{password})).status,403);
    assert.equal((await req(`/admin/team/clients/${disabled.id}/login`,owner,{password})).status,200);
    assert.ok(await login('legacy'+suffix), '已有客户可由管理员启用登录');
    const workspace=await req(`/api/staff/clients/${client.id}/workspace`,st,{}); assert.equal(workspace.status,200);
    const clientReports=await req('/api/filing/reports',ct); assert.equal(clientReports.status,200);
    const otherReports=await req('/api/filing/reports',ot); assert.equal(otherReports.status,200);
    assert.notEqual(clientReports.body.data[0].id,otherReports.body.data[0].id);
    assert.notEqual((await req(`/api/filing/reports/${clientReports.body.data[0].id}/preview`,ot)).status,200);
    assert.equal((await req('/api/filing/reports',workspace.body.data.token)).status,200);
    browser=await chromium.launch({headless:true,channel:'chrome'});
    for (const [username,role] of [[staff.username,'staff'],[client.username,'client'],['wang','owner']]) {
      const context=await browser.newContext({viewport:{width:1280,height:800}}), page=await context.newPage();
      await page.route('**/*', route=>route.request().url().startsWith(base)?route.continue():route.abort());
      await page.goto(base); await page.locator('[name=username]').fill(username); await page.locator('[name=password]').fill(password); await page.locator('#authButton').click();
      await page.locator('.role-home').waitFor();
      assert.equal(await page.locator('a[href="/ops"]').count(),role==='owner'?2:0);
      if(role==='staff'){ await page.locator(`[data-client="${client.id}"]`).first().click(); await page.locator('.app').waitFor(); }
      if(role==='client'){ await page.locator('#homeFiling').click(); await page.locator('.app').waitFor(); }
      if(role==='owner'){ await page.locator('a[href="/ops"]').first().click(); await page.locator('#createClient').waitFor(); assert.equal(await page.locator('input[name=secret]').count(),0); assert.ok(await page.getByText('newclient'+suffix).count()); }
      await context.close();
    }
  } finally { await browser?.close(); await pool.end(); }
});
