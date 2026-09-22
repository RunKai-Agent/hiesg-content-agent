(() => {
  const root = document.querySelector("#review-app");
  const batchId = new URLSearchParams(window.location.search).get("batch") || "mainline-20260905-rich-preview";
  const state = { samples: [], index: 0, company: "", status: "pending_review", summary: {}, loading: false };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  const text = value => String(value ?? "").trim() || "—";
  const api = async (url, options = {}) => {
    const response = await fetch(url, options);
    const payload = await response.json().catch(() => ({ ok:false }));
    if (!response.ok || !payload.ok) throw new Error("请求失败");
    return payload.data;
  };
  const inline = value => esc(value).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  function parseBlock(markdown) {
    const lines = String(markdown || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const headingIndex = lines.findIndex(line => line.startsWith("## "));
    const heading = headingIndex >= 0 ? lines[headingIndex].slice(3).trim() : "";
    const match = heading.match(/^\[?(ESG\.BASE\.\d{3})\]?(?:\s+|｜)?(.*)$/);
    const start = headingIndex >= 0 ? headingIndex + 1 : 0;
    const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
    return { code: match?.[1] || "", title: (match?.[2] || "").trim(), lines: lines.slice(start, end > 0 ? end : lines.length) };
  }
  function renderTable(lines, start) {
    const rows = [];
    let index = start;
    while (index < lines.length && lines[index].trim().startsWith("|")) {
      const cells = lines[index].trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
      if (!cells.every(cell => /^:?-{3,}:?$/.test(cell))) rows.push(cells);
      index += 1;
    }
    if (rows.length < 2) return { html:"", next:index };
    const head = rows[0];
    return { html:`<div class="table-wrap"><table><thead><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${rows.slice(1).map(row => `<tr>${head.map((_, n) => `<td>${inline(row[n] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`, next:index };
  }
  function renderLines(lines) {
    let html = "", index = 0, paragraphs = [];
    const flush = () => { if (paragraphs.length) { html += `<div class="prose">${paragraphs.map(line => `<p>${inline(line)}</p>`).join("")}</div>`; paragraphs = []; } };
    while (index < lines.length) {
      const trimmed = lines[index].trim();
      if (!trimmed) { flush(); index += 1; continue; }
      if (trimmed.startsWith("### ")) {
        flush(); html += `<section class="section"><h3>${inline(trimmed.slice(4))}</h3>`; index += 1;
        while (index < lines.length && !lines[index].trim()) index += 1;
        if (index < lines.length && lines[index].trim().startsWith("|")) { const table = renderTable(lines, index); html += table.html; index = table.next; }
        else { const sectionLines = []; while (index < lines.length && lines[index].trim() && !lines[index].trim().startsWith("### ")) { sectionLines.push(lines[index].trim()); index += 1; } html += sectionLines.length ? `<div class="prose">${sectionLines.map(line => `<p>${inline(line)}</p>`).join("")}</div>` : ""; }
        html += "</section>"; continue;
      }
      if (trimmed.startsWith("---")) { flush(); index += 1; continue; }
      if (/^(企业：|报告期：|使用范围：|使用边界：|主案例：)/.test(trimmed)) { flush(); index += 1; continue; }
      paragraphs.push(lines[index].trim()); index += 1;
    }
    flush(); return html;
  }
  function statusLabel(status) { return status === "approved" ? "已通过" : status === "rejected" ? "已拒绝" : "待审批"; }
  function statusClass(status) { return status === "approved" ? "approved" : status === "rejected" ? "rejected" : ""; }
  function summaryCounts() {
    const values = Object.values(state.summary);
    return { total: values.reduce((n, item) => n + Number(item.total || 0), 0), pending: values.reduce((n, item) => n + Number(item.pending_review || 0), 0), approved: values.reduce((n, item) => n + Number(item.approved || 0), 0), rejected: values.reduce((n, item) => n + Number(item.rejected || 0), 0) };
  }
  function render() {
    const counts = summaryCounts();
    const current = state.samples[state.index];
    root.innerHTML = `<div class="page"><header class="topbar"><div><p class="eyebrow">公网直达审批</p><h1>训练样稿审批</h1><p class="lead">逐项审核三份报告，审批结果将沉淀为后续生成的训练参数。</p></div><div class="top-actions"><a class="btn" href="/training-samples">返回样稿预览</a></div></header><section class="metrics"><div class="metric"><b>${counts.total}</b><span>样稿总数</span></div><div class="metric"><b>${counts.pending}</b><span>待审批</span></div><div class="metric"><b>${counts.approved}</b><span>已通过</span></div><div class="metric"><b>${counts.rejected}</b><span>已拒绝</span></div><div class="metric"><b>${Object.keys(state.summary).length}</b><span>报告数量</span></div></section><section class="panel filters"><div class="filter-group"><label>报告</label><select id="company-filter"><option value="">全部报告</option><option value="sf">顺丰</option><option value="byd">比亚迪</option><option value="baosteel">宝钢</option></select><label>状态</label><select id="status-filter"><option value="pending_review">待审批</option><option value="">全部状态</option><option value="approved">已通过</option><option value="rejected">已拒绝</option></select><button class="btn" id="refresh">刷新</button></div><span class="hint">当前筛选 ${state.samples.length} 项 · 可用键盘 A 通过、R 拒绝、←/→切换</span></section><section class="panel review-panel" id="review-panel">${current ? renderItem(current) : `<div class="empty">当前筛选下没有样稿。</div>`}</section><p class="foot">通过项作为正向样本，拒绝项及理由作为纠偏样本；系统保留被审批正文的完整快照，供后续受控训练与生成评测使用。<a href="/">返回正式填报</a></p></div>`;
    const companyFilter = document.querySelector("#company-filter"); const statusFilter = document.querySelector("#status-filter"); companyFilter.value = state.company; statusFilter.value = state.status;
    companyFilter.onchange = () => { state.company = companyFilter.value; load(); }; statusFilter.onchange = () => { state.status = statusFilter.value; load(); }; document.querySelector("#refresh").onclick = () => load(); if (current) bindItemActions(current);
  }
  function renderItem(sample) {
    const block = parseBlock(sample.item_markdown); const canReview = sample.review_status === "pending_review";
    return `<div class="item-head"><div><div class="item-code">${esc(block.code || sample.item_id)}</div><h2>${esc(block.title || sample.item_title)}</h2><div class="item-meta">${esc(sample.company_name)} · ${esc(sample.industry)} · ${esc(sample.case_name)} · ${esc(sample.item_id)}</div></div><span class="status ${statusClass(sample.review_status)}">${statusLabel(sample.review_status)}</span></div><div class="content">${renderLines(block.lines)}</div>${canReview ? `<div class="review-box"><div class="review-fields"><label for="quick-reason">拒绝快捷理由（可选）</label><select id="quick-reason"><option value="">请选择，或直接填写</option><option>数据口径需进一步核对</option><option>正文与统计表不一致</option><option>披露项覆盖不完整</option><option>企业资料不足，需要补充</option><option>表达需要重写</option><option>依据页码需要复核</option></select><label for="review-note">审批说明（拒绝必填，通过可留空）</label><textarea id="review-note" placeholder="通过可不填；拒绝时请写清需要补充或修改的地方"></textarea></div><div class="review-actions"><button class="btn reject" data-review="rejected">拒绝</button><button class="btn primary" data-review="approved">通过</button></div></div>` : `<div class="review-box"><div class="hint">该项已完成审批，如需重新处理请先重新生成新的样稿版本。</div></div>`}<div class="nav"><span class="nav-count">第 ${state.index + 1} / ${state.samples.length} 项</span><div class="nav-jump"><label for="item-jump">跳到第 <input id="item-jump" type="number" min="1" max="${state.samples.length}" inputmode="numeric" aria-label="跳转到第几项"> 项</label><button class="btn" id="jump-to">跳转</button></div><div class="nav-buttons"><button class="btn" id="previous" ${state.index <= 0 ? "disabled" : ""}>上一项</button><button class="btn" id="next" ${state.index >= state.samples.length - 1 ? "disabled" : ""}>下一项</button></div></div>`;
  }
  function bindItemActions(sample) {
    document.querySelector("#previous")?.addEventListener("click", () => { if (state.index > 0) { state.index -= 1; render(); } }); document.querySelector("#next")?.addEventListener("click", () => { if (state.index < state.samples.length - 1) { state.index += 1; render(); } });
    const jumpInput = document.querySelector("#item-jump"); const jumpButton = document.querySelector("#jump-to"); const jumpTo = () => { const target = Number.parseInt(jumpInput?.value || "", 10); if (!Number.isInteger(target) || target < 1 || target > state.samples.length) { window.alert(`请输入 1 到 ${state.samples.length} 之间的序号。`); jumpInput?.focus(); return; } state.index = target - 1; render(); window.scrollTo?.({ top: 0, behavior: "smooth" }); }; jumpButton?.addEventListener("click", jumpTo); jumpInput?.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); jumpTo(); } });
    const quick = document.querySelector("#quick-reason"); const note = document.querySelector("#review-note"); quick?.addEventListener("change", () => { if (quick.value && !note.value.trim()) note.value = quick.value; }); document.querySelectorAll("[data-review]").forEach(button => button.addEventListener("click", () => review(sample, button.dataset.review)));
  }
  async function review(sample, reviewStatus) {
    const note = document.querySelector("#review-note")?.value.trim() || ""; if (reviewStatus === "rejected" && !note) { window.alert("请先填写拒绝理由，或选择快捷理由。"); document.querySelector("#review-note")?.focus(); return; }
    const reviewNote = note || "人工确认正文、统计表和逐项依据已完成核对"; if (!window.confirm(reviewStatus === "approved" ? "确认通过这一项？" : "确认拒绝这一项并记录理由？")) return; document.querySelectorAll("[data-review]").forEach(button => { button.disabled = true; });
    try { await api(`/admin/training-samples/${encodeURIComponent(sample.id)}/review`, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ reviewStatus, reviewNote }) }); await load(); } catch (error) { window.alert("审批失败，请稍后重试。"); document.querySelectorAll("[data-review]").forEach(button => { button.disabled = false; }); }
  }
  function renderLoadError() {
    root.innerHTML = `<div class="page"><div class="message">样稿读取失败，请刷新重试。</div><button class="btn primary" id="refresh">刷新</button><p class="foot"><a href="/training-samples">返回样稿预览</a></p></div>`;
    document.querySelector("#refresh")?.addEventListener("click", load);
  }
  async function load() {
    if (state.loading) return; state.loading = true; const currentId = state.samples[state.index]?.id;
    try { const params = new URLSearchParams({ batch:batchId, limit:"600" }); if (state.company) params.set("company", state.company); if (state.status) params.set("status", state.status); const data = await api(`/admin/training-samples?${params.toString()}`); state.samples = Array.isArray(data.samples) ? data.samples : []; state.summary = data.summary || {}; const nextIndex = currentId ? state.samples.findIndex(item => String(item.id) === String(currentId)) : -1; state.index = nextIndex >= 0 ? nextIndex : Math.min(state.index, Math.max(0, state.samples.length - 1)); render(); }
    catch { renderLoadError(); }
    finally { state.loading = false; }
  }
  document.addEventListener("keydown", event => { if (!state.samples.length || event.target.matches("input,textarea,select")) return; if (event.key === "ArrowLeft" && state.index > 0) { state.index -= 1; render(); } if (event.key === "ArrowRight" && state.index < state.samples.length - 1) { state.index += 1; render(); } if (event.key.toLowerCase() === "a" && document.querySelector('[data-review="approved"]')) document.querySelector('[data-review="approved"]').click(); if (event.key.toLowerCase() === "r" && document.querySelector('[data-review="rejected"]')) document.querySelector('[data-review="rejected"]').click(); });
  load();
})();
