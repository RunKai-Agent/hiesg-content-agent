import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkClientExportAccess,
  consumeClientTrialGenerate,
  isLockedClientSelf,
  updateUserProfile,
} from "../src/service/commercial-service.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createFakePool(initialUser = {}) {
  const user = {
    id: 101,
    username: "new_client_a",
    role: "client",
    account_status: "active",
    export_unlocked: false,
    trial_generate_used: 0,
    trial_generate_batch_id: "",
    display_name: "",
    company_name: "",
    phone: "",
    avatar_data: "",
    ...initialUser,
  };
  const notifications = [];
  const pool = {
    user,
    notifications,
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

test("未解锁新客户仅允许 1 次批量生成（同 batchId 多次并发共享第 1 次），第 2 次被硬拦截并通知员工", async () => {
  const pool = createFakePool({ export_unlocked: false, trial_generate_used: 0 });
  const req = { userId: 101, username: "new_client_a", role: "client", isDelegated: false, account: { ...pool.user } };
  assert.equal(isLockedClientSelf(req), true);

  // 第 1 批（同 batchId 并发两次）均放行
  const firstA = await consumeClientTrialGenerate(req, "qf-batch-1", pool);
  const firstB = await consumeClientTrialGenerate(req, "qf-batch-1", pool);
  assert.equal(firstA.allowed, true);
  assert.equal(firstB.allowed, true);
  assert.equal(pool.user.trial_generate_used, 1);

  // 第 2 批（新 batchId 或单条）被拦截，并通知员工/管理员
  const second = await consumeClientTrialGenerate(req, "qf-batch-2", pool);
  assert.equal(second.allowed, false);
  assert.equal(second.code, "CLIENT_UNLOCK_REQUIRED");
  assert.equal(second.reason, "generate_limit");
  assert.equal(pool.notifications.length, 2);

  // 员工代进未解锁客户工作区不受限制
  const delegatedReq = { userId: 101, actorUserId: 2, username: "new_client_a", role: "client", isDelegated: true, account: { ...pool.user } };
  const delegatedRes = await consumeClientTrialGenerate(delegatedReq, "qf-batch-3", pool);
  assert.equal(delegatedRes.allowed, true);
});

test("未解锁新客户导出 Word 与预览打印被拦截，解锁后或员工代进直接放行", async () => {
  const pool = createFakePool({ export_unlocked: false });
  const lockedReq = { userId: 101, username: "new_client_a", role: "client", isDelegated: false, account: { ...pool.user } };
  const exp = await checkClientExportAccess(lockedReq, "export", pool);
  assert.equal(exp.allowed, false);
  assert.equal(exp.code, "CLIENT_UNLOCK_REQUIRED");

  const prt = await checkClientExportAccess(lockedReq, "print", pool);
  assert.equal(prt.allowed, false);
  assert.equal(prt.reason, "print");

  const unlockedReq = { userId: 101, username: "new_client_a", role: "client", isDelegated: false, account: { ...pool.user, export_unlocked: true } };
  assert.equal((await checkClientExportAccess(unlockedReq, "export", pool)).allowed, true);

  const staffDelegated = { userId: 101, actorUserId: 2, username: "new_client_a", role: "client", isDelegated: true, account: { ...pool.user, export_unlocked: false } };
  assert.equal((await checkClientExportAccess(staffDelegated, "export", pool)).allowed, true);
});

test("个人资料与头像保存校验合法格式并拒绝非法 DataURL", async () => {
  const pool = createFakePool();
  const validPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const updated = await updateUserProfile(101, { displayName: "李顾问", companyName: "金言玉策咨询", phone: "13800138000", avatarData: validPng }, pool);
  assert.equal(updated.display_name, "李顾问");
  assert.equal(updated.company_name, "金言玉策咨询");
  assert.equal(updated.avatar_data, validPng);

  await assert.rejects(
    () => updateUserProfile(101, { avatarData: "javascript:alert(1)" }, pool),
    /仅支持/,
  );
});

test("前端契约：管理员页仅建员工、员工首页建客户与解锁、客户隐藏我的客户与账号用量、去客服图标、通知/资料/二维码就绪", async () => {
  const [opsSrc, appSrc, ux5Src, ux6Src, qrSvg] = await Promise.all([
    fs.readFile(path.join(ROOT, "outputs", "ops.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "app.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v5.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "ux-v6.js"), "utf8"),
    fs.readFile(path.join(ROOT, "outputs", "assets", "service-qr-default.svg"), "utf8"),
  ]);

  // 1. /ops 移除新建客户表单，保留新建员工 + 客户解锁/二维码/公告管理
  assert.match(opsSrc, /id="createStaff"/);
  assert.doesNotMatch(opsSrc, /id="createClient"/);
  assert.match(opsSrc, /data-client-unlock/);
  assert.match(opsSrc, /opsQrForm/);
  assert.match(opsSrc, /opsAnnForm/);

  // 2. 首页去掉客服图标，实装通知、个人资料与头像、员工新建客户、解锁按钮、客户公告文章栏目
  assert.doesNotMatch(appSrc, /客服暂未开通/);
  assert.doesNotMatch(appSrc, /通知暂未开通/);
  assert.match(appSrc, /id="homeNotifyBtn"/);
  assert.match(appSrc, /id="profileEditBtn"/);
  assert.match(appSrc, /id="staffCreateClientBtn"/);
  assert.match(appSrc, /data-client-unlock/);
  assert.match(appSrc, /id="clientFeedSection"/);

  // 3. 客户工作台隐藏账号与用量，接入二维码锁控与批量试用引导
  assert.match(appSrc, /if \(isPureClient\(\)\) accountButton\.hidden = true/);
  assert.match(ux6Src, /isPureClient/);
  assert.match(appSrc, /confirmSingleTrialVsBatch/);
  assert.match(appSrc, /showServiceQrModal\("export"\)/);
  assert.match(appSrc, /showServiceQrModal\("print"\)/);
  assert.match(ux5Src, /qfTrialBanner/);
  assert.match(ux5Src, /CLIENT_UNLOCK_REQUIRED/);
  assert.match(qrSvg, /<svg/);
});
