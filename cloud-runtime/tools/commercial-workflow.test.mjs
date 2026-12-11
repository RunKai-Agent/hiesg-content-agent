import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createClientAccountsBatch, decryptClientPassword, encryptClientPassword, generateInitialClientPassword, parseContactAccountIdentifier, resetClientPassword } from "../src/service/auth-service.mjs";
import {
  deleteClientFile,
  resolveClientFileForDownload,
  sanitizeClientFileName,
  streamUploadClientFile,
  validateFileMagicHeader,
} from "../src/service/client-file-service.mjs";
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

test("批量创建公司账号：支持自动密码/统一密码/独立密码、批内与库内去重、部分失败隔离与上限拦截", async () => {
  const existingUsers = [
    { id: 1, username: "13900000001", phone: "13900000001", email: "", role: "client", company_name: "已有企业" },
  ];
  let nextId = 200;
  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql);
      if (/SELECT username, phone, lower\(email\) AS email FROM users/i.test(q)) {
        const [usernames, phones, emails] = params;
        const rows = existingUsers
          .filter(u => (usernames || []).includes(u.username) || (u.phone && (phones || []).includes(u.phone)) || (u.email && (emails || []).includes(u.email.toLowerCase())))
          .map(u => ({ username: u.username, phone: u.phone, email: u.email.toLowerCase() }));
        return { rows };
      }
      if (/INSERT INTO users/i.test(q)) {
        const row = {
          id: nextId++,
          username: params[0],
          role: "client",
          account_status: "active",
          manager_user_id: params[2],
          token_budget: params[3],
          billing_limit: params[4],
          order_label: params[5],
          login_enabled: params[6],
          company_name: params[7],
          phone: params[8],
          email: params[9],
          export_unlocked: params[10],
          trial_generate_used: 0,
        };
        existingUsers.push(row);
        return { rows: [row] };
      }
      return { rows: [] };
    },
  };

  const pwd = generateInitialClientPassword(10);
  assert.equal(pwd.length, 10);
  assert.match(pwd, /[A-Z]/);
  assert.match(pwd, /[a-z]/);
  assert.match(pwd, /\d/);

  const summary = await createClientAccountsBatch({
    managerUserId: 12,
    defaultPassword: "",
    autoGeneratePassword: true,
    pool: fakePool,
    hashPasswordFn: async raw => `hash:${raw}`,
    items: [
      { companyName: "绿水青山环保有限公司", username: "13800138011", password: "", orderLabel: "2026ESG" },
      { companyName: "明月松间新能源股份", username: "ESG@MingYue.com", password: "CustomPwd88", orderLabel: "2026ESG" },
      { companyName: "重复账号测试企业", username: "+86 138-0013-8011", password: "" },
      { companyName: "已存在企业冲突", username: "13900000001", password: "" },
      { companyName: "非法账号企业", username: "not_a_phone_or_email", password: "" },
      { companyName: "A", username: "13800138012", password: "" },
    ],
  });

  assert.equal(summary.total, 6);
  assert.equal(summary.createdCount, 2);
  assert.equal(summary.failedCount, 4);
  assert.equal(summary.created[0].client.company_name, "绿水青山环保有限公司");
  assert.equal(summary.created[0].client.username, "13800138011");
  assert.equal(summary.created[0].client.export_unlocked, false);
  assert.equal(summary.created[0].initialPassword.length, 10);
  assert.equal(summary.created[1].client.username, "esg@mingyue.com");
  assert.equal(summary.created[1].initialPassword, "CustomPwd88");
  assert.match(summary.failed[0].error, /重复/);
  assert.match(summary.failed[1].error, /已被注册/);
  assert.match(summary.failed[2].error, /手机号或合法邮箱/);
  assert.match(summary.failed[3].error, /至少 2 个字/);

  await assert.rejects(
    () => createClientAccountsBatch({ items: Array.from({ length: 101 }, () => ({ companyName: "企业", username: "13800138099" })), pool: fakePool }),
    /最多批量创建 100/,
  );
});

test("全员工共享客户池契约：每个员工账号均可查看、进入、解锁所有公司账号，不受 manager_user_id 隔离", async () => {
  const [staffRouteSrc, accountRouteSrc, authMwSrc, commercialSvcSrc, appSrc, accountCenterSrc] = await Promise.all([
    fs.readFile(path.join(ROOT, "src", "routes", "staff.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "routes", "account.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "middleware", "auth.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "service", "commercial-service.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "account-center.js"), "utf8"),
  ]);

  // 1. 员工路由所有查询/进入/解锁接口均不按 manager_user_id 过滤，且包含批量建号入口
  assert.match(staffRouteSrc, /router\.post\("\/clients\/batch"/);
  assert.doesNotMatch(staffRouteSrc, /WHERE[^\n]*manager_user_id/i);
  assert.doesNotMatch(accountRouteSrc, /manager_user_id/i);
  assert.doesNotMatch(authMwSrc, /manager_user_id/i);
  assert.doesNotMatch(commercialSvcSrc, /manager_user_id/i);

  // 2. 前端首页暴露批量新建按钮与弹窗，且进入工作区时实时同步共享客户列表
  assert.match(appSrc, /id="staffBatchCreateBtn"/);
  assert.match(appSrc, /function openBatchCreateClientsModal/);
  assert.match(appSrc, /\/api\/staff\/clients\/batch/);
  assert.match(accountCenterSrc, /company_name/);
});

test("客户专属文件库：原生流式上传（doc/docx/pdf）、魔数头校验、30MB 限流、归属隔离与磁盘清理", async () => {
  assert.equal(sanitizeClientFileName("2026%20ESG%E5%B9%B4%E6%8A%A5.PDF").ext, ".pdf");
  assert.throws(() => sanitizeClientFileName("avatar.png"), /仅支持上传/);
  assert.equal(validateFileMagicHeader(".pdf", Buffer.from("%PDF-1.7\nhello")), true);
  assert.equal(validateFileMagicHeader(".pdf", Buffer.from("not a pdf file!!")), false);
  assert.equal(validateFileMagicHeader(".docx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00])), true);
  assert.equal(validateFileMagicHeader(".doc", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), true);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "hiesg-client-files-"));
  const storedRows = [];
  let nextFileId = 1;
  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql);
      if (/INSERT INTO client_files/i.test(q)) {
        const row = {
          id: nextFileId++,
          client_user_id: params[0],
          file_name: params[1],
          file_ext: params[2],
          mime_type: params[3],
          file_size: params[4],
          sha256: params[5],
          storage_rel_path: params[6],
          uploaded_by: params[7],
          uploaded_by_name: params[8],
          created_at: new Date().toISOString(),
        };
        storedRows.push(row);
        return { rows: [row] };
      }
      if (/SELECT .* FROM client_files WHERE id = \$1/i.test(q)) {
        const hit = storedRows.find(r => r.id === Number(params[0]) && (params.length < 2 || r.client_user_id === Number(params[1])));
        return { rows: hit ? [hit] : [] };
      }
      if (/DELETE FROM client_files WHERE id = \$1/i.test(q)) {
        const idx = storedRows.findIndex(r => r.id === Number(params[0]) && (params.length < 2 || r.client_user_id === Number(params[1])));
        if (idx < 0) return { rows: [] };
        const [removed] = storedRows.splice(idx, 1);
        return { rows: [removed] };
      }
      return { rows: [] };
    },
  };

  try {
    const pdfPayload = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
    const uploaded = await streamUploadClientFile({
      stream: Readable.from([pdfPayload.subarray(0, 10), pdfPayload.subarray(10)]),
      clientUserId: 101,
      rawFileName: encodeURIComponent("荣晟达2026年报.pdf"),
      uploadedBy: 2,
      uploadedByName: "张顾问",
      pool: fakePool,
      storageRoot: tmpRoot,
    });
    assert.equal(uploaded.file_name, "荣晟达2026年报.pdf");
    assert.equal(uploaded.file_size, pdfPayload.length);
    assert.equal(uploaded.sha256.length, 64);

    // 伪装文件头被拦截
    await assert.rejects(
      () => streamUploadClientFile({
        stream: Readable.from([Buffer.from("this is plain text pretending to be pdf")]),
        clientUserId: 101,
        rawFileName: "fake.pdf",
        pool: fakePool,
        storageRoot: tmpRoot,
      }),
      err => err.code === "INVALID_FILE_CONTENT" && err.statusCode === 400,
    );

    // 超限流式拦截返回 413
    await assert.rejects(
      () => streamUploadClientFile({
        stream: Readable.from([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2048, 0x41)]),
        clientUserId: 101,
        rawFileName: "huge.pdf",
        maxBytes: 1024,
        pool: fakePool,
        storageRoot: tmpRoot,
      }),
      err => err.code === "FILE_TOO_LARGE" && err.statusCode === 413,
    );

    // 归属隔离：客户 102 无法下载客户 101 的文件
    await assert.rejects(
      () => resolveClientFileForDownload({ fileId: uploaded.id, clientUserId: 102, pool: fakePool, storageRoot: tmpRoot }),
      err => err.statusCode === 404,
    );
    const resolved = await resolveClientFileForDownload({ fileId: uploaded.id, clientUserId: 101, pool: fakePool, storageRoot: tmpRoot });
    assert.equal((await fs.readFile(resolved.absPath)).equals(pdfPayload), true);

    // 删除后物理文件同步清理
    await deleteClientFile({ fileId: uploaded.id, clientUserId: 101, pool: fakePool, storageRoot: tmpRoot });
    await assert.rejects(() => fs.access(resolved.absPath));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("弹窗 UI 重构与侧边栏独立资料页契约：清除 ◇ 简单菱形、使用 SVG 图标徽章、客户与员工均设侧边栏资料页", async () => {
  const [appSrc, roleCss, staffSrc, accountSrc] = await Promise.all([
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "role-home.css"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "routes", "staff.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "routes", "account.mjs"), "utf8"),
  ]);

  assert.doesNotMatch(appSrc, /◇/);
  assert.match(appSrc, /id="homeClientFiles"/);
  assert.match(appSrc, /async function renderClientFilesPage/);
  assert.match(appSrc, /cj-modal-icon-badge/);
  assert.match(appSrc, /uploadClientFileStream/);
  assert.match(roleCss, /\.cf-vault-layout/);
  assert.match(staffSrc, /router\.post\("\/clients\/:clientId\/files"/);
  assert.match(accountSrc, /router\.post\("\/files"/);
});

test("客户密码加密存档、解密展示与重设：AES-256-GCM 密文隔离、防篡改且仅对员工/管理员开放", async () => {
  const secret = "unit-test-credential-secret-2026";
  const enc1 = encryptClientPassword("EsG2026!@#", secret);
  const enc2 = encryptClientPassword("EsG2026!@#", secret);
  assert.ok(enc1.startsWith("v1:"));
  assert.notEqual(enc1, enc2);
  assert.equal(decryptClientPassword(enc1, secret), "EsG2026!@#");
  assert.equal(decryptClientPassword(enc1, "wrong-secret"), "");
  assert.equal(decryptClientPassword(`${enc1.slice(0, -2)}ff`, secret), "");

  const fakeUser = { id: 88, username: "13800138088", company_name: "青松环保有限公司", role: "client", password_hash: "", client_password_enc: "" };
  const fakePool = {
    async query(sql, params = []) {
      if (/UPDATE users/i.test(String(sql)) && Number(params[0]) === fakeUser.id) {
        fakeUser.password_hash = params[1];
        fakeUser.client_password_enc = params[2];
        return { rows: [{ id: fakeUser.id, username: fakeUser.username, company_name: fakeUser.company_name, login_enabled: true }] };
      }
      return { rows: [] };
    },
  };
  const updated = await resetClientPassword(88, "NewPass2026", {
    pool: fakePool,
    hashPasswordFn: async raw => `hash:${raw}`,
    secretOverride: secret,
  });
  assert.equal(updated.initial_password, "NewPass2026");
  assert.equal(decryptClientPassword(fakeUser.client_password_enc, secret), "NewPass2026");

  const [staffSrc, adminSrc, appSrc, opsSrc] = await Promise.all([
    fs.readFile(path.join(ROOT, "src", "routes", "staff.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "routes", "admin.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ops.js"), "utf8"),
  ]);
  assert.match(staffSrc, /router\.post\("\/clients\/:clientId\/password"/);
  assert.match(staffSrc, /client_password:\s*decryptClientPassword/);
  assert.match(adminSrc, /client_password:\s*decryptClientPassword/);
  assert.match(appSrc, /openResetClientPasswordModal/);
  assert.match(opsSrc, /data-ops-toggle-pwd/);
});
