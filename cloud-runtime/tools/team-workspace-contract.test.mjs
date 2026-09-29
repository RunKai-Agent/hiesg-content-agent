import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("管理员 wang 与员工、客户工作区按角色隔离", () => {
  const auth = read("../src/middleware/auth.mjs");
  const staff = read("../src/routes/staff.mjs");
  const filing = read("../src/routes/filing.mjs");
  assert.match(auth, /ownerUsername.*"wang"/);
  assert.match(auth, /decoded\.purpose === "client-workspace"/);
  assert.match(auth, /Number\(user\.manager_user_id\) !== Number\(actor\.id\)/);
  assert.match(staff, /router\.use\(authMiddleware, staffMiddleware\)/);
  assert.match(staff, /manager_user_id = \$2/);
  assert.doesNotMatch(staff, /token_budget|total_cost|billing_limit/);
  assert.match(filing, /req\.role === "staff"/);
});

test("员工界面只显示客户名单，客户额度由管理员查看", () => {
  const account = read("../src/routes/account.mjs");
  const app = read("../outputs/app.js");
  const page = read("../outputs/account-center.js");
  const ops = read("../outputs/ops.js");
  assert.match(account, /if \(req\.isDelegated\)/);
  assert.match(account, /if \(req\.role === "staff"\)/);
  assert.match(app, /chengjian_staff_token/);
  assert.match(app, /staffClientSelect/);
  assert.match(app, /await ensureSaved\(\)/);
  assert.match(app, /state\.clientId !== previous\) logout\(\)/);
  assert.match(page, /account\.role === "staff"/);
  assert.match(ops, /Token 上限/);
});

test("所有模型调用使用客户额度预留，超限不退化为无记账 AI 调用", () => {
  const accounting = read("../src/service/accounting-service.mjs");
  const filing = read("../src/routes/filing.mjs");
  assert.match(accounting, /FOR UPDATE/);
  assert.match(accounting, /usedTokens \+ pendingTokens \+ requested > budget/);
  assert.match(accounting, /actor_user_id/);
  assert.match(filing, /generateWithClientBudget\(req\.userId, req\.actorUserId/);
  assert.match(filing, /generateImageWithClientBudget\(req\.userId, req\.actorUserId/);
  assert.match(filing, /if \(error\.statusCode === 429\) throw error/);
});
