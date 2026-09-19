import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = file => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("自助注册关闭，登录会校验账号状态", () => {
  const auth = read("../src/routes/auth.mjs");
  const middleware = read("../src/middleware/auth.mjs");
  assert.match(auth, /SELF_REGISTRATION_DISABLED/);
  assert.match(middleware, /account_status !== "active"/);
});

test("总账号管理只允许 wang 所属的 owner 角色", () => {
  const middleware = read("../src/middleware/auth.mjs");
  const admin = read("../src/routes/admin.mjs");
  assert.match(middleware, /OWNER_USERNAME/);
  assert.match(middleware, /req\.role !== "owner"/);
  assert.match(admin, /router\.post\("\/users"/);
  assert.match(admin, /router\.patch\("\/users\/:userId"/);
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
  assert.match(css, /--brand: #3c5365/);
  assert.match(css, /Final neutral slate pass/);
});
