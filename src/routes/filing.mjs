import { Router } from "express";
import crypto from "node:crypto";
import { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import POOL from "../db/pool.mjs";
import { authMiddleware } from "../middleware/auth.mjs";
import { generate, generateImage, getProvider } from "../service/model-service.mjs";
import { recordUsage } from "../service/accounting-service.mjs";
import { REPORT_COMPILATION_FIELDS, TEMPLATE_ID, TEMPLATE_VERSION, findTemplateItem, getTemplateItems } from "../templates/chengjian-template.mjs";

const router = Router();
router.use(authMiddleware);

router.get("/template", async (_req, res) => {
  try {
    const items = await getTemplateItems();
    res.json({ ok: true, templateId: TEMPLATE_ID, templateVersion: TEMPLATE_VERSION, itemCount: items.length, data: items });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.get("/reports/:reportId/compilation", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const saved = await POOL.query("SELECT field_key, content FROM report_compilation WHERE report_id = $1 AND user_id = $2", [report.id, req.userId]);
    const values = new Map(saved.rows.map(row => [row.field_key, row.content]));
    res.json({ ok: true, data: REPORT_COMPILATION_FIELDS.map(field => ({ ...field, content: values.get(field.key) || "" })) });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.put("/reports/:reportId/compilation", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const submitted = new Map((Array.isArray(req.body.fields) ? req.body.fields : []).map(row => [cleanText(row.key, 100), cleanText(row.content, 8000)]));
    await client.query("BEGIN");
    for (const field of REPORT_COMPILATION_FIELDS) {
      await client.query(
        `INSERT INTO report_compilation (report_id, user_id, field_key, field_label, content)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (report_id, field_key) DO UPDATE SET field_label = EXCLUDED.field_label, content = EXCLUDED.content, updated_at = NOW()`,
        [report.id, req.userId, field.key, field.label, submitted.get(field.key) || ""]
      );
    }
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (e) { await client.query("ROLLBACK").catch(() => {}); res.status(400).json({ ok: false, error: e.message }); }
  finally { client.release(); }
});

const MAX_VISUAL_BYTES = 3 * 1024 * 1024;
let imageGenerationBusy = false;
const cleanText = (value, max = 12000) => String(value ?? "").trim().slice(0, max);
const REPORT_PERIODS = new Set(["年度", "半年度", "第一季度", "第二季度", "第三季度", "第四季度"]);
function cleanReportMeta(body, fallback = {}) {
  const reportYear = cleanText(body.reportYear ?? fallback.report_year, 12) || "2026";
  const reportPeriod = cleanText(body.reportPeriod ?? fallback.report_period, 100) || "年度";
  if (!/^(19|20)\d{2}$/.test(reportYear)) throw new Error("年度需为 4 位数字，例如 2026");
  if (!REPORT_PERIODS.has(reportPeriod)) throw new Error("期间仅支持年度、半年度或各季度");
  return { reportYear, reportPeriod };
}
const docxParagraphs = text => String(text || "").split(/\r?\n/).filter(Boolean).map(line => new Paragraph({ children: [new TextRun(line)] }));
const DOCX_SVG_FALLBACK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL35wAAAABJRU5ErkJggg==", "base64");
function imageRunFromDataUrl(dataUrl) {
  const match = String(dataUrl || "").match(/^data:image\/(png|jpeg|jpg|svg\+xml);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const type = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase() === "svg+xml" ? "svg" : match[1].toLowerCase();
  const options = { data: Buffer.from(match[2], "base64"), type, transformation: { width: 520, height: 297 } };
  if (type === "svg") options.fallback = { data: DOCX_SVG_FALLBACK, type: "png" };
  return new ImageRun(options);
}
const cleanInputs = (rows) => Array.isArray(rows) ? rows.slice(0, 8).map((row, index) => ({
  key: cleanText(row.key || row.questionKey || `q-${index + 1}`, 100),
  label: cleanText(row.label || row.questionLabel, 500),
  answer: cleanText(row.answer, 4000),
})).filter(row => row.label) : [];
const tableValue = (row, aliases, max) => {
  const normalized = Object.fromEntries(Object.entries(row || {}).map(([key, value]) => [String(key).replace(/[\s_\-（）()]/g, "").toLowerCase(), value]));
  for (const alias of aliases) {
    const value = normalized[String(alias).replace(/[\s_\-（）()]/g, "").toLowerCase()];
    if (value !== undefined && value !== null && String(value).trim()) return cleanText(value, max);
  }
  return "";
};
const DEFAULT_TABLE_COLUMNS = [
  { key: "metric", label: "指标 / 事项" }, { key: "value", label: "数值 / 描述" },
  { key: "unit", label: "单位" }, { key: "series", label: "系列" },
];
const tableRowsOf = value => Array.isArray(value) ? value : (Array.isArray(value?.rows) ? value.rows : []);
const cleanTableColumns = value => {
  const columns = Array.isArray(value?.columns) ? value.columns : DEFAULT_TABLE_COLUMNS;
  const used = new Set();
  const cleaned = columns.slice(0, 8).map((column, index) => {
    const base = cleanText(column?.key, 40).replace(/[^a-zA-Z0-9_]/g, "") || `column_${index + 1}`;
    const key = used.has(base) ? `${base}_${index + 1}` : base; used.add(key);
    return { key, label: cleanText(column?.label, 80) || `字段 ${index + 1}` };
  }).filter(column => column.key);
  return cleaned.length ? cleaned : DEFAULT_TABLE_COLUMNS;
};
const cleanTablePayload = value => {
  const columns = cleanTableColumns(value);
  const rows = tableRowsOf(value).slice(0, 80).map(row => Object.fromEntries(columns.map(column => [column.key, cleanText(row?.[column.key], 500)]))).filter(row => Object.values(row).some(Boolean));
  return { columns, rows };
};
const cleanTable = (value) => tableRowsOf(value).slice(0, 80).map(row => ({
  metric: tableValue(row, ["metric", "indicator", "name", "指标", "指标名称", "事项", "项目"], 300),
  value: tableValue(row, ["value", "number", "amount", "数值", "指标值", "数量", "数据"], 300),
  unit: tableValue(row, ["unit", "单位", "计量单位"], 100),
  series: tableValue(row, ["series", "group", "category", "系列", "分组", "类别", "期间"], 120),
})).filter(row => row.metric || row.value || row.unit || row.series);

const sourceMeta = (taskType, sourceType = "ai") => {
  const configured = getProvider(taskType);
  return {
    sourceType,
    providerId: sourceType === "system" ? "local" : configured.provider.id,
    model: sourceType === "system" ? "svg-chart-v1" : (configured.model || configured.imageModel || "configured-model"),
  };
};

async function recordUsageSafely(userId, taskType, usage) {
  try { return { recorded: true, data: await recordUsage(userId, taskType, usage) }; }
  catch (error) {
    // Accounting must not turn a successfully persisted candidate into a false 500 response.
    console.error(`Usage log failed for ${taskType}:`, error.message);
    return { recorded: false, data: null };
  }
}

async function runSingleImageGeneration(work) {
  if (imageGenerationBusy) {
    const error = new Error("图片生成任务进行中，请等待候选结果后再继续。");
    error.statusCode = 429;
    throw error;
  }
  imageGenerationBusy = true;
  try { return await work(); }
  finally { imageGenerationBusy = false; }
}

const escapeSvg = value => String(value || "").replace(/[<>&"']/g, "").slice(0, 42);
const localFlowSteps = (item, inputs) => {
  const title = cleanText(item.itemTitle, 36) || "本项工作";
  const supplied = inputs.filter(row => cleanText(row.answer)).slice(0, 2).map(row => cleanText(row.label, 24));
  return [
    `识别${title}要求`,
    supplied.length ? `收集${supplied.join("、")}资料` : "收集本项事实与数据",
    "执行管理措施并留存记录",
    "复核结果并持续改进",
  ];
};
const parseFlowSteps = (text, fallback) => {
  const steps = String(text || "").split(/\r?\n|[；;]/).map(line => line.replace(/^\s*(?:\d+[.、)]|[-•])\s*/, "").trim()).filter(Boolean).map(line => cleanText(line, 42)).slice(0, 6);
  return steps.length >= 3 ? steps : fallback;
};
function flowchartSvg(title, steps, theme = "jade", layout = "horizontal") {
  const palette = { jade: ["#167c6d", "#e8f4f0", "#c6e1d8"], ocean: ["#2463a6", "#eaf3fb", "#c8ddf0"], earth: ["#9a6735", "#faf2e7", "#ead3b5"] }[theme] || ["#167c6d", "#e8f4f0", "#c6e1d8"];
  const vertical = layout === "vertical";
  const width = vertical ? 820 : Math.max(820, steps.length * 210 + 72);
  const height = vertical ? Math.max(460, steps.length * 108 + 100) : 310;
  const boxes = steps.map((step, index) => {
    const x = vertical ? 160 : 36 + index * 210, y = vertical ? 72 + index * 108 : 112;
    const arrow = index === steps.length - 1 ? "" : vertical
      ? `<path d="M244 ${y + 66} v28" stroke="${palette[0]}" stroke-width="3" marker-end="url(#arrow)"/>`
      : `<path d="M${x + 168} 145 h38" stroke="${palette[0]}" stroke-width="3" marker-end="url(#arrow)"/>`;
    return `<rect x="${x}" y="${y}" width="168" height="66" rx="13" fill="${palette[1]}" stroke="${palette[2]}"/><text x="${x + 84}" y="${y + 30}" text-anchor="middle" font-family="Arial, PingFang SC, sans-serif" font-size="13" font-weight="700" fill="#17332f">${escapeSvg(step).slice(0, 18)}</text><text x="${x + 84}" y="${y + 49}" text-anchor="middle" font-family="Arial, PingFang SC, sans-serif" font-size="11" fill="#48645e">步骤 ${index + 1}</text>${arrow}`;
  }).join("");
  return `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${palette[0]}"/></marker></defs><rect width="100%" height="100%" rx="18" fill="#fbfdfc"/><text x="36" y="48" font-family="Arial, PingFang SC, sans-serif" font-size="18" font-weight="700" fill="#17332f">${escapeSvg(title)}</text><text x="36" y="73" font-family="Arial, PingFang SC, sans-serif" font-size="12" fill="#607a73">基于当前填报资料生成的逻辑流程</text>${boxes}</svg>`).toString("base64")}`;
}

async function visualDataUrl(result) {
  const raw = String(result.base64 || "").trim();
  if (raw && !/^https?:\/\//i.test(raw)) {
    if (!/^[A-Za-z0-9+/=]+$/.test(raw) || Buffer.byteLength(raw, "base64") > MAX_VISUAL_BYTES) {
      throw new Error("生成图片数据无效或超过 3MB 限制。");
    }
    return `data:image/png;base64,${raw}`;
  }
  const source = String(result.url || raw || "").trim();
  if (!/^https:\/\//i.test(source)) throw new Error("图片服务未返回可保存的图片数据。");
  const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）。`);
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("image/")) throw new Error("图片服务返回了非图片内容。");
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > MAX_VISUAL_BYTES) throw new Error("生成图片超过 3MB 限制。");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_VISUAL_BYTES) throw new Error("生成图片数据无效或超过 3MB 限制。");
  return `data:${contentType.split(";")[0] || "image/png"};base64,${bytes.toString("base64")}`;
}

async function ensureDefaultReport(userId) {
  const existing = await POOL.query(
    "SELECT id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at FROM reports WHERE user_id = $1 AND status <> 'archived' ORDER BY created_at ASC LIMIT 1",
    [userId]
  );
  if (existing.rows[0]) return existing.rows[0];
  const result = await POOL.query(
    "INSERT INTO reports (id, user_id, name, template_id, template_version) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at",
    [crypto.randomUUID(), userId, "2026 ESG 报告", TEMPLATE_ID, TEMPLATE_VERSION]
  );
  return result.rows[0];
}

async function ownedReport(reportId, userId) {
  if (!reportId) return ensureDefaultReport(userId);
  const result = await POOL.query(
    "SELECT id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at FROM reports WHERE id = $1 AND user_id = $2 AND status <> 'archived'",
    [reportId, userId]
  );
  if (!result.rows[0]) throw new Error("报告不存在或无访问权限");
  return result.rows[0];
}

async function ensureFilingItem(report, userId, raw) {
  const item = await findTemplateItem(cleanText(raw.itemId, 64));
  if (!item) throw new Error("当前披露项不属于澄见 ESG v0.2 模板");
  await POOL.query(
    `INSERT INTO filing_data (user_id, report_id, item_id, page_index, l1, l2, item_title, guidance, content, review_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'','draft')
     ON CONFLICT (report_id, item_id) DO NOTHING`,
    [userId, report.id, item.id, item.pageIndex, item.l1, item.l2, item.item, item.guidance]
  );
  return { ...item, itemId: item.id, itemTitle: item.item };
}

function mockDraft(itemTitle, inputs, tableRows) {
  const facts = inputs.filter(row => row.answer).map(row => `${row.label}：${row.answer}`);
  const tableFacts = tableRows.filter(row => row.metric || row.value).map(row => `${row.metric} ${row.value} ${row.unit}`.trim());
  const evidence = [...facts, ...tableFacts];
  if (!evidence.length) return `【待补充】请先补充与“${itemTitle}”直接相关的企业事实、数据或制度信息。系统不会在缺少事实依据时编造内容。`;
  return `本报告期内，企业围绕“${itemTitle}”开展相关工作。\n\n${evidence.map(text => `- ${text}`).join("\n")}\n\n以上内容依据填报人员录入的信息形成，建议结合原始资料进一步核验和完善。`;
}

function quickTemplateDraft(item, inputs, tableRows, instruction) {
  const facts = inputs.filter(row => row.answer).map(row => `- ${row.label}：${row.answer}`);
  const data = tableRows.filter(row => row.metric || row.value || row.unit).map(row => `- ${row.metric || "未命名指标"}：${row.value || "【待补充】"}${row.unit ? ` ${row.unit}` : ""}`);
  const body = [
    `围绕“${item.itemTitle}”，本报告依据填报人员已录入的事实与模板要求进行说明。`,
    facts.length ? `\n已填写资料：\n${facts.join("\n")}` : "\n【待补充：请填写企业实际情况、适用范围和报告期。】",
    data.length ? `\n数据与口径：\n${data.join("\n")}` : "\n【待补充：如涉及定量披露，请补充数据、单位、统计期间和计算口径。】",
    `\n制度与措施：${inputs.find(row => /制度|措施/.test(row.label))?.answer || "【待补充：请说明已实施的制度、措施、项目或成果。】"}`,
    instruction ? `\n填报补充要求：${instruction}` : "",
    "\n以上为模板快速生成的候选稿，只反映当前已填写资料；请在确认事实准确后写入正文。",
  ];
  return body.join("\n");
}

function visualPrompt(item, inputs, instruction, style = "report") {
  const facts = inputs.filter(row => row.answer).map(row => `${row.label}：${row.answer}`).join("；") || "未提供企业事实";
  const styles = {
    report: "企业可持续发展报告、低饱和青绿色、简洁几何图形、留白充分",
    process: "企业流程信息图、模块化结构、克制线条、低饱和青绿色",
    scene: "现代企业可持续发展场景、简洁扁平插画、低饱和青绿色",
  };
  return `为 ESG 报告的“${item.itemTitle}”章节创作一张商务、克制、现代的视觉配图。主题应体现：${facts}。风格：${styles[style] || styles.report}、无文字、无数字、无商标、无人物肖像。此图仅作章节视觉配图，不得表达未经提供的企业事实。补充要求：${instruction || "无"}`;
}

router.get("/reports", async (req, res) => {
  try {
    const archived = String(req.query.archived || "") === "1";
    if (!archived) await ensureDefaultReport(req.userId);
    const result = await POOL.query(
      `SELECT r.id, r.name, r.company_name, r.report_year, r.report_period, r.template_id, r.template_version, r.status, r.created_at, r.updated_at,
        (SELECT COUNT(*)::INT FROM filing_data f WHERE f.report_id = r.id AND length(trim(f.content)) > 0) AS filled_items
       FROM reports r WHERE r.user_id = $1 AND r.status ${archived ? "=" : "<>"} 'archived' ORDER BY r.updated_at DESC`,
      [req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post("/reports", async (req, res) => {
  try {
    const name = cleanText(req.body.name, 200) || "未命名 ESG 报告";
    const companyName = cleanText(req.body.companyName, 200);
    const { reportYear, reportPeriod } = cleanReportMeta(req.body);
    const result = await POOL.query(
      `INSERT INTO reports (id, user_id, name, company_name, report_year, report_period, template_id, template_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at`,
      [crypto.randomUUID(), req.userId, name, companyName, reportYear, reportPeriod, TEMPLATE_ID, TEMPLATE_VERSION]
    );
    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.patch("/reports/:reportId", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const name = cleanText(req.body.name ?? report.name, 200) || report.name;
    const companyName = cleanText(req.body.companyName ?? report.company_name, 200);
    const { reportYear, reportPeriod } = cleanReportMeta(req.body, report);
    const result = await POOL.query(
      `UPDATE reports SET name = $1, company_name = $2, report_year = $3, report_period = $4, updated_at = NOW()
       WHERE id = $5 RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at`,
      [name, companyName, reportYear, reportPeriod, report.id]
    );
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/reports/:reportId/archive", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    await POOL.query("UPDATE reports SET status = 'archived', updated_at = NOW() WHERE id = $1", [report.id]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/reports/:reportId/restore", async (req, res) => {
  try {
    const result = await POOL.query(
      `UPDATE reports SET status = 'draft', updated_at = NOW()
       WHERE id = $1 AND user_id = $2 AND status = 'archived'
       RETURNING id, name, company_name, report_year, report_period, template_id, template_version, status, created_at, updated_at`,
      [req.params.reportId, req.userId]
    );
    if (!result.rows[0]) throw new Error("归档报告不存在或无访问权限");
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/reports/:reportId/export", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const [filing, tables, assets, compilation] = await Promise.all([
      POOL.query("SELECT item_id, l1, l2, item_title, content FROM filing_data WHERE report_id = $1 AND length(trim(content)) > 0 ORDER BY page_index, id", [report.id]),
      POOL.query("SELECT item_id, table_data FROM report_tables WHERE report_id = $1", [report.id]),
      POOL.query("SELECT item_id, asset_type, data_url FROM report_assets WHERE report_id = $1 AND user_id = $2 AND status = 'adopted' ORDER BY created_at", [report.id, req.userId]),
      POOL.query("SELECT field_label, content FROM report_compilation WHERE report_id = $1 AND user_id = $2 AND length(trim(content)) > 0 ORDER BY id", [report.id, req.userId]),
    ]);
    const tableByItem = new Map(tables.rows.map(row => [row.item_id, cleanTablePayload(row.table_data)]));
    const assetsByItem = new Map();
    for (const asset of assets.rows) (assetsByItem.get(asset.item_id) || assetsByItem.set(asset.item_id, []).get(asset.item_id)).push(asset);
    const children = [
      new Paragraph({ text: report.name, heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER }),
      new Paragraph({ text: `企业：${report.company_name || "未填写"}` }),
      new Paragraph({ text: `报告年度：${report.report_year}　期间：${report.report_period}` }),
    ];
    if (compilation.rows.length) {
      children.push(new Paragraph({ text: "报告编制说明", heading: HeadingLevel.HEADING_1 }));
      for (const row of compilation.rows) children.push(new Paragraph({ text: row.field_label, heading: HeadingLevel.HEADING_2 }), ...docxParagraphs(row.content));
    }
    children.push(new Paragraph({ text: "", pageBreakBefore: true }));
    let previousL1 = "", previousL2 = "";
    for (const row of filing.rows) {
      if (row.l1 !== previousL1) { children.push(new Paragraph({ text: row.l1, heading: HeadingLevel.HEADING_1 })); previousL1 = row.l1; previousL2 = ""; }
      if (row.l2 !== previousL2) { children.push(new Paragraph({ text: row.l2, heading: HeadingLevel.HEADING_2 })); previousL2 = row.l2; }
      children.push(new Paragraph({ text: row.item_title, heading: HeadingLevel.HEADING_3 }), ...docxParagraphs(row.content));
      const table = tableByItem.get(row.item_id) || { columns: DEFAULT_TABLE_COLUMNS, rows: [] };
      if (table.rows.length) {
        const cell = text => new TableCell({ children: [new Paragraph(String(text || ""))] });
        const header = new TableRow({ children: table.columns.map(column => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: column.label, bold: true })] })] })) });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...table.rows.map(value => new TableRow({ children: table.columns.map(column => cell(value[column.key])) }))] }));
      }
      for (const asset of assetsByItem.get(row.item_id) || []) { const image = imageRunFromDataUrl(asset.data_url); if (image) children.push(new Paragraph({ children: [image], alignment: AlignmentType.CENTER }), new Paragraph({ text: asset.asset_type === "chart" ? "统计图" : asset.asset_type === "flowchart" ? "流程图" : "章节配图", alignment: AlignmentType.CENTER })); }
    }
    if (filing.rows.length === 0) children.push(new Paragraph("尚未填写正文。"));
    const buffer = await Packer.toBuffer(new Document({ sections: [{ children }] }));
    const filename = `${report.name.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "澄见ESG报告"}.docx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(buffer);
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, item_id, page_index, l1, l2, item_title, guidance, content, review_status, updated_at FROM filing_data WHERE report_id = $1 ORDER BY page_index, id",
      [report.id]
    );
    res.json({ ok: true, report, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/", async (req, res) => {
  const client = await POOL.connect();
  try {
    const { items, reportId } = req.body;
    if (!Array.isArray(items) || items.length > 250) throw new Error("items 必须为不超过 250 项的数组");
    const report = await ownedReport(reportId, req.userId);
    await client.query("BEGIN");
    for (const raw of items) {
      const template = await findTemplateItem(cleanText(raw.itemId, 64));
      if (!template) throw new Error("存在不属于澄见 ESG v0.2 模板的披露项");
      const item = {
        itemId: template.id, pageIndex: template.pageIndex, l1: template.l1, l2: template.l2,
        itemTitle: template.item, guidance: template.guidance, content: cleanText(raw.content, 12000),
        reviewStatus: ["draft", "pending_review", "approved"].includes(raw.reviewStatus) ? raw.reviewStatus : "draft",
      };
      await client.query(
        `INSERT INTO filing_data (user_id, report_id, item_id, page_index, l1, l2, item_title, guidance, content, review_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (report_id, item_id) DO UPDATE SET page_index = EXCLUDED.page_index, l1 = EXCLUDED.l1, l2 = EXCLUDED.l2, item_title = EXCLUDED.item_title, guidance = EXCLUDED.guidance, content = EXCLUDED.content, review_status = EXCLUDED.review_status, updated_at = NOW()`,
        [req.userId, report.id, item.itemId, item.pageIndex, item.l1, item.l2, item.itemTitle, item.guidance, item.content, item.reviewStatus]
      );
    }
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, reportId: report.id });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.get("/reports/:reportId/items/:itemId/context", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const [inputs, table] = await Promise.all([
      POOL.query("SELECT question_key, question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, req.params.itemId]),
      POOL.query("SELECT table_data FROM report_tables WHERE report_id = $1 AND item_id = $2", [report.id, req.params.itemId]),
    ]);
    res.json({ ok: true, inputs: inputs.rows, table: table.rows[0]?.table_data || [] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.put("/reports/:reportId/items/:itemId/context", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const inputs = cleanInputs(req.body.inputs);
    const table = cleanTablePayload(req.body.table);
    await client.query("BEGIN");
    await client.query("DELETE FROM report_inputs WHERE report_id = $1 AND item_id = $2", [report.id, req.params.itemId]);
    for (const row of inputs) {
      await client.query(
        "INSERT INTO report_inputs (report_id, item_id, user_id, question_key, question_label, answer) VALUES ($1,$2,$3,$4,$5,$6)",
        [report.id, req.params.itemId, req.userId, row.key, row.label, row.answer]
      );
    }
    await client.query(
      `INSERT INTO report_tables (report_id, item_id, user_id, table_data) VALUES ($1,$2,$3,$4::jsonb)
       ON CONFLICT (report_id, item_id) DO UPDATE SET table_data = EXCLUDED.table_data, updated_at = NOW()`,
      [report.id, req.params.itemId, req.userId, JSON.stringify(table)]
    );
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, inputs, table });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.get("/reports/:reportId/items/:itemId/chat", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, role, content, created_at FROM chat_messages WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at ASC LIMIT 30",
      [report.id, req.params.itemId, req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.delete("/reports/:reportId/items/:itemId/chat", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    await POOL.query("DELETE FROM chat_messages WHERE report_id = $1 AND item_id = $2 AND user_id = $3", [report.id, req.params.itemId, req.userId]);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/reports/:reportId/items/:itemId/assets", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, asset_type, prompt, source_type, provider_id, model, data_url, status, created_at FROM report_assets WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 12",
      [report.id, req.params.itemId, req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/generate-image", async (req, res) => {
  try {
    if (!getProvider("image").provider.apiKey) throw new Error("图片模型尚未配置。请由运营人员设置图片模型 Key 后再生成视觉配图。");
    const { reportId, itemId, itemTitle, guidance, pageIndex, l1, l2, instruction = "", imageSize = "landscape", imageStyle = "report" } = req.body;
    const report = await ownedReport(reportId, req.userId);
    const item = await ensureFilingItem(report, req.userId, { itemId, itemTitle, guidance, pageIndex, l1, l2 });
    const stored = await POOL.query("SELECT question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, item.itemId]);
    const size = { landscape: "1344*768", square: "1024*1024" }[imageSize] || "1344*768";
    const prompt = visualPrompt(item, stored.rows.map(row => ({ label: row.question_label, answer: row.answer })), cleanText(instruction, 2000), cleanText(imageStyle, 32));
    const response = await runSingleImageGeneration(async () => {
      const result = await generateImage("image", prompt, { size, quality: "low" });
      const dataUrl = await visualDataUrl(result);
      const id = crypto.randomUUID();
      const meta = sourceMeta("image");
      await POOL.query("INSERT INTO report_assets (id, report_id, item_id, user_id, asset_type, prompt, source_type, provider_id, model, data_url) VALUES ($1,$2,$3,$4,'visual',$5,$6,$7,$8,$9)", [id, report.id, item.itemId, req.userId, prompt, meta.sourceType, meta.providerId, meta.model, dataUrl]);
      const usage = await recordUsageSafely(req.userId, "image", result.usage);
      return { ok: true, asset: { id, reportId: report.id, itemId: item.itemId, assetType: "visual", prompt, dataUrl, status: "pending_review", ...meta }, usage: result.usage, usageRecorded: usage.recorded };
    });
    res.json(response);
  } catch (e) { res.status(e.statusCode || 500).json({ ok: false, error: e.message }); }
});

router.post("/generate-flowchart", async (req, res) => {
  try {
    const { reportId, itemId, itemTitle, guidance, pageIndex, l1, l2, instruction = "", mode = "quick", flowTheme = "jade", flowLayout = "horizontal" } = req.body;
    const report = await ownedReport(reportId, req.userId);
    const item = await ensureFilingItem(report, req.userId, { itemId, itemTitle, guidance, pageIndex, l1, l2 });
    const stored = await POOL.query("SELECT question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, item.itemId]);
    const inputs = stored.rows.map(row => ({ label: row.question_label, answer: row.answer }));
    const fallback = localFlowSteps(item, inputs);
    const deep = mode === "deep";
    let steps = fallback, meta = { sourceType: "system", providerId: "local", model: "flowchart-svg-v1" }, usage = null, usageRecorded = true;
    if (deep) {
      if (!getProvider("draft").provider.apiKey) throw new Error("文本模型尚未配置。请由运营人员设置文本模型 Key 后再生成流程图。");
      const facts = inputs.filter(row => cleanText(row.answer)).map(row => `- ${row.label}：${row.answer}`).join("\n") || "（尚未填写本项资料）";
      const result = await generate("draft", [
        { role: "system", content: "你是 ESG 填报流程设计助手。严格根据给定披露项和事实，输出 3 到 6 个简短的流程步骤，每行一个。不得编造事实、数字、制度或结论；资料不足时使用‘待补充资料’。不要输出标题、说明或 Markdown。" },
        { role: "user", content: `披露项：${item.itemTitle}\n填报指引：${item.guidance}\n已填写资料：\n${facts}\n补充要求：${cleanText(instruction, 1200) || "按本项通用逻辑生成。"}` },
      ]);
      steps = parseFlowSteps(result.text, fallback);
      meta = sourceMeta("draft"); usage = result.usage;
      usageRecorded = (await recordUsageSafely(req.userId, "draft", result.usage)).recorded;
    }
    const prompt = `${deep ? "深度" : "快速"}流程图：${steps.join(" → ")}（${flowLayout === "vertical" ? "纵向" : "横向"}，${flowTheme}主题）`;
    const dataUrl = flowchartSvg(item.itemTitle, steps, flowTheme, flowLayout);
    const id = crypto.randomUUID();
    await POOL.query("INSERT INTO report_assets (id, report_id, item_id, user_id, asset_type, prompt, source_type, provider_id, model, data_url) VALUES ($1,$2,$3,$4,'flowchart',$5,$6,$7,$8,$9)", [id, report.id, item.itemId, req.userId, prompt, meta.sourceType, meta.providerId, meta.model, dataUrl]);
    res.json({ ok: true, asset: { id, reportId: report.id, itemId: item.itemId, assetType: "flowchart", prompt, dataUrl, status: "pending_review", ...meta }, usage, usageRecorded });
  } catch (e) { res.status(e.statusCode || 500).json({ ok: false, error: e.message }); }
});

router.post("/generate-chart", async (req, res) => {
  try {
    const { reportId, itemId, itemTitle, guidance, pageIndex, l1, l2, rows, chartTheme = "jade" } = req.body;
    const report = await ownedReport(reportId, req.userId);
    const item = await ensureFilingItem(report, req.userId, { itemId, itemTitle, guidance, pageIndex, l1, l2 });
    const values = cleanTable(rows).map(row => ({ label: row.metric || "未命名指标", value: Number(String(row.value).replace(/,/g, "")), unit: row.unit, series: row.series || "本期" })).filter(row => Number.isFinite(row.value) && row.value >= 0).slice(0, 24);
    if (!values.length) throw new Error("请先在本项数据表中填写至少一项有效数值，再生成图表。");
    const palette = { jade: ["#167c6d", "#4fae9c", "#9bd4c8"], ocean: ["#2463a6", "#4f91cf", "#9fc7e7"], earth: ["#a36f38", "#cf9a5c", "#ead0a6"] }[chartTheme] || ["#167c6d", "#4fae9c", "#9bd4c8"];
    const metrics = [...new Set(values.map(row => row.label))].slice(0, 8);
    const series = [...new Set(values.map(row => row.series))].slice(0, 3);
    const max = Math.max(...values.map(row => row.value), 1);
    const groupWidth = Math.max(78, series.length * 32 + 24), width = Math.max(420, metrics.length * groupWidth + 86);
    const safe = value => String(value || "").replace(/[<>&"']/g, "").slice(0, 12);
    const bars = metrics.flatMap((metric, metricIndex) => series.map((seriesName, seriesIndex) => {
      const row = values.find(value => value.label === metric && value.series === seriesName); if (!row) return "";
      const height = Math.max(8, Math.round(row.value / max * 148)), x = 58 + metricIndex * groupWidth + seriesIndex * 30;
      return `<rect x="${x}" y="${204 - height}" width="22" height="${height}" rx="4" fill="${palette[seriesIndex]}"/><text x="${x + 11}" y="${196 - height}" text-anchor="middle" font-size="10" fill="#17332f">${row.value}</text>`;
    })).join("");
    const labels = metrics.map((metric, index) => `<text x="${58 + index * groupWidth + (series.length * 30 - 8) / 2}" y="224" text-anchor="middle" font-size="10" fill="#46645e">${safe(metric)}</text>`).join("");
    const legend = series.map((name, index) => `<rect x="${width - 28 - (series.length - index) * 74}" y="47" width="10" height="10" rx="2" fill="${palette[index]}"/><text x="${width - 14 - (series.length - index) * 74}" y="56" font-size="10" fill="#46645e">${safe(name)}</text>`).join("");
    const units = [...new Set(values.map(row => row.unit).filter(Boolean))];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="250" viewBox="0 0 ${width} 250"><rect width="100%" height="100%" rx="16" fill="#f6faf8"/><text x="28" y="32" font-family="Arial" font-size="15" font-weight="700" fill="#17332f">${safe(item.itemTitle).slice(0, 26)}</text><text x="28" y="53" font-size="10" fill="#6d857f">${units.length === 1 ? `单位：${safe(units[0])}` : "单位见数据表"}</text>${legend}<line x1="42" y1="205" x2="${width - 28}" y2="205" stroke="#bdd7cf"/>${bars}${labels}</svg>`;
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    const id = crypto.randomUUID(), meta = sourceMeta("draft", "system"), prompt = `依据本项数据表绘制的${series.length > 1 ? "多系列" : "单系列"}柱状图（${chartTheme}主题）`;
    await POOL.query("INSERT INTO report_assets (id, report_id, item_id, user_id, asset_type, prompt, source_type, provider_id, model, data_url) VALUES ($1,$2,$3,$4,'chart',$5,$6,$7,$8,$9)", [id, report.id, item.itemId, req.userId, prompt, meta.sourceType, meta.providerId, meta.model, dataUrl]);
    res.json({ ok: true, asset: { id, reportId: report.id, itemId: item.itemId, assetType: "chart", prompt, dataUrl, status: "pending_review", ...meta } });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/reports/:reportId/items/:itemId/assets/:assetId/adopt", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const result = await POOL.query(
      "UPDATE report_assets SET status = 'adopted' WHERE id = $1 AND report_id = $2 AND item_id = $3 AND user_id = $4 AND status = 'pending_review' RETURNING id, status",
      [req.params.assetId, report.id, req.params.itemId, req.userId]
    );
    if (!result.rows[0]) throw new Error("候选配图不存在或已处理");
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/reports/:reportId/items/:itemId/assets/:assetId/reject", async (req, res) => {
  try {
    const report = await ownedReport(req.params.reportId, req.userId);
    const result = await POOL.query(
      "UPDATE report_assets SET status = 'rejected' WHERE id = $1 AND report_id = $2 AND item_id = $3 AND user_id = $4 AND status = 'pending_review' RETURNING id, status",
      [req.params.assetId, report.id, req.params.itemId, req.userId]
    );
    if (!result.rows[0]) throw new Error("候选配图不存在或已处理");
    res.json({ ok: true, data: result.rows[0] });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get("/:itemId/drafts", async (req, res) => {
  try {
    const report = await ownedReport(req.query.reportId, req.userId);
    const result = await POOL.query(
      "SELECT id, content, instruction, source, source_type, provider_id, model, status, rejection_reason, created_at FROM draft_versions WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 20",
      [report.id, req.params.itemId, req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.post("/generate", async (req, res) => {
  try {
    const { itemId, itemTitle, guidance, questions, reportId, instruction = "", pageIndex, l1, l2 } = req.body;
    const generationMode = req.body.mode === "quick" ? "quick" : "deep";
    if (!cleanText(itemId, 64) || !cleanText(itemTitle, 1000)) throw new Error("缺少 itemId 或 itemTitle");
    const report = await ownedReport(reportId, req.userId);
    const item = await ensureFilingItem(report, req.userId, { itemId, itemTitle, guidance, pageIndex, l1, l2 });
    const [storedInputs, storedTable, recentChat] = await Promise.all([
      POOL.query("SELECT question_label, answer FROM report_inputs WHERE report_id = $1 AND item_id = $2 ORDER BY id", [report.id, item.itemId]),
      POOL.query("SELECT table_data FROM report_tables WHERE report_id = $1 AND item_id = $2", [report.id, item.itemId]),
      POOL.query("SELECT role, content FROM chat_messages WHERE report_id = $1 AND item_id = $2 AND user_id = $3 ORDER BY created_at DESC LIMIT 12", [report.id, item.itemId, req.userId]),
    ]);
    const userInstruction = cleanText(instruction, 3000) || "请根据当前已填写资料生成候选正文。";
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'user',$4)", [report.id, item.itemId, req.userId, userInstruction]);
    const inputs = storedInputs.rows.map(row => ({ label: row.question_label, answer: row.answer }));
    const tableRows = cleanTable(storedTable.rows[0]?.table_data || []);
    const questionText = cleanInputs(questions).map(row => `- ${row.label}`).join("\n");
    const reference = Array.isArray(item.templates) ? item.templates.slice(0, 6).map(t => `模板参考（${cleanText(t.source, 80)}）：\n${cleanText(t.text || t.note, 3000)}`).join("\n\n") : "";
    const facts = inputs.filter(row => row.answer).map(row => `- ${row.label}：${row.answer}`).join("\n") || "（尚未填写本项资料）";
    const tableText = tableRows.map(row => `- ${row.metric}：${row.value} ${row.unit}`.trim()).join("\n") || "（无结构化数据表）";
    const history = recentChat.rows.reverse().map(row => `${row.role === "user" ? "填报人员" : "助手"}：${cleanText(row.content, 1200)}`).join("\n");
    let result;
    if (generationMode === "quick") {
      result = { text: quickTemplateDraft(item, inputs, tableRows, userInstruction), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
    } else if (process.env.DEMO_MOCK_AI === "1") {
      result = { text: mockDraft(item.itemTitle, inputs, tableRows), usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
    } else {
      if (!getProvider("draft").provider.apiKey) throw new Error("文本模型尚未配置。请由运营人员设置文本模型 Key 后再生成候选稿。");
      result = await generate("draft", [
        { role: "system", content: "你是澄见 ESG 的模板驱动填报助手。严格依据模板、填报人员输入和当前报告资料撰写候选正文。不得编造数字、制度、认证、处罚、事故、目标或结论。缺少关键事实时，用【待补充：具体需要的信息】标记；不要声称已核验资料。避免空泛套话，使用正式、克制、具体的企业报告语气。输出仅为可供人工确认的正文，不要输出解释。" },
        { role: "user", content: `模板版本：${report.template_id} ${report.template_version}\n披露项：${item.itemTitle}\n填报指引：${item.guidance}\n\n本项建议询问：\n${questionText || "请围绕披露项收集必要事实。"}\n\n本项已填写资料：\n${facts}\n\n本项数据表：\n${tableText}\n\n对话上下文：\n${history || "（暂无）"}\n\n当前要求：${userInstruction}\n\n${reference}` }
      ]);
      await recordUsageSafely(req.userId, "draft", result.usage);
    }
    const id = crypto.randomUUID();
    const meta = generationMode === "quick" ? { sourceType: "system", providerId: "chengjian-template", model: "chengjian-template-v0.2" } : process.env.DEMO_MOCK_AI === "1" ? { sourceType: "system", providerId: "local", model: "demo-template-v1" } : sourceMeta("draft");
    await POOL.query(
      "INSERT INTO draft_versions (id, report_id, item_id, user_id, content, instruction, source_type, provider_id, model, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_review')",
      [id, report.id, item.itemId, req.userId, result.text, userInstruction, meta.sourceType, meta.providerId, meta.model]
    );
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'assistant',$4)", [report.id, item.itemId, req.userId, generationMode === "quick" ? "已按模板快速生成候选稿；其中待补充项需要你核实后再确认写入。" : "已通过深度生成创建候选草稿，请确认写入或拒绝后补充信息。"]);
    res.json({ ok: true, draft: { id, reportId: report.id, itemId: item.itemId, content: result.text, status: "pending_review", mode: generationMode, ...meta }, usage: result.usage });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

router.post("/:itemId/drafts/:draftId/adopt", async (req, res) => {
  const client = await POOL.connect();
  try {
    const report = await ownedReport(req.body.reportId, req.userId);
    const draft = await client.query(
      "SELECT id, content FROM draft_versions WHERE id = $1 AND report_id = $2 AND item_id = $3 AND user_id = $4 AND status = 'pending_review'",
      [req.params.draftId, report.id, req.params.itemId, req.userId]
    );
    if (!draft.rows[0]) throw new Error("候选草稿不存在、已处理或无访问权限");
    await client.query("BEGIN");
    const changed = await client.query(
      "UPDATE filing_data SET content = $1, review_status = 'pending_review', updated_at = NOW() WHERE report_id = $2 AND item_id = $3 RETURNING item_id",
      [draft.rows[0].content, report.id, req.params.itemId]
    );
    if (!changed.rows[0]) throw new Error("当前披露项尚未初始化");
    await client.query("UPDATE draft_versions SET status = 'adopted' WHERE id = $1", [draft.rows[0].id]);
    await client.query("UPDATE reports SET updated_at = NOW() WHERE id = $1", [report.id]);
    await client.query("COMMIT");
    res.json({ ok: true, content: draft.rows[0].content, reviewStatus: "pending_review" });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ ok: false, error: e.message });
  } finally { client.release(); }
});

router.post("/:itemId/drafts/:draftId/reject", async (req, res) => {
  try {
    const report = await ownedReport(req.body.reportId, req.userId);
    const reason = cleanText(req.body.reason, 2000);
    if (!reason) throw new Error("请填写拒绝原因或需要补充的信息");
    const updated = await POOL.query(
      `UPDATE draft_versions SET status = 'rejected', rejection_reason = $1
       WHERE id = $2 AND report_id = $3 AND item_id = $4 AND user_id = $5 AND status = 'pending_review'
       RETURNING id`,
      [reason, req.params.draftId, report.id, req.params.itemId, req.userId]
    );
    if (!updated.rows[0]) throw new Error("候选草稿不存在或已处理");
    await POOL.query("INSERT INTO chat_messages (report_id, item_id, user_id, role, content) VALUES ($1,$2,$3,'user',$4)", [report.id, req.params.itemId, req.userId, `拒绝草稿，需要补充或调整：${reason}`]);
    res.json({ ok: true, followUp: "已保留本次草稿。请补充上述信息或说明调整方向后，再生成新版本。" });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

export { ensureDefaultReport, ownedReport };
export default router;
