const baseUrl = process.env.TEST_BASE_URL || "http://111.228.24.171";
const username = `qa_persist_20260826_06_${Date.now()}`;
const password = process.env.HIESG_QA_PASSWORD;
if (!password) throw new Error("缺少 HIESG_QA_PASSWORD；禁止在脚本中硬编码测试密码");

async function request(path, options = {}) {
  const response = await fetch(baseUrl + path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({ ok: false, error: "invalid json" }));
  if (!response.ok || !body.ok) throw new Error(`${path}: ${body.error || response.status}`);
  return body;
}

const registration = await request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({ username, password }),
});
const auth = { Authorization: `Bearer ${registration.token}` };
const report = await request("/api/filing/reports", {
  method: "POST",
  headers: auth,
  body: JSON.stringify({ name: "AI 回复持久化回归测试", reportYear: "2026", reportPeriod: "年度" }),
});
const reportId = report.data.id;
const generated = await request("/api/filing/generate", {
  method: "POST",
  headers: auth,
  body: JSON.stringify({
    reportId,
    itemId: "0",
    itemTitle: "公司信息",
    guidance: "披露企业基本信息。",
    instruction: "生成用于验证对话持久化的候选正文。",
    mode: "quick",
  }),
});
const chatBefore = await request(`/api/filing/reports/${reportId}/items/0/chat`, { headers: auth });
const draftsBefore = await request(`/api/filing/0/drafts?reportId=${reportId}`, { headers: auth });
const roles = chatBefore.data.map(entry => entry.role);
const assistant = [...chatBefore.data].reverse().find(entry => entry.role === "assistant");
if (!roles.includes("user") || !assistant) throw new Error("生成后未同时保存用户消息和 AI 回复");
if (assistant.content !== generated.draft.content) throw new Error("AI 回复与候选稿内容不一致");
const pending = draftsBefore.data.find(draft => draft.id === generated.draft.id && draft.status === "pending_review");
if (!pending) throw new Error("生成后未保存待确认候选稿");

await request(`/api/filing/0/drafts/${generated.draft.id}/adopt`, {
  method: "POST",
  headers: auth,
  body: JSON.stringify({ reportId }),
});
const chatAfter = await request(`/api/filing/reports/${reportId}/items/0/chat`, { headers: auth });
const assistantAfter = chatAfter.data.find(entry => entry.role === "assistant" && entry.content === generated.draft.content);
if (!assistantAfter) throw new Error("确认候选稿后 AI 回复未保留");

process.stdout.write(JSON.stringify({
  ok: true,
  username,
  reportId,
  chatRoles: chatAfter.data.map(entry => entry.role),
  persistedAfterAdopt: true,
  pendingDraftWasCreated: true,
}));
