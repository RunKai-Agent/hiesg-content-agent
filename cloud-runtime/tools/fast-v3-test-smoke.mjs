import { pathToFileURL } from 'node:url';

const CHECKS = [
  { name: 'fast-v3 健康检查', path: '/healthz', expected: 200, includes: ['"status":"ok"'] },
  { name: '首页', path: '/', expected: 200 },
  { name: 'case56 报告模板脚本', path: '/report-template.js', expected: 200, includes: ['2026.08.31-case-56'] },
  { name: '未授权模板接口', path: '/api/filing/template', expected: 401 },
  { name: '未授权报告接口', path: '/api/filing/reports', expected: 401 },
  { name: '未授权管理员接口', path: '/admin/training/feedback', expected: 401 },
];

export async function runChecks(baseUrl, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('当前 Node 运行时不支持 fetch');
  const results = [];
  for (const check of CHECKS) {
    try {
      const response = await fetchImpl(new URL(check.path, baseUrl));
      const body = await response.text();
      const missing = (check.includes ?? []).filter((needle) => !body.includes(needle));
      results.push({ name: check.name, path: check.path, status: response.status, expected: check.expected, ok: response.status === check.expected && missing.length === 0, missing });
    } catch (error) {
      results.push({ name: check.name, path: check.path, status: null, expected: check.expected, ok: false, missing: [`request_failed:${error.message}`] });
    }
  }
  return { baseUrl, passed: results.filter((item) => item.ok).length, failed: results.filter((item) => !item.ok).length, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:3001';
  const summary = await runChecks(baseUrl);
  for (const item of summary.results) {
    const state = item.ok ? 'PASS' : 'FAIL';
    const detail = item.ok ? `${item.status}` : `status=${item.status}, expected=${item.expected}, missing=${item.missing.join('|')}`;
    console.log(`[${state}] ${item.name}: ${detail}`);
  }
  console.log(`[SUMMARY] ${summary.passed} passed, ${summary.failed} failed, base=${summary.baseUrl}`);
  process.exitCode = summary.failed === 0 ? 0 : 1;
}
