import fs from "node:fs";
import { Router } from "express";
import POOL from "../db/pool.mjs";
import { authMiddleware, staffMiddleware } from "../middleware/auth.mjs";
import { createClientAccount, createClientAccountsBatch, decryptClientPassword, deleteClientAccount, issueClientWorkspaceToken, resetClientPassword } from "../service/auth-service.mjs";
import {
  enqueueClientFileParsing,
  getClientDossier,
  upsertClientProfile,
} from "../service/client-dossier-service.mjs";
import {
  deleteClientFile,
  listClientFiles,
  resolveClientFileForDownload,
  streamUploadClientFile,
} from "../service/client-file-service.mjs";
import {
  createAnnouncement,
  deleteAnnouncement,
  getServiceQrConfig,
  listAnnouncements,
  notifyStaffAndOwners,
  notifyUser,
  saveServiceQrConfig,
  unlockClientAccount,
  updateAnnouncement,
} from "../service/commercial-service.mjs";
import { calculateDashboardProgress } from "../service/dashboard-progress.mjs";
import { getTemplateItems } from "../templates/chengjian-template.mjs";

const router = Router();
router.use(authMiddleware, staffMiddleware);

// Shared overview exposes progress and usage counts, not report contents or fees.
router.get("/shared-overview", async (_req, res) => {
  try {
    const [clients, reports, filings, inputs, tables, calls, filesCount, profilesRes, templates] = await Promise.all([
      POOL.query("SELECT id, username, order_label, company_name, account_status, export_unlocked, unlocked_at, trial_generate_used, client_password_enc FROM users WHERE role='client' ORDER BY created_at DESC, username, id"),
      POOL.query("SELECT r.id, r.user_id, r.name, r.company_name, r.report_year, r.updated_at FROM reports r JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived' ORDER BY r.updated_at DESC"),
      POOL.query("SELECT f.report_id, f.item_id, f.page_index, f.content FROM filing_data f JOIN reports r ON r.id=f.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT i.report_id, i.item_id, i.question_label, i.answer FROM report_inputs i JOIN reports r ON r.id=i.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT t.report_id, t.item_id, t.table_data FROM report_tables t JOIN reports r ON r.id=t.report_id JOIN users u ON u.id=r.user_id WHERE u.role='client' AND r.status <> 'archived'"),
      POOL.query("SELECT l.user_id, COUNT(*)::INT AS call_count FROM usage_logs l JOIN users u ON u.id=l.user_id WHERE u.role='client' GROUP BY l.user_id"),
      POOL.query("SELECT client_user_id, COUNT(*)::INT AS file_count, COUNT(*) FILTER (WHERE parse_status = 'parsed')::INT AS parsed_file_count FROM client_files GROUP BY client_user_id").catch(() => ({ rows: [] })),
      POOL.query("SELECT client_user_id, company_name, industry_name, company_scale, company_type, updated_at FROM client_profiles").catch(() => ({ rows: [] })),
      getTemplateItems(),
    ]);
    const group = (rows, key) => rows.reduce((map, row) => { const id = String(row[key]); if (!map.has(id)) map.set(id, []); map.get(id).push(row); return map; }, new Map());
    const reportByUser = group(reports.rows, 'user_id'), filingByReport = group(filings.rows, 'report_id');
    const inputsByReport = group(inputs.rows, 'report_id'), tablesByReport = group(tables.rows, 'report_id');
    const callsByUser = new Map(calls.rows.map(row => [String(row.user_id), row.call_count]));
    const filesByUser = new Map((filesCount.rows || []).map(row => [String(row.client_user_id), row]));
    const profileByUser = new Map((profilesRes.rows || []).map(row => [String(row.client_user_id), row]));
    const data = clients.rows.map(({ client_password_enc, ...client }) => {
      const fStat = filesByUser.get(String(client.id)) || {};
      const prof = profileByUser.get(String(client.id)) || null;
      return {
        ...client,
        client_password: decryptClientPassword(client_password_enc),
        ai_call_count: callsByUser.get(String(client.id)) || 0,
        file_count: Number(fStat.file_count || 0),
        parsed_file_count: Number(fStat.parsed_file_count || 0),
        profile_ready: Boolean(prof && (prof.company_name || prof.industry_name || prof.company_scale || prof.company_type)),
        reports: (reportByUser.get(String(client.id)) || []).map(report => ({
          ...report, progress: calculateDashboardProgress({ templates, rows: filingByReport.get(String(report.id)) || [], inputs: inputsByReport.get(String(report.id)) || [], tables: tablesByReport.get(String(report.id)) || [] }),
        })),
      };
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, data });
  } catch { res.status(500).json({ ok: false, error: '客户进度暂时无法读取' }); }
});

// Uses the employee's own login token, never a delegated client token or body ID.
router.get("/onboarding", async (req, res) => {
  try {
    const result = await POOL.query("SELECT onboarding_completed_at FROM users WHERE id = $1 AND role = 'staff'", [req.userId]);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: { completed: Boolean(result.rows[0].onboarding_completed_at) } });
  } catch { res.status(503).json({ ok: false, error: "新手指引状态暂时无法读取，请稍后重试" }); }
});

router.post("/onboarding/complete", async (req, res) => {
  try {
    await POOL.query("UPDATE users SET onboarding_completed_at = COALESCE(onboarding_completed_at, NOW()) WHERE id = $1 AND role = 'staff'", [req.userId]);
    res.json({ ok: true, data: { completed: true } });
  } catch { res.status(503).json({ ok: false, error: "新手指引状态未保存，请重试" }); }
});

router.get("/clients", async (req, res) => {
  try {
    const result = await POOL.query(
      `SELECT u.id, u.username, u.order_label, u.company_name, u.account_status, u.export_unlocked, u.unlocked_at, u.trial_generate_used,
              COUNT(r.id) FILTER (WHERE r.status <> 'archived')::INT AS report_count
         FROM users u LEFT JOIN reports r ON r.user_id = u.id
        WHERE u.role = 'client'
        GROUP BY u.id ORDER BY u.created_at DESC, u.username`,
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: result.rows });
  } catch {
    res.status(500).json({ ok: false, error: "客户列表暂时无法读取" });
  }
});

router.post("/clients", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const orderLabel = String(req.body?.orderLabel || "").trim();
    const companyName = String(req.body?.companyName || username).trim();
    if (!password || password.length < 8) {
      return res.status(400).json({ ok: false, error: "请为新客户设置至少 8 位登录密码" });
    }
    const client = await createClientAccount({
      username,
      password,
      managerUserId: req.userId,
      tokenBudget: 500000,
      billingLimit: 100,
      orderLabel,
      companyName,
      exportUnlocked: false,
      allowSharedContact: req.body?.allowSharedContact !== false,
    });
    await Promise.all([
      notifyUser(client.id, {
        category: "welcome",
        title: "欢迎使用金言玉策 ESG 智能工作台",
        body: "您当前享有 1 次免费生成试用机会（推荐使用右侧批量一键生成体验整份报告）。如需导出 Word、预览打印或不限次生成，请联系专属客服解锁。",
      }).catch(() => {}),
      notifyStaffAndOwners({
        category: "client",
        title: `新客户「${client.username}」已创建`,
        body: `由 ${req.username} 创建（默认未解锁，享有 1 次免费生成试用；确认开通后请在客户列表点击解锁）。`,
        meta: { clientId: client.id, createdBy: req.userId },
      }).catch(() => {}),
    ]);
    res.status(201).json({ ok: true, data: client });
  } catch (error) {
    const status = error?.statusCode || (/duplicate key|unique/i.test(String(error?.message || "")) ? 409 : 400);
    const message = error?.statusCode === 409
      ? error.message
      : (status === 409 ? "该手机号或邮箱已被其他账号占用，请更换账号或先删除旧测试账号" : (error.message || "创建客户失败"));
    res.status(status).json({ ok: false, error: message });
  }
});

router.delete("/clients/:clientId", async (req, res) => {
  try {
    const deleted = await deleteClientAccount(req.params.clientId, {
      actorRole: req.role,
      forceUnlocked: Boolean(req.body?.force || req.query?.force === "1"),
    });
    res.json({ ok: true, data: deleted });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "删除客户失败" });
  }
});

router.post("/clients/batch", async (req, res) => {
  try {
    const summary = await createClientAccountsBatch({
      items: req.body?.items,
      sharedContact: req.body?.sharedContact || "",
      companyNames: req.body?.companyNames,
      orderLabel: req.body?.orderLabel || "",
      allowSharedContact: Boolean(req.body?.allowSharedContact),
      managerUserId: req.userId,
      defaultPassword: req.body?.defaultPassword || "",
      autoGeneratePassword: req.body?.autoGeneratePassword !== false,
      tokenBudget: 500000,
      billingLimit: 100,
      exportUnlocked: false,
    });

    if (summary.created.length > 0) {
      const previewNames = summary.created.slice(0, 5).map(r => r.companyName || r.username).join("、");
      const moreSuffix = summary.created.length > 5 ? ` 等共 ${summary.created.length} 家企业` : `（共 ${summary.created.length} 家）`;
      const createdIds = summary.created.map(r => Number(r.client.id)).filter(Number.isInteger);
      await Promise.all([
        createdIds.length
          ? POOL.query(
            `INSERT INTO user_notifications (user_id, category, title, body, meta)
             SELECT uid, 'welcome', $2, $3, '{}'::jsonb
               FROM unnest($1::int[]) AS uid`,
            [
              createdIds,
              "欢迎使用金言玉策 ESG 智能工作台",
              "您当前享有 1 次免费生成试用机会（推荐使用右侧批量一键生成体验整份报告）。如需导出 Word、预览打印或不限次生成，请联系专属客服解锁。",
            ],
          ).catch(() => {})
          : Promise.resolve(),
        notifyStaffAndOwners({
          category: "client",
          title: `已批量创建 ${summary.created.length} 个客户账号`,
          body: `由 ${req.username} 批量创建：${previewNames}${moreSuffix}。所有员工账号均可查看、进入填报或一键解锁。`,
          meta: { batchCount: summary.created.length, createdBy: req.userId },
        }).catch(() => {}),
      ]);
    }

    res.status(summary.createdCount > 0 ? 201 : 200).json({ ok: true, data: summary });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "批量创建客户失败" });
  }
});

router.post("/clients/:clientId/unlock", async (req, res) => {
  try {
    const unlocked = req.body?.unlocked === undefined ? true : Boolean(req.body.unlocked);
    const client = await unlockClientAccount(req.params.clientId, req.userId, { unlocked });
    res.json({ ok: true, data: client });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "解锁操作失败" });
  }
});

router.post("/clients/:clientId/password", async (req, res) => {
  try {
    const updated = await resetClientPassword(req.params.clientId, req.body?.password);
    res.json({ ok: true, data: updated });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "客户密码设置失败" });
  }
});

// 客户专属文件库（doc / docx / pdf，原生流式直落盘，全员工共享可见）
router.get("/clients/:clientId/files", async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const check = await POOL.query("SELECT id FROM users WHERE id = $1 AND role = 'client'", [clientId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "客户账号不存在" });
    const files = await listClientFiles(clientId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: files });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "文件列表读取失败" });
  }
});

router.post("/clients/:clientId/files", async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const check = await POOL.query("SELECT id FROM users WHERE id = $1 AND role = 'client'", [clientId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "客户账号不存在" });
    const rawFileName = req.get("x-file-name") || req.query.fileName || "";
    const uploaded = await streamUploadClientFile({
      stream: req,
      clientUserId: clientId,
      rawFileName,
      uploadedBy: req.userId,
      uploadedByName: req.account?.display_name || req.username || "",
    });
    enqueueClientFileParsing(uploaded.id);
    res.status(201).json({ ok: true, data: { ...uploaded, parse_status: "queued" } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, code: error.code, error: error.message || "文件上传失败" });
  }
});

router.post("/clients/:clientId/files/:fileId/reparse", async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const fileId = Number(req.params.fileId);
    const check = await POOL.query("SELECT id FROM client_files WHERE id = $1 AND client_user_id = $2", [fileId, clientId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "文件不存在" });
    await POOL.query("UPDATE client_files SET parse_status = 'queued', parse_error = '' WHERE id = $1", [fileId]);
    enqueueClientFileParsing(fileId, { forceOcr: Boolean(req.body?.forceOcr) });
    res.json({ ok: true, data: { id: fileId, parse_status: "queued", forceOcr: Boolean(req.body?.forceOcr) } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "重新解析提交失败" });
  }
});

router.get("/clients/:clientId/dossier", async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const check = await POOL.query("SELECT id FROM users WHERE id = $1 AND role = 'client'", [clientId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "客户账号不存在" });
    const dossier = await getClientDossier(clientId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: dossier });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "企业资料库读取失败" });
  }
});

router.put("/clients/:clientId/profile", async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const check = await POOL.query("SELECT id FROM users WHERE id = $1 AND role = 'client'", [clientId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "客户账号不存在" });
    const profile = await upsertClientProfile(clientId, req.body || {}, {
      updatedBy: req.userId,
      mergeOnlyEmptyScalars: false,
    });
    res.json({ ok: true, data: profile });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "企业画像保存失败" });
  }
});

router.get("/clients/:clientId/files/:fileId/download", async (req, res) => {
  try {
    const { record, absPath } = await resolveClientFileForDownload({
      fileId: req.params.fileId,
      clientUserId: Number(req.params.clientId),
    });
    const inline = req.query.inline === "1" && record.file_ext === ".pdf";
    res.setHeader("Content-Type", record.mime_type || "application/octet-stream");
    res.setHeader("Content-Length", String(record.file_size || 0));
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(record.file_name)}`);
    fs.createReadStream(absPath).pipe(res);
  } catch (error) {
    res.status(error.statusCode || 404).json({ ok: false, error: error.message || "文件下载失败" });
  }
});

router.delete("/clients/:clientId/files/:fileId", async (req, res) => {
  try {
    const deleted = await deleteClientFile({
      fileId: req.params.fileId,
      clientUserId: Number(req.params.clientId),
    });
    res.json({ ok: true, data: deleted });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "文件删除失败" });
  }
});

// 员工/管理员运营配置接口：客服二维码、客户首页栏目、站内通知推送
router.get("/ops/service-qr", async (_req, res) => {
  try { res.json({ ok: true, data: await getServiceQrConfig() }); }
  catch (error) { res.status(500).json({ ok: false, error: error.message || "客服二维码读取失败" }); }
});

router.put("/ops/service-qr", async (req, res) => {
  try {
    const saved = await saveServiceQrConfig({ qrData: req.body?.qrData, note: req.body?.note, updatedBy: req.userId });
    res.json({ ok: true, data: saved });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.get("/ops/announcements", async (_req, res) => {
  try { res.json({ ok: true, data: await listAnnouncements({ includeDrafts: true }) }); }
  catch (error) { res.status(500).json({ ok: false, error: error.message || "栏目列表读取失败" }); }
});

router.post("/ops/announcements", async (req, res) => {
  try {
    const created = await createAnnouncement({ ...(req.body || {}), createdBy: req.userId });
    res.status(201).json({ ok: true, data: created });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.patch("/ops/announcements/:id", async (req, res) => {
  try {
    const updated = await updateAnnouncement(req.params.id, req.body || {});
    res.json({ ok: true, data: updated });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.delete("/ops/announcements/:id", async (req, res) => {
  try {
    const deleted = await deleteAnnouncement(req.params.id);
    res.json({ ok: true, data: deleted });
  } catch (error) { res.status(400).json({ ok: false, error: error.message }); }
});

router.post("/ops/notifications/broadcast", async (req, res) => {
  try {
    const title = String(req.body?.title || "").trim();
    const body = String(req.body?.body || "").trim();
    const targetRole = String(req.body?.targetRole || "all").trim();
    if (!title) return res.status(400).json({ ok: false, error: "通知标题不能为空" });
    const where = targetRole === "client" ? "role = 'client'" : targetRole === "staff" ? "role IN ('staff', 'owner')" : "role IN ('client', 'staff', 'owner')";
    const users = await POOL.query(`SELECT id FROM users WHERE account_status = 'active' AND ${where}`);
    for (const row of users.rows) {
      await notifyUser(row.id, { category: "announcement", title, body, meta: { fromStaff: req.userId, senderName: req.username, targetRole } });
    }
    res.status(201).json({ ok: true, data: { sent: users.rows.length } });
  } catch (error) { res.status(500).json({ ok: false, error: error.message || "发送通知失败" }); }
});

router.get("/ops/notifications/recent", async (_req, res) => {
  try {
    const resRows = await POOL.query(
      `SELECT MIN(id) AS id, title, body,
              COALESCE(meta->>'targetRole', 'all') AS target_role,
              COALESCE(meta->>'senderName', '') AS sender_name,
              COUNT(*)::INT AS recipient_count,
              MAX(created_at) AS created_at
         FROM user_notifications
        WHERE category = 'announcement'
        GROUP BY title, body, COALESCE(meta->>'targetRole', 'all'), COALESCE(meta->>'senderName', ''), date_trunc('minute', created_at)
        ORDER BY MAX(created_at) DESC
        LIMIT 12`,
    );
    res.json({ ok: true, data: resRows.rows });
  } catch {
    res.status(500).json({ ok: false, error: "历史通知读取失败" });
  }
});

router.post("/clients/:clientId/workspace", async (req, res) => {
  const clientId = Number(req.params.clientId);
  if (!Number.isInteger(clientId) || clientId < 1) return res.status(400).json({ ok: false, error: "客户编号无效" });
  try {
    const result = await POOL.query(
      "SELECT id, username, order_label FROM users WHERE id = $1 AND role = 'client' AND account_status = 'active'",
      [clientId],
    );
    const client = result.rows[0];
    if (!client) return res.status(403).json({ ok: false, error: "客户不存在或工作区已停用" });
    res.json({ ok: true, data: { client, token: issueClientWorkspaceToken(req.userId, client.id) } });
  } catch {
    res.status(500).json({ ok: false, error: "客户工作区暂时无法进入" });
  }
});

export default router;
