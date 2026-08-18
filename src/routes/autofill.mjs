import { Router } from "express";
import { authMiddleware } from "../middleware/auth.mjs";
import { runAutoFill, cancelTask } from "../browser/auto-filler.mjs";

const router = Router();

router.use(authMiddleware);

const activeTasks = new Map();

router.post("/launch", async (req, res) => {
  try {
    const { fromPage, toPage } = req.body;
    const userId = req.userId;

    const resultPromise = runAutoFill(userId, { fromPage, toPage });
    activeTasks.set(resultPromise, { userId, status: "running", startedAt: new Date().toISOString() });

    resultPromise.then((result) => {
      activeTasks.set(resultPromise, { ...activeTasks.get(resultPromise), status: "done", result });
    }).catch((err) => {
      activeTasks.set(resultPromise, { ...activeTasks.get(resultPromise), status: "error", error: err.message });
    });

    res.json({ ok: true, message: "填报任务已启动，请通过 WebSocket 接收进度" });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.post("/cancel", async (req, res) => {
  try {
    const cancelled = await cancelTask(req.body.taskId || 0);
    res.json({ ok: cancelled, cancelled });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get("/status", async (req, res) => {
  try {
    const tasks = {};
    activeTasks.forEach((value, key) => { tasks[String(key)] = value; });
    res.json({ ok: true, tasks });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
