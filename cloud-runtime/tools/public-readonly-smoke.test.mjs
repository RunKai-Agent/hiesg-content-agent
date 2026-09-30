import test from 'node:test';
import assert from 'node:assert/strict';
import { runPublicSmoke } from './public-readonly-smoke.mjs';

test('public smoke accepts the current template versions and auth boundaries', async () => {
  const responses = new Map([
    ['/', { status: 200, body: '<script src="/report-template-simple.js?v=20260930-01"></script><script src="/report-template-professional.js?v=20260930-01"></script><script src="/report-template-final.js?v=20260930-03"></script><script src="/app.js?v=20260930-03"></script><script src="/ai-modes.js?v=20260930-03"></script><script src="/ux-v4.js?v=20260930-03"></script><link href="/draft-overrides.css?v=20260830-04">' }],
    ['/report-template-simple.js?v=20260930-01', { status: 200, body: 'version: "2026.08.29-enterprise-1" ChengjianSimpleReportTemplate' }],
    ['/report-template-professional.js?v=20260930-01', { status: 200, body: 'version: "2026.08.31-case-50" ChengjianProfessionalReportTemplate' }],
    ['/report-template-final.js?v=20260930-03', { status: 200, body: 'ChengjianProfessionalReportTemplate A4 portrait' }],
    ['/app.js?v=20260930-03', { status: 200, body: 'showReportPreview(await reportHtml()) 打印 / 保存 PDF' }],
    ['/ai-modes.js?v=20260930-03', { status: 200, body: '' }],
    ['/ux-v4.js?v=20260930-03', { status: 200, body: '' }],
    ['/draft-overrides.css?v=20260830-04', { status: 200, body: '' }],
    ['/assets/fonts/NotoSansSC-Regular.otf', { status: 200, body: '' }],
    ['/api/filing/template', { status: 401, body: '' }],
    ['/api/filing/reports', { status: 401, body: '' }],
    ['/admin/training/feedback', { status: 401, body: '' }],
  ]);
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url).pathname + (new URL(url).search || '');
    const response = responses.get(path);
    assert.ok(response, `unexpected request ${options.method ?? 'GET'} ${path}`);
    return {
      status: response.status,
      async text() { return response.body; },
    };
  };

  const result = await runPublicSmoke('http://example.test', fetchImpl);
  assert.equal(result.failed, 0);
  assert.equal(result.passed, 12);
});
