(() => {
  const items = window.HIESG_ITEMS || [];
  const $ = (s, root = document) => root.querySelector(s);
  const state = { token: localStorage.getItem("hiesg_token") || "", report: null, index: 0, contents: new Map(), statuses: new Map(), ws: null, dirty: false, drafts: [] };
  const api = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) } });
    const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !body.ok) throw new Error(body.error || "请求失败");
    return body;
  };
  const toast = (text) => { const node = document.createElement("div"); node.className = "toast"; node.textContent = text; document.body.append(node); setTimeout(() => node.remove(), 2600); };
  const grouped = items.reduce((result, item) => { ((result[item.l1] ||= {})[item.l2] ||= []).push(item); return result; }, {});
  const byId = id => items.find(item => item.id === String(id));
  const statusLabel = status => ({ approved: "已审核", pending_review: "待审核", draft: "草稿" }[status] || "未保存");
  const escape = text => String(text || "").replace(/[&<>\"']/g, char => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;" })[char]);

  function appShell() {
    $("#app").innerHTML = `<div class="app"><header class="top"><div class="brand"><i class="mark"></i><span>HiESG <small>WORKBENCH</small></span></div><div class="top-actions"><span class="state online">独立填报站</span><span class="chip" id="saveState">所有修改已保存</span><button class="btn ghost" id="logout">退出</button><button class="btn primary" id="taskButton">AI 自动填写当前项</button></div></header><div class="workspace"><aside class="side"><div class="side-title"><span>报告导航</span><span id="count">0 / ${items.length}</span></div><section class="report-card"><label>企业名称</label><input id="companyName" placeholder="填写企业名称"><div class="progress"><i id="progress" style="width:0"></i></div></section><nav id="tree"></nav></aside><main class="main" id="main"></main><aside class="copilot"><div class="copilot-title"><h2>AI 填报助手</h2><span class="state online">受控生成</span></div><div class="context">正在协助填写<b id="aiContext">—</b></div><div class="chat" id="chat"><div class="message ai"><small>HiESG Copilot</small>我会将草稿自动填入本站当前字段。缺少事实依据时，我不会虚构数字或结论；内容仍需人工审核。</div></div><div class="quick"><button data-q="生成一版审慎的正文草稿">生成正文</button><button data-q="把内容改写得更正式、精炼">正式精炼</button><button data-q="列出需要企业确认的事实清单">列出待确认事实</button></div><div class="prompt"><textarea id="prompt" placeholder="告诉 AI 你希望如何填写…"></textarea><div class="prompt-actions"><span class="chip">自动填入后需审核</span><button class="btn primary" id="send">生成</button></div></div></aside></div></div>`;
    $("#tree").innerHTML = Object.entries(grouped).map(([l1, topics], gi) => `<details class="tree-group" ${gi < 2 ? "open" : ""}><summary>${escape(l1)}</summary>${Object.entries(topics).map(([l2, list]) => `<div class="tree-topic">${escape(l2)} · ${list.length}</div>${list.map(item => `<button class="tree-item" data-id="${item.id}"><b>P${item.pageIndex}</b>${escape(item.item)}</button>`).join("")}`).join("")}</details>`).join("");
    $("#tree").addEventListener("click", event => { const button = event.target.closest(".tree-item"); if (button) select(Number(button.dataset.id)); });
    $("#companyName").addEventListener("change", () => updateReport());
    $("#logout").onclick = () => { localStorage.removeItem("hiesg_token"); state.token = ""; state.ws?.close(); showLogin(); };
    $("#send").onclick = () => generate();
    $("#prompt").addEventListener("keydown", event => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") generate(); });
    document.querySelectorAll("[data-q]").forEach(button => button.onclick = () => { $("#prompt").value = button.dataset.q; generate(); });
    $("#taskButton").onclick = autoFillCurrent;
  }

  function renderMain() {
    const item = items[state.index]; if (!item) return;
    const content = state.contents.get(item.id) || ""; const currentStatus = state.statuses.get(item.id) || "draft";
    $("#main").innerHTML = `<div class="breadcrumb">${escape(item.l1)}　/　${escape(item.l2)}　/　P${item.pageIndex}</div><div class="title-row"><div><h1>${escape(item.item)}</h1><p>第 ${item.pageIndex} 页 · 当前披露项</p></div><span class="pill ${currentStatus === "pending_review" ? "review" : ""}" id="reviewStatus">${statusLabel(currentStatus)}</span></div><section class="card"><div class="card-head">填报指引 <span class="chip">AI 已读取此项上下文</span></div><div class="card-body"><div class="guidance">${escape(item.guidance)}</div></div></section>${item.templates?.length ? `<section class="card"><div class="card-head">参考资料 <span class="chip">仅供参考，不自动写入</span></div><div class="card-body">${item.templates.map(template => `<div class="ref"><strong>${escape(template.source || "参考资料")}</strong>${escape(template.text || template.note || "无可读取文本")}</div>`).join("")}</div></section>` : ""}<section class="card"><div class="card-head">填报正文 <span id="wordCount" class="chip">${content.length} 字</span></div><div class="card-body"><textarea class="editor" id="editor" placeholder="在这里撰写或采纳 AI 草稿。保存后可提交审核。">${escape(content)}</textarea></div><div class="editor-foot"><span>云端自动保存 · 审核通过后在本站完成发布</span><div><button class="btn" id="reviewButton">标记为已审核</button><button class="btn primary" id="saveButton">保存当前项</button></div></div></section>`;
    $("#aiContext").textContent = item.item;
    $("#editor").addEventListener("input", event => { state.contents.set(item.id, event.target.value); state.statuses.set(item.id, "draft"); state.dirty = true; $("#wordCount").textContent = `${event.target.value.length} 字`; $("#reviewStatus").textContent = "草稿"; updateProgress(); });
    $("#saveButton").onclick = () => saveCurrent();
    $("#reviewButton").onclick = async () => { await saveCurrent("approved"); };
    updateProgress(); updateTree(); loadDrafts(item.id);
  }

  function updateTree() { document.querySelectorAll(".tree-item").forEach(button => button.classList.toggle("active", Number(button.dataset.id) === state.index)); }
  function updateProgress() { const filled = [...state.contents.values()].filter(value => value.trim()).length; $("#count").textContent = `${filled} / ${items.length}`; $("#progress").style.width = `${Math.round(filled / Math.max(items.length, 1) * 100)}%`; $("#saveState").textContent = state.dirty ? "存在未保存修改" : "所有修改已保存"; }
  function select(index) { state.index = index; renderMain(); }

  async function saveCurrent(status) {
    const item = items[state.index]; const content = $("#editor").value;
    state.contents.set(item.id, content);
    const reviewStatus = status || state.statuses.get(item.id) || "draft";
    await api("/api/filing/", { method: "POST", body: JSON.stringify({ reportId: state.report.id, items: [{ itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, content, reviewStatus }] }) });
    state.statuses.set(item.id, reviewStatus); state.dirty = false; $("#reviewStatus").textContent = statusLabel(reviewStatus); $("#reviewStatus").classList.toggle("review", reviewStatus === "pending_review"); updateProgress(); toast(status === "approved" ? "已审核，可在本站发布" : "当前披露项已保存");
  }

  async function updateReport() { if (!state.report) return; const companyName = $("#companyName").value.trim(); const result = await api(`/api/filing/reports/${state.report.id}`, { method: "PATCH", body: JSON.stringify({ companyName }) }); state.report = result.data; toast("企业名称已保存"); }
  function message(content, kind = "ai") { const node = document.createElement("div"); node.className = `message ${kind}`; node.innerHTML = kind === "ai" ? `<small>HiESG Copilot</small>${escape(content)}` : escape(content); $("#chat").append(node); $("#chat").scrollTop = $("#chat").scrollHeight; }

  async function generate() {
    const item = items[state.index]; const instruction = $("#prompt").value.trim() || "请生成一版审慎、专业的正文草稿。"; $("#prompt").value = ""; message(instruction, "user");
    try {
      $("#send").disabled = true; $("#send").textContent = "生成中…";
      const result = await api("/api/filing/generate", { method: "POST", body: JSON.stringify({ reportId: state.report.id, itemId: item.id, itemTitle: item.item, guidance: item.guidance, templates: item.templates, instruction }) });
      message("已生成一版可审核草稿。", "ai"); state.drafts = [result.draft, ...state.drafts]; renderDrafts(item.id);
    } catch (error) { message(`生成失败：${error.message}`, "ai"); }
    finally { $("#send").disabled = false; $("#send").textContent = "生成"; }
  }

  async function loadDrafts(itemId) { try { const result = await api(`/api/filing/${encodeURIComponent(itemId)}/drafts?reportId=${encodeURIComponent(state.report.id)}`); state.drafts = result.data; renderDrafts(itemId); } catch { state.drafts = []; } }
  function renderDrafts(itemId) { $("#chat").querySelectorAll(".draft").forEach(node => node.remove()); state.drafts.filter(draft => draft.status !== "adopted").slice(0, 2).forEach(draft => { const node = document.createElement("div"); node.className = "draft"; node.innerHTML = `<p>${escape(draft.content)}</p><div class="draft-actions"><button class="btn primary">采纳为待审核正文</button><button class="btn">复制</button></div>`; const [adopt, copy] = node.querySelectorAll("button"); adopt.onclick = async () => { try { const result = await api(`/api/filing/${encodeURIComponent(itemId)}/drafts/${draft.id}/adopt`, { method: "POST", body: JSON.stringify({ reportId: state.report.id }) }); state.contents.set(itemId, result.content); state.statuses.set(itemId, result.reviewStatus); state.dirty = false; renderMain(); toast("草稿已采纳，等待审核"); } catch (error) { toast(error.message); } }; copy.onclick = () => navigator.clipboard?.writeText(draft.content).then(() => toast("草稿已复制")); $("#chat").append(node); }); }

  async function autoFillCurrent() { const item = items[state.index]; $("#prompt").value = "请直接生成并自动填入一版审慎、专业的正文草稿。"; await generate(); const draft = state.drafts.find(row => row.status !== "adopted"); if (!draft) return; try { const result = await api(`/api/filing/${encodeURIComponent(item.id)}/drafts/${draft.id}/adopt`, { method: "POST", body: JSON.stringify({ reportId: state.report.id }) }); state.contents.set(item.id, result.content); state.statuses.set(item.id, result.reviewStatus); state.dirty = false; renderMain(); toast("AI 草稿已自动填入本站，等待审核"); } catch (error) { toast(error.message); } }

  async function hydrate() { appShell(); const reports = await api("/api/filing/reports"); state.report = reports.data[0]; $("#companyName").value = state.report.company_name || ""; const filing = await api(`/api/filing/?reportId=${encodeURIComponent(state.report.id)}`); filing.data.forEach(row => { state.contents.set(row.item_id, row.content); state.statuses.set(row.item_id, row.review_status); }); renderMain(); }
  function showLogin() { $("#app").innerHTML = `<div class="login"><form class="login-box" id="auth"><h1>欢迎使用 HiESG</h1><p>将 AI 草稿、审核与安全填报放在同一工作台。</p><label class="field">用户名</label><input class="input" name="username" autocomplete="username" required minlength="2"><label class="field">密码</label><input class="input" name="password" type="password" autocomplete="current-password" required minlength="6"><button class="btn primary" style="width:100%;margin-top:18px" id="authButton">登录</button><div class="auth-switch">还没有账号？<button class="link" type="button" id="toggle">创建账号</button></div></form></div>`; let register = false; $("#toggle").onclick = () => { register = !register; $("#authButton").textContent = register ? "创建账号" : "登录"; $("#toggle").textContent = register ? "返回登录" : "创建账号"; }; $("#auth").onsubmit = async event => { event.preventDefault(); const form = new FormData(event.currentTarget); try { const result = await fetch(`/api/auth/${register ? "register" : "login"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: form.get("username"), password: form.get("password") }) }).then(r => r.json()); if (!result.ok) throw new Error(result.error); state.token = result.token; localStorage.setItem("hiesg_token", state.token); await hydrate(); } catch (error) { toast(error.message); } }; }
  state.token ? hydrate().catch(() => { localStorage.removeItem("hiesg_token"); state.token = ""; showLogin(); }) : showLogin();
})();
