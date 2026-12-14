import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createClientAccountsBatch, decryptClientPassword, deleteClientAccount, deleteStaffUser, encryptClientPassword, generateInitialClientPassword, parseContactAccountIdentifier, resetClientPassword } from "../src/service/auth-service.mjs";
import {
  buildProfileSummaryText,
  deterministicExtractDossier,
  extractWithMinerU,
  loadClientVaultSourcesForFiling,
  upsertClientProfile,
} from "../src/service/client-dossier-service.mjs";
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

test("账号安全删除：测试/未解锁客户允许员工删除并清盘，正式已解锁客户需管理员强制删除，员工可单独删除", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "hiesg-del-client-"));
  const users = [
    { id: 301, username: "13800138301", company_name: "测试试用企业", role: "client", export_unlocked: false },
    { id: 302, username: "13800138302", company_name: "正式已解锁企业", role: "client", export_unlocked: true },
    { id: 401, username: "13800138401", company_name: "", role: "staff", export_unlocked: true },
  ];
  await fs.mkdir(path.join(tmpRoot, "301"), { recursive: true });
  await fs.writeFile(path.join(tmpRoot, "301", "sample.pdf"), "%PDF-1.7");

  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql);
      if (/SELECT id, username, company_name, role, export_unlocked FROM users/i.test(q)) {
        const hit = users.find(u => u.id === Number(params[0]));
        return { rows: hit ? [hit] : [] };
      }
      if (/DELETE FROM users WHERE id = \$1 AND role = 'client'/i.test(q)) {
        const idx = users.findIndex(u => u.id === Number(params[0]) && u.role === "client");
        if (idx < 0) return { rows: [] };
        const [removed] = users.splice(idx, 1);
        return { rows: [removed] };
      }
      if (/DELETE FROM users WHERE id = \$1 AND role = 'staff'/i.test(q)) {
        const idx = users.findIndex(u => u.id === Number(params[0]) && u.role === "staff");
        if (idx < 0) return { rows: [] };
        const [removed] = users.splice(idx, 1);
        return { rows: [removed] };
      }
      return { rows: [] };
    },
  };

  try {
    // 员工删除已解锁正式客户被拦截
    await assert.rejects(
      () => deleteClientAccount(302, { actorRole: "staff", forceUnlocked: false, pool: fakePool, storageRoot: tmpRoot }),
      err => err.statusCode === 403,
    );
    // 员工可直接删除未解锁测试账号，且磁盘目录同步清理
    const delTest = await deleteClientAccount(301, { actorRole: "staff", pool: fakePool, storageRoot: tmpRoot });
    assert.equal(delTest.username, "13800138301");
    await assert.rejects(() => fs.access(path.join(tmpRoot, "301")));
    // 管理员带 forceUnlocked 可删除已解锁客户
    const delFormal = await deleteClientAccount(302, { actorRole: "owner", forceUnlocked: true, pool: fakePool, storageRoot: tmpRoot });
    assert.equal(delFormal.username, "13800138302");
    // 删除员工账号
    const delStaff = await deleteStaffUser(401, { pool: fakePool });
    assert.equal(delStaff.username, "13800138401");
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("企业全息信息抽取、ESG 自动模块归类、增量合并（不覆盖人工编辑）与 ESG 填报直连同步", async () => {
  const sampleDoc = [
    "企业名称：北京青山绿水新能源科技有限公司",
    "企业地址：北京市海淀区中关村环保科技示范园8号楼",
    "企业类型：民营高新技术企业",
    "企业规模：中型企业，员工人数 420 人，年营收 3.6 亿元",
    "所属行业：新能源与环保设备制造",
    "主营业务：专注分布式光伏储能系统及工业余热回收装置研发与制造。",
    "案例简介：2025年公司在怀柔生产基地实施屋顶光伏与智慧微电网改造项目，全年清洁电力替代率达 46%，减少二氧化碳排放 1,850 吨。",
    "获得奖项：2025年荣获“国家级绿色工厂”称号；入选“国家级专精特新小巨人企业”。",
  ].join("\n");

  const extracted = deterministicExtractDossier(sampleDoc, "青山绿水企业介绍与获奖资料.pdf");
  assert.equal(extracted.company_name, "北京青山绿水新能源科技有限公司");
  assert.match(extracted.company_address, /北京市海淀区/);
  assert.match(extracted.company_type, /民营高新技术企业/);
  assert.match(extracted.company_scale, /420/);
  assert.ok(extracted.case_summary.length >= 1);
  assert.ok(extracted.awards.length >= 1);
  assert.ok(["awards_cases", "company_profile", "environment"].includes(extracted.esg_module));

  // 测试 upsertClientProfile 增量合并与不覆盖已有字段
  const profileStore = new Map();
  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql);
      if (/SELECT id, username, company_name, order_label FROM users/i.test(q)) {
        return { rows: [{ id: 501, username: "13800138501", company_name: "13800138501", order_label: "" }] };
      }
      if (/SELECT \* FROM client_profiles WHERE client_user_id/i.test(q)) {
        const p = profileStore.get(Number(params[0]));
        return { rows: p ? [p] : [] };
      }
      if (/INSERT INTO client_profiles/i.test(q)) {
        const row = {
          client_user_id: params[0],
          company_name: params[1],
          company_address: params[2],
          company_type: params[3],
          company_scale: params[4],
          industry_name: params[5],
          business_summary: params[6],
          established_years: params[7],
          is_listed: params[8],
          qualifications: JSON.parse(params[9]),
          case_summary: JSON.parse(params[10]),
          awards: JSON.parse(params[11]),
          performance_metrics: JSON.parse(params[12]),
          esg_highlights: JSON.parse(params[13]),
          source_map: JSON.parse(params[14]),
          updated_at: new Date().toISOString(),
        };
        profileStore.set(Number(params[0]), row);
        return { rows: [row] };
      }
      if (/FROM client_files/i.test(q)) {
        return {
          rows: [{
            id: 77,
            file_name: "青山绿水企业介绍与获奖资料.pdf",
            file_ext: ".pdf",
            sha256: "a".repeat(64),
            esg_module: extracted.esg_module,
            esg_module_label: extracted.esg_module_label,
            extracted_text: sampleDoc,
            extracted_chars: sampleDoc.length,
            ai_summary: extracted.summary,
            created_at: new Date().toISOString(),
          }],
        };
      }
      return { rows: [] };
    },
  };

  // 第一次自动提取入库（username 占位会被真实企业全称替换）
  const p1 = await upsertClientProfile(501, extracted, {
    mergeOnlyEmptyScalars: true,
    sourceFileName: "资料1.pdf",
    pool: fakePool,
  });
  assert.equal(p1.company_name, "北京青山绿水新能源科技有限公司");
  assert.equal(p1.source_map.company_name, "资料1.pdf");

  // 第二次自动提取尝试覆盖 company_name：应保留原值，同时增量追加新奖项
  const p2 = await upsertClientProfile(501, {
    company_name: "另一家误识别企业有限公司",
    awards: [{ name: "北京市工业碳中和示范单位", issuer: "北京市经信局", year: "2025", source_file: "资料2.pdf" }],
  }, {
    mergeOnlyEmptyScalars: true,
    sourceFileName: "资料2.pdf",
    pool: fakePool,
  });
  assert.equal(p2.company_name, "北京青山绿水新能源科技有限公司");
  assert.ok(p2.awards.some(a => a.name.includes("北京市工业碳中和示范单位")));

  // ESG 填报直连同步：自动输出全息档案 + 已解析文件列表
  const vault = await loadClientVaultSourcesForFiling(501, fakePool);
  assert.equal(vault.sources.length, 2);
  assert.equal(vault.sources[0].from_client_vault, true);
  assert.match(buildProfileSummaryText(vault.profile), /北京青山绿水新能源科技有限公司/);
});

test("MinerU 云端解析客户端：v4 Token 模式 OSS PUT 无额外请求头、v1 无 Token 轻量模式自动回退", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hiesg-mineru-"));
  const sampleFile = path.join(tmpDir, "scan.pdf");
  await fs.writeFile(sampleFile, "%PDF-1.7\nhello");
  const prevToken = process.env.MINERU_API_TOKEN;
  const prevProvider = process.env.DOC_OCR_PROVIDER;

  try {
    // 1. 验证无 Token 自动走 v1 Agent 轻量解析接口
    delete process.env.MINERU_API_TOKEN;
    delete process.env.DOC_OCR_PROVIDER;
    const callsV1 = [];
    const mockFetchV1 = async (url, init = {}) => {
      callsV1.push({ url: String(url), method: init.method || "GET", headers: init.headers || {} });
      if (String(url).includes("/api/v1/agent/parse/file")) {
        return { ok: true, json: async () => ({ code: 0, data: { task_id: "t-v1", file_url: "https://oss.example/upload-v1" } }) };
      }
      if (String(url) === "https://oss.example/upload-v1") {
        assert.equal(init.method, "PUT");
        assert.equal(Object.keys(init.headers || {}).length, 0);
        return { ok: true, status: 200 };
      }
      if (String(url).includes("/api/v1/agent/parse/t-v1")) {
        return { ok: true, json: async () => ({ code: 0, data: { state: "done", markdown_url: "https://cdn.example/out.md" } }) };
      }
      if (String(url) === "https://cdn.example/out.md") {
        return { ok: true, text: async () => "# 扫描件标题\n企业名称：测试制造有限公司" };
      }
      throw new Error(`unexpected url ${url}`);
    };
    const resV1 = await extractWithMinerU(sampleFile, "scan.pdf", { fileSize: 100, fetchImpl: mockFetchV1, pollIntervalMs: 1 });
    assert.equal(resV1.engine, "mineru_agent_free");
    assert.match(resV1.text, /测试制造有限公司/);
    assert.equal(callsV1.length, 4);

    // 2. 验证配置 Token 时走 v4 精准批量接口且 PUT 签名 URL 无多余请求头
    process.env.MINERU_API_TOKEN = "mock-test-token-placeholder";
    const mockFetchV4 = async (url, init = {}) => {
      if (String(url).includes("/api/v4/file-urls/batch")) {
        assert.equal(init.headers.Authorization, "Bearer mock-test-token-placeholder");
        return { ok: true, json: async () => ({ code: 0, data: { batch_id: "b-v4", file_urls: ["https://oss.example/upload-v4"] } }) };
      }
      if (String(url) === "https://oss.example/upload-v4") {
        assert.equal(init.method, "PUT");
        assert.equal(Object.keys(init.headers || {}).length, 0);
        return { ok: true, status: 200 };
      }
      if (String(url).includes("/api/v4/extract-results/batch/b-v4")) {
        return { ok: true, json: async () => ({ code: 0, data: { extract_result: [{ state: "done", full_zip_url: "https://cdn.example/out.zip" }] } }) };
      }
      if (String(url) === "https://cdn.example/out.zip") {
        // 用 Python 现场打包一个包含 full.md 的最小内存 zip 供测试
        const { execFileSync } = await import("node:child_process");
        const b64 = execFileSync("python3", ["-c", "import io,zipfile,base64; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr('full.md','# MinerU v4 解析正文\\n企业地址：上海市浦东新区'); z.close(); print(base64.b64encode(b.getvalue()).decode())"]).toString().trim();
        const buf = Buffer.from(b64, "base64");
        return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
      }
      throw new Error(`unexpected url ${url}`);
    };
    const resV4 = await extractWithMinerU(sampleFile, "scan.pdf", { fileSize: 100, fetchImpl: mockFetchV4, pollIntervalMs: 1 });
    assert.equal(resV4.engine, "mineru_v4_cloud");
    assert.match(resV4.text, /上海市浦东新区/);
  } finally {
    if (prevToken === undefined) delete process.env.MINERU_API_TOKEN; else process.env.MINERU_API_TOKEN = prevToken;
    if (prevProvider === undefined) delete process.env.DOC_OCR_PROVIDER; else process.env.DOC_OCR_PROVIDER = prevProvider;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("前后端完整升级契约：手动保存按钮、单模块 AI 精修、全息资料库、删除确认与扩容沉睡模块文档", async () => {
  const [appSrc, ux5Src, ux6Src, opsSrc, filingSrc, scalingDoc] = await Promise.all([
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v5.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v6.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ops.js"), "utf8"),
    fs.readFile(path.join(ROOT, "src", "routes", "filing.mjs"), "utf8"),
    fs.readFile(path.join(ROOT, "SCALING_AND_DORMANT_MODULES.md"), "utf8"),
  ]);

  // 手动保存 + Ctrl/Cmd+S + 资料库带入按钮
  assert.match(appSrc, /id="manualSaveBtn"/);
  assert.match(appSrc, /id="editorSaveBtn"/);
  assert.match(appSrc, /id="fillFromVaultBtn"/);
  assert.match(appSrc, /openDeleteClientModal/);
  assert.match(appSrc, /cf-dossier-card/);
  // 单项 / 单模块 AI 精修 + 一键撤销
  assert.match(ux5Src, /id="qfRefinePane"/);
  assert.match(ux5Src, /async function runScopedRefine/);
  assert.match(ux5Src, /id="qfRefineUndoBtn"/);
  // 图1 客户资料库直连标签
  assert.match(ux6Src, /来自客户资料库/);
  // /ops 删除员工与删除客户
  assert.match(opsSrc, /data-staff-delete/);
  assert.match(opsSrc, /data-client-delete/);
  // 后端直连资料库与扩容文档
  assert.match(filingSrc, /hydrateReportFromClientVault/);
  assert.match(filingSrc, /vault-profile/);
  assert.match(scalingDoc, /FILE_PARSE_CONCURRENCY/);
  assert.match(scalingDoc, /DOC_OCR_PROVIDER=mineru_local/);
  assert.match(scalingDoc, /CLIENT_STORAGE_DRIVER=s3/);
  // 全站 AI 区域免责声明覆盖
  assert.match(ux5Src, /AI 免责声明/);
  assert.match(ux6Src, /AI 免责声明/);
  assert.match(appSrc, /cf-ai-disclaimer/);
  assert.match(appSrc, /注意事项：/);
  assert.match(appSrc, /brand\.after\(homeButton\)/);
  assert.match(appSrc, /cj-onboarding-v2/);
  assert.match(appSrc, /editor-ai-disclaimer/);
  assert.match(appSrc, /report-preview-ai-disclaimer/);
});

test("《2025年北京市企业社会责任优秀案例申报书》专项提取：表格别名、勾选框资质/规模/年限与27项双年度绩效指标", () => {
  const filledDeclaration = [
    "附件1 2025年北京市企业社会责任优秀案例申报书",
    "| 案例名称 | 绿色智造与社区共建双碳实践 |",
    "| 申报单位名称 | 北京京城智造环保科技有限公司 |",
    "| 申报单位地址 | 北京市大兴区亦庄经济技术开发区荣华中路18号 |",
    "| 单位类型（注1） | 民营 |",
    "| 所处行业（注2） | 制造业 |",
    "| 成立年限 | ○3年以内 ○3-5年 ○5-10年 ●10-20年 ○20-30年 ○30年以上 |",
    "| 企业资质 | ●国高新 ●专精特新 ○市级小巨人 ☑国家小巨人 ○隐形冠军 ○单项冠军 ○独角兽 ○其他（ ） |",
    "| 是否上市 | ○是 ●否 |",
    "| 企业规模（注3） | □大型企业 ☑中型企业 □小微企业 |",
    "| 案例简介（500字以内） | 2024年公司投入环保改造资金480万元，建成屋顶分布式光伏并实现中水回用，年减少二氧化碳排放1600吨，同时组织员工开展12次社区环保公益行动。 |",
    "| 案例获得奖项 | 2024年北京市绿色工厂示范企业；2025年中国工业碳达峰领跑者企业 |",
    "申报企业主要经济指标及社会责任绩效表",
    "| 1 | 销售（营业）收入 | 万元 | 28500 | 24100 | 含主营设备销售 |",
    "| 7 | 万元产值能耗 | 吨标煤 | 0.12 | 0.15 | |",
    "| 9 | 员工总数 | 人 | 360 | 328 | |",
    "| 15 | 培训覆盖率 | % | 98.5 | 95.0 | |",
    "| 19 | 环保投入 | 万元 | 480 | 310 | |",
    "| 20 | 能源消耗总量 | 万吨 | / | / | 非高耗能企业 |",
    "| 23 | 创新研发投入 | 万元 | 1950 | 1620 | |",
    "| 27 | 公益慈善专项总额 | 万元 | 65 | 48 | |",
  ].join("\n");

  const extracted = deterministicExtractDossier(filledDeclaration, "2025年北京市企业社会责任优秀案例申报书.docx");
  assert.equal(extracted.company_name, "北京京城智造环保科技有限公司");
  assert.equal(extracted.company_address, "北京市大兴区亦庄经济技术开发区荣华中路18号");
  assert.equal(extracted.company_type, "民营");
  assert.equal(extracted.industry_name, "制造业");
  assert.equal(extracted.established_years, "10-20年");
  assert.equal(extracted.is_listed, "否");
  assert.equal(extracted.company_scale, "中型企业");
  assert.deepEqual(extracted.qualifications, ["国高新", "专精特新", "国家小巨人"]);
  assert.equal(extracted.case_summary.length, 1);
  assert.equal(extracted.case_summary[0].title, "绿色智造与社区共建双碳实践");
  assert.match(extracted.case_summary[0].summary, /480万元/);
  assert.equal(extracted.awards.length, 2);
  // 能源消耗总量填了 "/" 应自动过滤，其余 7 项定量指标完整提取
  assert.equal(extracted.performance_metrics.length, 7);
  const envRow = extracted.performance_metrics.find(m => m.name === "环保投入");
  assert.equal(envRow.year_2024, "480");
  assert.equal(envRow.year_2023, "310");
  assert.equal(envRow.dimension, "环境");
  const summaryText = buildProfileSummaryText(extracted);
  assert.match(summaryText, /企业资质：国高新、专精特新、国家小巨人/);
  assert.match(summaryText, /环保投入：2024年 480万元；2023年 310万元/);
});

test("同一手机号/邮箱批量创建多家企业账号：自动分配独立子账号序号，保留共用 phone/email", async () => {
  const existingUsers = [
    { id: 1, username: "13800138999", phone: "13800138999", email: "", role: "client", company_name: "已有总公司" },
  ];
  let nextId = 600;
  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql);
      if (/SELECT username, phone, lower\(email\) AS email FROM users/i.test(q)) {
        return { rows: existingUsers.map(u => ({ username: u.username, phone: u.phone, email: u.email.toLowerCase() })) };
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

  // 模式 1：同一个手机号批量创建 3 家企业（库里已有 13800138999，应自动分配 #2、#3、#4）
  const phoneSummary = await createClientAccountsBatch({
    sharedContact: "13800138999",
    companyNames: ["北京一分公司", "北京二分公司", "北京三分公司"],
    orderLabel: "2026集团ESG",
    defaultPassword: "GroupPass2026",
    managerUserId: 12,
    pool: fakePool,
    hashPasswordFn: async raw => `hash:${raw}`,
  });
  assert.equal(phoneSummary.createdCount, 3);
  assert.equal(phoneSummary.failedCount, 0);
  assert.deepEqual(phoneSummary.created.map(r => r.username), ["13800138999#2", "13800138999#3", "13800138999#4"]);
  assert.deepEqual(phoneSummary.created.map(r => r.client.phone), ["13800138999", "13800138999", "13800138999"]);

  // 模式 2：同一个邮箱批量创建 2 家企业（应分配 esg@group.com 与 esg@group.com#2）
  const emailSummary = await createClientAccountsBatch({
    sharedContact: "ESG@Group.com",
    companyNames: ["集团环保子公司", "集团能源子公司"],
    defaultPassword: "GroupPass2026",
    managerUserId: 12,
    pool: fakePool,
    hashPasswordFn: async raw => `hash:${raw}`,
  });
  assert.equal(emailSummary.createdCount, 2);
  assert.deepEqual(emailSummary.created.map(r => r.username), ["esg@group.com", "esg@group.com#2"]);
  assert.deepEqual(emailSummary.created.map(r => r.client.email), ["esg@group.com", "esg@group.com"]);
});
