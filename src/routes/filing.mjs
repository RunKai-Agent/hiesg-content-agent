import { Router } from "express";
import POOL from "../db/pool.mjs";
import { authMiddleware } from "../middleware/auth.mjs";
import { generate } from "../service/model-service.mjs";
import { recordUsage } from "../service/accounting-service.mjs";

const router = Router();

const FILING_TABLE = "filing_data";

function initTable() {
  return POOL.query(`
    CREATE TABLE IF NOT EXISTS ${FILING_TABLE} (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      item_id VARCHAR(32) NOT NULL,
      page_index INT NOT NULL,
      l1 VARCHAR(64) NOT NULL,
      l2 VARCHAR(64) NOT NULL,
      item_title TEXT NOT NULL,
      content TEXT,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

initTable().catch(() => {});

router.get("/", authMiddleware, async (req, res) => {
  try {
    const result = await POOL.query(
      `SELECT id, item_id, page_index, l1, l2, item_title, content, updated_at
       FROM ${FILING_TABLE} WHERE user_id = $1
       ORDER BY page_index, id`,
      [req.userId]
    );
    res.json({ ok: true, data: result.rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post("/", authMiddleware, async (req, res) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items)) throw new Error("需要传递 items 数组");

    await POOL.query("BEGIN");
    for (const item of items) {
      await POOL.query(
        `INSERT INTO ${FILING_TABLE} (user_id, item_id, page_index, l1, l2, item_title, content)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (user_id, item_id)
         DO UPDATE SET content = EXCLUDED.content, updated_at = NOW()`,
        [req.userId, item.itemId, item.pageIndex, item.l1, item.l2, item.itemTitle, item.content]
      );
    }
    await POOL.query("COMMIT");
    res.json({ ok: true });
  } catch (e) {
    await POOL.query("ROLLBACK").catch(() => {});
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post("/generate", authMiddleware, async (req, res) => {
  try {
    const { itemId, pageIndex, l1, l2, itemTitle, guidance, templates } = req.body;
    if (!itemId || !itemTitle) throw new Error("缺少 itemId 和 itemTitle");

    const systemPrompt = `你是一个专业的ESG报告撰写助手。请根据以下披露要求，为企业生成正式的填报内容。
要求：1.内容专业、严谨、正式；2.结合企业实际情况；3.符合ESG报告规范；4.不编造具体数字和数据。`;

    const userPrompt = `披露项：${itemTitle}\n填报指引：${guidance}\n\n${templates ? templates.map(t => `参考(${t.source}):\n${t.text || t.note}`).join("\n\n") : ""}\n\n请直接输出填报内容正文，不要加任何说明。`;

    const result = await generate("draft", [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);

    await recordUsage(req.userId, "draft", result.usage);

    res.json({
      ok: true,
      text: result.text,
      usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
