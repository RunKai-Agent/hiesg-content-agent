import fs from "node:fs";
import { Router } from "express";
import { authMiddleware } from "../middleware/auth.mjs";
import { getAccountOverview } from "../service/accounting-service.mjs";
import {
  deleteClientFile,
  listClientFiles,
  resolveClientFileForDownload,
  streamUploadClientFile,
} from "../service/client-file-service.mjs";
import {
  enqueueClientFileParsing,
  getClientDossier,
  upsertClientProfile,
} from "../service/client-dossier-service.mjs";
import {
  getServiceQrConfig,
  getUserProfile,
  listAnnouncements,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateUserProfile,
} from "../service/commercial-service.mjs";
import POOL from "../db/pool.mjs";

const router = Router();
router.use(authMiddleware);

router.get("/overview", async (req, res) => {
  try {
    if (req.isDelegated) return res.status(403).json({ ok: false, error: "员工工作区不能查看客户额度" });
    if (req.role === "staff") {
      const result = await POOL.query(
        "SELECT id, username, order_label, company_name, account_status, export_unlocked, trial_generate_used FROM users WHERE role = 'client' ORDER BY created_at DESC, username",
      );
      res.setHeader("Cache-Control", "no-store");
      return res.json({ ok: true, data: { account: { username: req.username, role: "staff", account_status: req.account.account_status }, clients: result.rows } });
    }
    const data = await getAccountOverview(req.userId);
    if (!data) return res.status(404).json({ ok: false, error: "账号不存在" });
    data.costCurrency = process.env.ESG_BILLING_CURRENCY || "部署计价单位";
    res.json({ ok: true, data });
  } catch (error) {
    res.status(500).json({ ok: false, error: "账号用量暂时无法读取" });
  }
});

router.get("/profile", async (req, res) => {
  try {
    const profile = await getUserProfile(req.actorUserId || req.userId);
    if (!profile) return res.status(404).json({ ok: false, error: "账号不存在" });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: profile });
  } catch {
    res.status(500).json({ ok: false, error: "个人资料暂时无法读取" });
  }
});

router.patch("/profile", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const updated = await updateUserProfile(targetId, {
      displayName: req.body?.displayName,
      companyName: req.body?.companyName,
      phone: req.body?.phone,
      avatarData: req.body?.avatarData,
    });
    res.json({ ok: true, data: updated });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "个人资料保存失败" });
  }
});

router.get("/notifications", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await listUserNotifications(targetId, { limit: req.query.limit });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "通知暂时无法读取" });
  }
});

router.post("/notifications/:id/read", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await markNotificationRead(targetId, req.params.id);
    res.json({ ok: true, data });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message || "标记已读失败" });
  }
});

router.post("/notifications/read-all", async (req, res) => {
  try {
    const targetId = req.actorUserId || req.userId;
    const data = await markAllNotificationsRead(targetId);
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "全部已读失败" });
  }
});

router.get("/announcements", async (_req, res) => {
  try {
    const items = await listAnnouncements({ includeDrafts: false });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: items });
  } catch {
    res.status(500).json({ ok: false, error: "首页栏目暂时无法读取" });
  }
});

router.get("/service-qr", async (_req, res) => {
  try {
    const data = await getServiceQrConfig();
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ ok: false, error: "客服二维码暂时无法读取" });
  }
});

// 客户自身专属资料库（严格隔离至当前登录账号 req.userId）
router.get("/files", async (req, res) => {
  try {
    const files = await listClientFiles(req.userId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: files });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "企业资料列表读取失败" });
  }
});

router.post("/files", async (req, res) => {
  try {
    const rawFileName = req.get("x-file-name") || req.query.fileName || "";
    const uploaded = await streamUploadClientFile({
      stream: req,
      clientUserId: req.userId,
      rawFileName,
      uploadedBy: req.actorUserId || req.userId,
      uploadedByName: req.account?.display_name || req.account?.company_name || req.username || "",
    });
    enqueueClientFileParsing(uploaded.id);
    res.status(201).json({ ok: true, data: { ...uploaded, parse_status: "queued" } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, code: error.code, error: error.message || "文件上传失败" });
  }
});

router.post("/files/:fileId/reparse", async (req, res) => {
  try {
    const fileId = Number(req.params.fileId);
    const check = await POOL.query("SELECT id FROM client_files WHERE id = $1 AND client_user_id = $2", [fileId, req.userId]);
    if (!check.rows[0]) return res.status(404).json({ ok: false, error: "文件不存在" });
    await POOL.query("UPDATE client_files SET parse_status = 'queued', parse_error = '' WHERE id = $1", [fileId]);
    enqueueClientFileParsing(fileId, { forceOcr: Boolean(req.body?.forceOcr) });
    res.json({ ok: true, data: { id: fileId, parse_status: "queued", forceOcr: Boolean(req.body?.forceOcr) } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "重新解析提交失败" });
  }
});

router.get("/dossier", async (req, res) => {
  try {
    const dossier = await getClientDossier(req.userId);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, data: dossier });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "企业资料库读取失败" });
  }
});

router.put("/profile/dossier", async (req, res) => {
  try {
    const profile = await upsertClientProfile(req.userId, req.body || {}, {
      updatedBy: req.actorUserId || req.userId,
      mergeOnlyEmptyScalars: false,
    });
    res.json({ ok: true, data: profile });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "企业画像保存失败" });
  }
});

router.get("/files/:fileId/download", async (req, res) => {
  try {
    const { record, absPath } = await resolveClientFileForDownload({
      fileId: req.params.fileId,
      clientUserId: req.userId,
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

router.delete("/files/:fileId", async (req, res) => {
  try {
    const deleted = await deleteClientFile({
      fileId: req.params.fileId,
      clientUserId: req.userId,
    });
    res.json({ ok: true, data: deleted });
  } catch (error) {
    res.status(error.statusCode || 400).json({ ok: false, error: error.message || "文件删除失败" });
  }
});

export default router;
