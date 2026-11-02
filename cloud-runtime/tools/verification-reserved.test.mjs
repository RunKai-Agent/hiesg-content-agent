import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import auth from '../src/routes/auth.mjs';

test('未开通时验证码接口明确拒绝，原自助注册仍关闭', async () => {
  const app = express(); app.use(express.json()); app.use('/api/auth', auth);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const route of ['/verification/send', '/verification/login']) {
      const response = await fetch(base + '/api/auth' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'sms', destination: '13800000000', code: '123456' }) });
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.equal(body.code, 'VERIFICATION_NOT_AVAILABLE');
      assert.equal(body.ok, false);
      assert.equal(JSON.stringify(body).includes('123456'), false);
    }
    const response = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'SELF_REGISTRATION_DISABLED');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
