import { pathToFileURL } from 'node:url';

const CHECKS = [
  { name: '首页', path: '/', status: 200, includes: ['/report-template-simple.js?v=20260930-01', '/report-template-professional.js?v=20260930-01', '/report-template-final.js?v=20260930-03', '/app.js?v=20260930-03', '/ai-modes.js?v=20260930-03', '/ux-v4.js?v=20260930-03', '/draft-overrides.css?v=20260830-04'] },
  { name: '经典简洁模板', path: '/report-template-simple.js?v=20260930-01', status: 200, includes: ['2026.08.29-enterprise-1', 'ChengjianSimpleReportTemplate'] },
  { name: '专业画册模板', path: '/report-template-professional.js?v=20260930-01', status: 200, includes: ['2026.08.31-case-50', 'ChengjianProfessionalReportTemplate'] },
  { name: '最终报告模板', path: '/report-template-final.js?v=20260930-03', status: 200, includes: ['ChengjianProfessionalReportTemplate', 'A4 portrait'] },
  { name: '应用脚本', path: '/app.js?v=20260930-03', status: 200, includes: ['showReportPreview(await reportHtml())', '打印 / 保存 PDF'] },
  { name: 'AI 模式脚本', path: '/ai-modes.js?v=20260930-03', status: 200 },
  { name: '交互增强脚本', path: '/ux-v4.js?v=20260930-03', status: 200 },
  { name: '候选稿样式', path: '/draft-overrides.css?v=20260830-04', status: 200 },
  { name: '中文字体', path: '/assets/fonts/NotoSansSC-Regular.otf', method: 'HEAD', status: 200 },
  { name: '未授权模板接口', path: '/api/filing/template', status: 401 },
  { name: '未授权报告接口', path: '/api/filing/reports', status: 401 },
  { name: '未授权管理员接口', path: '/admin/training/feedback', status: 401 },
];

async function readBody(response) {
  if (typeof response.text !== 'function') return '';
  return response.text();
}

export async function runPublicSmoke(baseUrl, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('当前运行时不支持 fetch');
  const results = [];
  for (const check of CHECKS) {
    const url = new URL(check.path, baseUrl).toString();
    const response = await fetchImpl(url, { method: check.method ?? 'GET' });
    const body = check.method === 'HEAD' ? '' : await readBody(response);
    const missing = (check.includes ?? []).filter((needle) => !body.includes(needle));
    const forbidden = (check.excludes ?? []).filter((needle) => body.includes(needle));
    const ok = response.status === check.status && missing.length === 0 && forbidden.length === 0;
    results.push({ name: check.name, path: check.path, status: response.status, expected: check.status, ok, missing, forbidden });
  }
  return {
    passed: results.filter((item) => item.ok).length,
    failed: results.filter((item) => !item.ok).length,
    results,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseUrl = process.env.BASE_URL ?? 'http://111.228.24.171';
  try {
    const summary = await runPublicSmoke(baseUrl);
    for (const item of summary.results) {
      const state = item.ok ? 'PASS' : 'FAIL';
      const detail = item.ok ? `${item.status}` : `status=${item.status}, expected=${item.expected}, missing=${item.missing.join('|')}, forbidden=${item.forbidden.join('|')}`;
      console.log(`[${state}] ${item.name}: ${detail}`);
    }
    console.log(`[SUMMARY] ${summary.passed} passed, ${summary.failed} failed`);
    process.exitCode = summary.failed === 0 ? 0 : 1;
  } catch (error) {
    console.error(`[ERROR] ${error.message}`);
    process.exitCode = 1;
  }
}
