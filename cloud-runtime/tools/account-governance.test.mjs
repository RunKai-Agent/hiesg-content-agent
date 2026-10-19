import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = file => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("自助注册关闭，登录会校验账号状态", () => {
  const auth = read("../src/routes/auth.mjs");
  const middleware = read("../src/middleware/auth.mjs");
  assert.match(auth, /SELF_REGISTRATION_DISABLED/);
  assert.match(auth, /getUserById/);
  assert.match(auth, /ACCOUNT_REVOKED/);
  assert.match(middleware, /account_status !== "active"/);
});

test("创建员工账号不会把内部 API 密钥返回给浏览器", () => {
  const service = read("../src/service/auth-service.mjs");
  assert.match(service, /return \{ user: result\.rows\[0\] \}/);
  assert.doesNotMatch(service, /return \{ apiKey, user:/);
});

test("总账号管理只允许 wang 所属的 owner 角色", () => {
  const middleware = read("../src/middleware/auth.mjs");
  const admin = read("../src/routes/admin.mjs");
  const authService = read("../src/service/auth-service.mjs");
  assert.match(middleware, /OWNER_USERNAME/);
  assert.match(middleware, /req\.role !== "owner"/);
  assert.match(admin, /router\.post\("\/users"/);
  assert.match(admin, /router\.patch\("\/users\/:userId"/);
  assert.match(admin, /router\.delete\("\/users\/:userId"/);
  assert.match(authService, /只能删除员工账号/);
  assert.match(authService, /不能删除，只能收回权限/);
});

test("管理员端删除动作有二次确认且页面保留工作台层级", () => {
  const ops = read("../outputs/ops.js");
  const css = read("../outputs/account-management.css");
  assert.match(ops, /window\.confirm\(`确定删除/);
  assert.match(ops, /method: "DELETE"/);
  assert.match(ops, /ops-summary/);
  assert.match(css, /\.ops-header/);
  assert.match(css, /\.ops-stat/);
});

test("运营登录页使用独立布局并提供返回入口", () => {
  const ops = read("../outputs/ops.js");
  const css = read("../outputs/account-management.css");
  assert.match(ops, /ops-login-card/);
  assert.match(ops, /id="opsBack"/);
  assert.match(ops, /window\.history\.back\(\)/);
  assert.match(ops, /window\.location\.assign\("\/"\)/);
  assert.match(css, /\.ops-login-card \{ display: grid/);
  assert.match(css, /@media \(max-width: 720px\)/);
});

test("主页与管理页面统一使用金言玉策品牌资产", () => {
  const app = read("../outputs/app.js");
  const account = read("../outputs/account-center.js");
  const ops = read("../outputs/ops.js");
  const opsHtml = read("../outputs/ops.html");
  const css = read("../outputs/formal-filing-ui.css");
  const server = read("../src/server/server.mjs");
  const homeHtml = read("../outputs/esg-report-static-view.html");
  assert.match(app, /金言玉策 ESG/);
  assert.match(app, /brand-logo/);
  assert.match(account, /金言玉策/);
  assert.match(account, /sessionStorage\.getItem\("chengjian_token"\)/);
  assert.match(ops, /金言玉策 ESG/);
  assert.match(opsHtml, /account-management\.css\?v=20260930-01/);
  assert.match(css, /brand-logo/);
  assert.match(server, /app\.js\?v=20261019-02/);
  assert.match(homeHtml, /<title>金言玉策 ESG · 智能填报工作台<\/title>/);
});

test("员工账号中心只读取当前账号的用量", () => {
  const route = read("../src/routes/account.mjs");
  const page = read("../outputs/account-center.js");
  assert.match(route, /router\.get\("\/overview"/);
  assert.match(route, /getAccountOverview\(req\.userId\)/);
  assert.match(page, /\/api\/account\/overview/);
  assert.doesNotMatch(page, /\/admin\/users/);
});

test("正式填报提供账号与用量入口并采用中性蓝灰配色", () => {
  const app = read("../outputs/app.js");
  const css = read("../outputs/formal-filing-ui.css");
  assert.match(app, /账号与用量/);
  assert.match(app, /window\.location\.href = "\/account"/);
  assert.match(app, /const tokenStorage = window\.sessionStorage/);
  assert.doesNotMatch(app, /localStorage\.setItem\("chengjian_token"/);
  assert.match(css, /--brand: #3c5365/);
  assert.match(css, /Final neutral slate pass/);
});

test("正式填报的全部辅助模块与主页面共用会话令牌", () => {
  const modules = [
    "../outputs/ai-modes.js",
    "../outputs/focus-priority.js",
    "../outputs/model-runtime-diagnostic.js",
    "../outputs/professional-content.js",
    "../outputs/report-training-index.js",
    "../outputs/review-workbench.js",
    "../outputs/ux-v4.js",
    "../outputs/ux-v5.js",
    "../outputs/ux-v6.js",
  ];
  for (const file of modules) {
    const source = read(file);
    assert.match(source, /sessionStorage\.getItem\("chengjian_token"\)/, file);
    assert.doesNotMatch(source, /localStorage\.getItem\("chengjian_token"\)/, file);
  }

  const server = read("../src/server/server.mjs");
  assert.match(server, /ai-modes\.js\?v=20261019-01/);
  assert.match(server, /ux-v4\.js\?v=20261019-02/);
  assert.match(server, /professional-content\.js\?v=20261019-01/);
});

test("新账号首次登录显示可跳过教程，右上角可再次打开", () => {
  const authService = read("../src/service/auth-service.mjs");
  const app = read("../outputs/app.js");
  const mobile = read("../outputs/ux-v6.js");
  assert.match(authService, /last_login_at/);
  assert.match(authService, /first_login: firstLogin/);
  assert.match(app, /scheduleFirstLoginTutorial/);
  assert.match(app, /data-tutorial-skip/);
  assert.match(app, /onboardingLaunch/);
  assert.match(app, /上一步/);
  assert.match(mobile, /data-mobile-action="onboardingLaunch"/);
});

test("来源校验失败返回可识别的 JSON 错误", () => {
  const server = read("../src/server/server.mjs");
  assert.match(server, /X-Content-Type-Options/);
  assert.match(server, /X-Frame-Options/);
  assert.match(server, /UNTRUSTED_ORIGIN/);
});

test("正式填报的关键选择控件使用统一的产品下拉框", () => {
  const ui = read("../outputs/ux-v6.js") + read("../outputs/choice-select.js");
  const css = read("../outputs/ux-v6.css") + read("../outputs/choice-select.css");
  assert.match(ui, /#enterpriseFileRole/);
  assert.match(ui, /\[data-pc-venue\]/);
  assert.doesNotMatch(ui, /\[data-report-mode\]|\[data-template-style\]|\[data-layout\]/);
  assert.match(ui, /role=\"combobox\"/);
  assert.doesNotMatch(ui, /item\.innerHTML = `.*<i aria-hidden/u);
  assert.match(ui, /fileCard\?\.open && !fileCard\.contains\(event\.target\)/);
  assert.match(css, /\.cji-select-menu/);
  assert.match(css, /\.cji-select-option\[aria-selected=\"true\"\]\{background:#d8e7ee;color:#1f4b60;font-weight:800\}/);
  assert.match(css, /\.quick-fill-reopen\[hidden\]/);
  assert.match(css, /\.file-analysis-actions\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(160px,\.62fr\) minmax\(132px,auto\);gap:12px;align-items:end\}/);
  assert.match(css, /\.compact-fields label>\.cji-select \.cji-select-menu\{width:100%;min-width:0;max-width:none;max-height:210px;padding:4px\}/);
});
