import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import POOL from "../db/pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_ROOT = path.resolve(__dirname, "..", "..");

export const MAX_CLIENT_FILE_BYTES = 30 * 1024 * 1024; // 30 MB
export const DEFAULT_CLIENT_FILES_DIR = process.env.CLIENT_FILES_DIR
  ? path.resolve(process.env.CLIENT_FILES_DIR)
  : path.resolve(CLOUD_ROOT, "runtime-data", "client-files");

export const ALLOWED_CLIENT_FILE_META = Object.freeze({
  ".pdf": { ext: ".pdf", mime: "application/pdf", label: "PDF" },
  ".docx": { ext: ".docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "DOCX" },
  ".doc": { ext: ".doc", mime: "application/msword", label: "DOC" },
});

function makeError(message, statusCode = 400, code = "CLIENT_FILE_ERROR") {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export function sanitizeClientFileName(rawName) {
  let decoded = String(rawName || "").trim();
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw */ }
  const base = path.basename(decoded.replace(/\\/g, "/")).replace(/[\u0000-\u001f<>:"|?*]/g, "").trim();
  if (!base) throw makeError("文件名不能为空", 400, "INVALID_FILE_NAME");
  const ext = path.extname(base).toLowerCase();
  const meta = ALLOWED_CLIENT_FILE_META[ext];
  if (!meta) {
    throw makeError("仅支持上传 .doc、.docx 或 .pdf 格式文件", 400, "UNSUPPORTED_FILE_TYPE");
  }
  const stem = base.slice(0, base.length - ext.length).trim().slice(0, 180) || "企业资料";
  return { fileName: `${stem}${ext}`, ext, mime: meta.mime };
}

export function validateFileMagicHeader(ext, headBuffer) {
  if (!Buffer.isBuffer(headBuffer) || headBuffer.length < 4) return false;
  if (ext === ".pdf") {
    return headBuffer.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (ext === ".docx") {
    return headBuffer[0] === 0x50 && headBuffer[1] === 0x4b && (headBuffer[2] === 0x03 || headBuffer[2] === 0x05) && (headBuffer[3] === 0x04 || headBuffer[3] === 0x06);
  }
  if (ext === ".doc") {
    const isOle2 = headBuffer.length >= 8
      && headBuffer[0] === 0xd0 && headBuffer[1] === 0xcf && headBuffer[2] === 0x11 && headBuffer[3] === 0xe0;
    const asciiHead = headBuffer.subarray(0, 16).toString("ascii").trimStart();
    const isRtfOrXml = asciiHead.startsWith("{\\rtf") || asciiHead.startsWith("<?xml");
    return isOle2 || isRtfOrXml;
  }
  return false;
}

function safeResolveStoragePath(storageRoot, relPath) {
  const rootResolved = path.resolve(storageRoot);
  const full = path.resolve(rootResolved, relPath);
  if (!full.startsWith(`${rootResolved}${path.sep}`)) {
    throw makeError("非法文件路径", 400, "INVALID_STORAGE_PATH");
  }
  return full;
}

/**
 * 原生二进制流式直落盘：零 Base64 膨胀、零整文件内存缓冲，适配 2核2G 3M 主机。
 */
export async function streamUploadClientFile({
  stream,
  clientUserId,
  rawFileName,
  uploadedBy = null,
  uploadedByName = "",
  maxBytes = MAX_CLIENT_FILE_BYTES,
  pool = POOL,
  storageRoot = DEFAULT_CLIENT_FILES_DIR,
} = {}) {
  const cid = Number(clientUserId);
  if (!Number.isInteger(cid) || cid < 1) throw makeError("客户编号无效", 400, "INVALID_CLIENT_ID");
  const { fileName, ext, mime } = sanitizeClientFileName(rawFileName);

  const clientDirRel = String(cid);
  const clientDirAbs = safeResolveStoragePath(storageRoot, clientDirRel);
  await fsp.mkdir(clientDirAbs, { recursive: true });

  const fileUuid = crypto.randomUUID();
  const storageRelPath = `${clientDirRel}/${fileUuid}${ext}`;
  const finalAbsPath = safeResolveStoragePath(storageRoot, storageRelPath);
  const tmpAbsPath = `${finalAbsPath}.uploading`;

  let totalBytes = 0;
  let headChunks = [];
  let headLen = 0;
  let headerChecked = false;
  let abortedError = null;

  const hash = crypto.createHash("sha256");
  const writeStream = fs.createWriteStream(tmpAbsPath, { flags: "wx" });

  await new Promise((resolve, reject) => {
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      abortedError = err;
      stream.unpipe?.(writeStream);
      stream.destroy?.();
      writeStream.destroy();
      reject(err);
    };

    writeStream.on("error", err => fail(makeError(`文件写入失败：${err.message}`, 500, "WRITE_FAILED")));
    writeStream.on("finish", () => {
      if (settled) return;
      settled = true;
      resolve();
    });

    stream.on("data", chunk => {
      if (abortedError) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(makeError(`单个文件不能超过 ${Math.round(maxBytes / (1024 * 1024))} MB`, 413, "FILE_TOO_LARGE"));
        return;
      }
      if (!headerChecked) {
        headChunks.push(buf);
        headLen += buf.length;
        if (headLen >= 16) {
          const headBuf = Buffer.concat(headChunks, headLen);
          headerChecked = true;
          headChunks = [];
          if (!validateFileMagicHeader(ext, headBuf)) {
            fail(makeError(`文件内容与 ${ext} 格式不匹配，请上传真实的 doc、docx 或 pdf 文件`, 400, "INVALID_FILE_CONTENT"));
            return;
          }
        }
      }
      hash.update(buf);
      if (!writeStream.write(buf)) {
        stream.pause();
        writeStream.once("drain", () => { if (!abortedError) stream.resume(); });
      }
    });

    stream.on("error", err => fail(makeError(`上传连接中断：${err.message}`, 400, "UPLOAD_INTERRUPTED")));
    stream.on("aborted", () => fail(makeError("上传已取消", 499, "UPLOAD_ABORTED")));
    stream.on("end", () => {
      if (abortedError) return;
      if (totalBytes === 0) {
        fail(makeError("上传文件内容为空", 400, "EMPTY_FILE"));
        return;
      }
      if (!headerChecked) {
        const headBuf = Buffer.concat(headChunks, headLen);
        headerChecked = true;
        if (!validateFileMagicHeader(ext, headBuf)) {
          fail(makeError(`文件内容与 ${ext} 格式不匹配，请上传真实的 doc、docx 或 pdf 文件`, 400, "INVALID_FILE_CONTENT"));
          return;
        }
      }
      writeStream.end();
    });
  }).catch(async err => {
    await fsp.unlink(tmpAbsPath).catch(() => {});
    throw err;
  });

  const sha256 = hash.digest("hex");
  try {
    await fsp.rename(tmpAbsPath, finalAbsPath);
    const inserted = await pool.query(
      `INSERT INTO client_files (client_user_id, file_name, file_ext, mime_type, file_size, sha256, storage_rel_path, uploaded_by, uploaded_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, client_user_id, file_name, file_ext, mime_type, file_size, sha256, uploaded_by, uploaded_by_name, created_at`,
      [cid, fileName, ext, mime, totalBytes, sha256, storageRelPath, uploadedBy || null, String(uploadedByName || "").trim().slice(0, 120)],
    );
    return inserted.rows[0];
  } catch (err) {
    await fsp.unlink(tmpAbsPath).catch(() => {});
    await fsp.unlink(finalAbsPath).catch(() => {});
    throw err;
  }
}

export async function listClientFiles(clientUserId, pool = POOL) {
  const cid = Number(clientUserId);
  if (!Number.isInteger(cid) || cid < 1) throw makeError("客户编号无效", 400, "INVALID_CLIENT_ID");
  const res = await pool.query(
    `SELECT id, client_user_id, file_name, file_ext, mime_type, file_size, sha256,
            uploaded_by, uploaded_by_name,
            COALESCE(esg_module, 'general') AS esg_module,
            COALESCE(esg_module_label, '待归类') AS esg_module_label,
            COALESCE(matched_topics, '[]'::jsonb) AS matched_topics,
            COALESCE(parse_status, 'uploaded') AS parse_status,
            COALESCE(parse_engine, '') AS parse_engine,
            COALESCE(extracted_chars, 0) AS extracted_chars,
            COALESCE(ai_summary, '') AS ai_summary,
            COALESCE(extracted_fields, '{}'::jsonb) AS extracted_fields,
            COALESCE(parse_error, '') AS parse_error,
            parsed_at, created_at
       FROM client_files
      WHERE client_user_id = $1
      ORDER BY created_at DESC, id DESC`,
    [cid],
  );
  return res.rows;
}

export async function resolveClientFileForDownload({ fileId, clientUserId = null, pool = POOL, storageRoot = DEFAULT_CLIENT_FILES_DIR } = {}) {
  const fid = Number(fileId);
  if (!Number.isInteger(fid) || fid < 1) throw makeError("文件编号无效", 400, "INVALID_FILE_ID");
  const params = [fid];
  let sql = `SELECT id, client_user_id, file_name, file_ext, mime_type, file_size, storage_rel_path FROM client_files WHERE id = $1`;
  if (clientUserId !== null && clientUserId !== undefined) {
    params.push(Number(clientUserId));
    sql += " AND client_user_id = $2";
  }
  const res = await pool.query(sql, params);
  const record = res.rows[0];
  if (!record) throw makeError("文件不存在或无权访问", 404, "FILE_NOT_FOUND");
  const absPath = safeResolveStoragePath(storageRoot, record.storage_rel_path);
  try {
    await fsp.access(absPath, fs.constants.R_OK);
  } catch {
    throw makeError("磁盘文件已不存在，请联系管理员", 404, "FILE_MISSING_ON_DISK");
  }
  return { record, absPath };
}

export async function deleteClientFile({ fileId, clientUserId = null, pool = POOL, storageRoot = DEFAULT_CLIENT_FILES_DIR } = {}) {
  const fid = Number(fileId);
  if (!Number.isInteger(fid) || fid < 1) throw makeError("文件编号无效", 400, "INVALID_FILE_ID");
  const params = [fid];
  let sql = "DELETE FROM client_files WHERE id = $1";
  if (clientUserId !== null && clientUserId !== undefined) {
    params.push(Number(clientUserId));
    sql += " AND client_user_id = $2";
  }
  sql += " RETURNING id, client_user_id, file_name, storage_rel_path";
  const res = await pool.query(sql, params);
  const deleted = res.rows[0];
  if (!deleted) throw makeError("文件不存在或无权删除", 404, "FILE_NOT_FOUND");
  const absPath = safeResolveStoragePath(storageRoot, deleted.storage_rel_path);
  await fsp.unlink(absPath).catch(() => {});
  return { id: deleted.id, client_user_id: deleted.client_user_id, file_name: deleted.file_name };
}
