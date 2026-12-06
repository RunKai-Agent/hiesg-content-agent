import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseContactAccountIdentifier } from "../src/service/auth-service.mjs";
import {
  checkClientExportAccess,
  consumeClientTrialGenerate,
  isLockedClientSelf,
  updateUserProfile,
} from "../src/service/commercial-service.mjs";
import {
  sendLoginVerificationCode,
  verifyLoginVerificationCode,
} from "../src/service/sms-service.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createFakePool(initialUser = {}) {
  const user = {
    id: 101,
    username: "13800138000",
    role: "client",
    account_status: "active",
    login_enabled: true,
    export_unlocked: false,
    trial_generate_used: 0,
    trial_generate_batch_id: "",
    display_name: "",
    company_name: "测试企业有限公司",
    phone: "13800138000",
    email: "",
    avatar_data: "",
    last_login_at: null,
    ...initialUser,
  };
  const notifications = [];
  const codes = [];
  const pool = {
    user,
    notifications,
    codes,
    async query(sql, params = []) {
      const q = String(sql);
      if (/UPDATE users\s+SET trial_generate_used/i.test(q)) {
        const [uid, key] = params;
        const allowed = Number(uid) === user.id && user.role === "client" && (
          user.export_unlocked === true
          || user.trial_generate_used === 0
          || (user.trial_generate_used === 1 && user.trial_generate_batch_id && user.trial_generate_batch_id === key)
        );
        if (!allowed) return { rows: [] };
        if (user.trial_generate_used === 0) {
          user.trial_generate_used = 1;
          user.trial_generate_batch_id = key;
        }
        return { rows: [{ id: user.id, export_unlocked: user.export_unlocked, trial_generate_used: user.trial_generate_used, trial_generate_batch_id: user.trial_generate_batch_id }] };
      }
      if (/SELECT 1 FROM user_notifications/i.test(q)) {
        const dedupKey = params[1];
        const hit = notifications.some(n => n.meta?.dedupKey === dedupKey);
        return { rows: hit ? [{ "?column?": 1 }] : [] };
      }
      if (/SELECT id FROM users WHERE role IN \('staff', 'owner'\)/i.test(q)) {
        return { rows: [{ id: 1 }, { id: 2 }] };
      }
      if (/INSERT INTO user_notifications/i.test(q)) {
        const row = { id: notifications.length + 1, user_id: params[0], category: params[1], title: params[2], body: params[3], meta: JSON.parse(params[4] || "{}"), is_read: false };
        notifications.push(row);
        return { rows: [row] };
      }
      if (/WHERE \(phone = \$1 OR username = \$1\)/i.test(q)) {
        const mobile = params[0];
        return (user.phone === mobile || user.username === mobile) ? { rows: [{ ...user }] } : { rows: [] };
      }
      if (/FROM auth_verification_codes\s+WHERE target = \$1 AND purpose = 'login' AND created_at/i.test(q)) {
        const latest = [...codes].reverse().find(c => c.target === params[0] && (Date.now() - c.createdAt) < 60000);
        return latest ? { rows: [{ elapsed: Math.floor((Date.now() - latest.createdAt) / 1000) }] } : { rows: [] };
      }
      if (/SELECT COUNT\(\*\)::INT AS cnt\s+FROM auth_verification_codes/i.test(q)) {
        const cnt = codes.filter(c => c.requestIp === params[0]).length;
        return { rows: [{ cnt }] };
      }
      if (/INSERT INTO auth_verification_codes/i.test(q)) {
        const row = { id: codes.length + 1, target: params[0], code_hash: params[1], attempts: 0, consumed_at: null, expiresAt: Date.now() + Number(params[2]) * 60000, requestIp: params[3], createdAt: Date.now() };
        codes.push(row);
        return { rows: [row] };
      }
      if (/FROM auth_verification_codes\s+WHERE target = \$1 AND purpose = 'login' AND consumed_at IS NULL/i.test(q)) {
        const latest = [...codes].reverse().find(c => c.target === params[0] && !c.consumed_at && c.expiresAt > Date.now());
        return latest ? { rows: [latest] } : { rows: [] };
      }
      if (/UPDATE auth_verification_codes SET attempts/i.test(q)) {
        const rec = codes.find(c => c.id === params[0]);
        if (rec) {
          rec.attempts = params[1];
          if (rec.attempts >= params[2]) rec.consumed_at = new Date();
        }
        return { rows: [] };
      }
      if (/UPDATE auth_verification_codes SET consumed_at = NOW\(\)/i.test(q)) {
        const rec = codes.find(c => c.id === params[0]);
        if (rec) rec.consumed_at = new Date();
        return { rows: [] };
      }
      if (/UPDATE users SET last_login_at = NOW\(\)/i.test(q)) {
        user.last_login_at = new Date();
        return { rows: [] };
      }
      if (/UPDATE users SET /i.test(q) && /WHERE id = \$1/i.test(q)) {
        const map = { display_name: "display_name", company_name: "company_name", phone: "phone", avatar_data: "avatar_data" };
        for (const col of Object.keys(map)) {
          const m = q.match(new RegExp(`${col} = \\$(\\d+)`));
          if (m) user[col] = params[Number(m[1]) - 1];
        }
        return { rows: [{ ...user }] };
      }
      return { rows: [] };
    },
  };
  return pool;
}

test("新建账号强校验 11 位手机号或合法邮箱地址", () => {
  assert.deepEqual(parseContactAccountIdentifier("13800138000"), { type: "phone", normalized: "13800138000", phone: "13800138000", email: "" });
  assert.deepEqual(parseContactAccountIdentifier("+86 139-1234-5678"), { type: "phone", normalized: "13912345678", phone: "13912345678", email: "" });
  assert.deepEqual(parseContactAccountIdentifier("ESG@Company.COM"), { type: "email", normalized: "esg@company.com", phone: "", email: "esg@company.com" });
  assert.equal(parseContactAccountIdentifier("plain_user"), null);
  assert.equal(parseContactAccountIdentifier("12345"), null);
});

test("手机验证码登录：未配置短信安全拒发、已配置支持冷却防刷、哈希核验与一次性消费", async () => {
  const pool = createFakePool();
  await assert.rejects(
    () => sendLoginVerificationCode({ phone: "13800138000", pool, env: {} }),
    err => err.code === "SMS_NOT_CONFIGURED" && err.statusCode === 503,
  );

  let sentCode = "";
  const sent = await sendLoginVerificationCode({
    phone: "13800138000",
    requestIp: "10.0.0.1",
    pool,
    smsSender: async ({ code }) => { sentCode = code; return { provider: "mock" }; },
  });
  assert.equal(sent.sent, true);
  assert.match(sentCode, /^\d{6}$/);

  // 60 秒内重发被限流
  await assert.rejects(
    () => sendLoginVerificationCode({ phone: "13800138000", requestIp: "10.0.0.1", pool, smsSender: async () => ({}) }),
    err => err.code === "RATE_LIMITED" && err.statusCode === 429,
  );

  // 错误验证码被拦截
  await assert.rejects(
    () => verifyLoginVerificationCode({ phone: "13800138000", code: "000000", pool, env: { JWT_SECRET: "test-secret" } }),
    err => err.code === "CODE_MISMATCH",
  );

  // 正确验证码登录成功并签发 JWT
  const loginRes = await verifyLoginVerificationCode({ phone: "13800138000", code: sentCode, pool, env: { JWT_SECRET: "test-secret" } });
  assert.ok(loginRes.token);
  assert.equal(loginRes.user.username, "13800138000");

  // 同一验证码不可二次复用
  await assert.rejects(
    () => verifyLoginVerificationCode({ phone: "13800138000", code: sentCode, pool, env: { JWT_SECRET: "test-secret" } }),
    err => err.code === "CODE_EXPIRED",
  );
});

test("未解锁新客户仅允许 1 次批量生成（同 batchId 多次并发共享第 1 次），第 2 次被硬拦截并通知员工", async () => {
  const pool = createFakePool({ export_unlocked: false, trial_generate_used: 0 });
  const req = { userId: 101, username: "13800138000", role: "client", isDelegated: false, account: { ...pool.user } };
  assert.equal(isLockedClientSelf(req), true);

  const firstA = await consumeClientTrialGenerate(req, "qf-batch-1", pool);
  const firstB = await consumeClientTrialGenerate(req, "qf-batch-1", pool);
  assert.equal(firstA.allowed, true);
  assert.equal(firstB.allowed, true);
  assert.equal(pool.user.trial_generate_used, 1);

  const second = await consumeClientTrialGenerate(req, "qf-batch-2", pool);
  assert.equal(second.allowed, false);
  assert.equal(second.code, "CLIENT_UNLOCK_REQUIRED");
  assert.equal(second.reason, "generate_limit");
  assert.equal(pool.notifications.length, 2);

  const delegatedReq = { userId: 101, actorUserId: 2, username: "13800138000", role: "client", isDelegated: true, account: { ...pool.user } };
  assert.equal((await consumeClientTrialGenerate(delegatedReq, "qf-batch-3", pool)).allowed, true);
});

test("未解锁新客户导出 Word 与预览打印被拦截，解锁后或员工代进直接放行", async () => {
  const pool = createFakePool({ export_unlocked: false });
  const lockedReq = { userId: 101, username: "13800138000", role: "client", isDelegated: false, account: { ...pool.user } };
  assert.equal((await checkClientExportAccess(lockedReq, "export", pool)).code, "CLIENT_UNLOCK_REQUIRED");
  assert.equal((await checkClientExportAccess(lockedReq, "print", pool)).reason, "print");

  const unlockedReq = { userId: 101, username: "13800138000", role: "client", isDelegated: false, account: { ...pool.user, export_unlocked: true } };
  assert.equal((await checkClientExportAccess(unlockedReq, "export", pool)).allowed, true);

  const staffDelegated = { userId: 101, actorUserId: 2, username: "13800138000", role: "client", isDelegated: true, account: { ...pool.user, export_unlocked: false } };
  assert.equal((await checkClientExportAccess(staffDelegated, "export", pool)).allowed, true);
});

test("个人资料与头像保存校验合法格式并拒绝非法 DataURL", async () => {
  const pool = createFakePool();
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const updated = await updateUserProfile(101, { displayName: "李顾问", companyName: "金言玉策咨询", phone: "13800138000", avatarData: validPng }, pool);
  assert.equal(updated.display_name, "李顾问");
  assert.equal(updated.company_name, "金言玉策咨询");
  assert.equal(updated.avatar_data, validPng);
  await assert.rejects(() => updateUserProfile(101, { avatarData: "javascript:alert(1)" }, pool), /仅支持/);
});

test("前端契约：运营配置迁至员工侧边栏、双模式登录、顶栏收纳与三栏滚动、新中式自然视觉", async () => {
  const [opsSrc, appSrc, ux5Src, ux6Src, roleCss, wbCss] = await Promise.all([
    fs.readFile(path.join(ROOT, "outputs", "ops.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v5.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v6.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "role-home.css"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "workbench-ui.css"), "utf8"),
  ]);

  // 1. /ops 精简：仅留新建员工与额度，移除三大运营卡片
  assert.match(opsSrc, /id="createStaff"/);
  assert.doesNotMatch(opsSrc, /id="createClient"/);
  assert.doesNotMatch(opsSrc, /opsQrForm/);

  // 2. 员工侧边栏「运营配置」三合一 + 手机/邮箱建号 + 双模式验证码登录
  assert.match(appSrc, /id="homeOps"/);
  assert.match(appSrc, /staffQrForm/);
  assert.match(appSrc, /staffAnnForm/);
  assert.match(appSrc, /staffNotifyForm/);
  assert.match(appSrc, /data-login-mode="sms"/);
  assert.match(appSrc, /id="smsSendBtn"/);
  assert.match(appSrc, /moreWrap\.id\s*=\s*"topMoreMenu"/);
  assert.doesNotMatch(appSrc, /客服暂未开通/);

  // 3. 客户工作台隐藏账号用量 + 去重开始生成按钮 + 新中式自然视觉 + 修复右侧截断滚动
  assert.match(appSrc, /if \(isPureClient\(\)\) accountButton\.hidden = true/);
  assert.match(ux6Src, /isPureClient/);
  assert.match(ux5Src, /id="qfStartButton" data-qf-one-click/);
  assert.match(roleCss, /#f6f4ef/);
  assert.match(roleCss, /#1e4d45/);
  assert.match(wbCss, /overflow-y: auto !important/);
});
