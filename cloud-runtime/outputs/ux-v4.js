(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const escape = value => String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const token = () => sessionStorage.getItem("chengjian_token") || "";
  const request = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token()}`, ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const toast = text => { const node = document.createElement("div"); node.className = "toast"; node.textContent = text; document.body.append(node); setTimeout(() => node.remove(), 3200); };
  const visibleItems = () => typeof window.chengjianGetActiveItems === "function" ? window.chengjianGetActiveItems() : (window.CHENGJIAN_ITEMS || []);
  const activeItem = () => visibleItems().find(item => String(item.id) === $(".tree-item.active")?.dataset.id);
  const statusOf = row => {
    const rows = Array.isArray(row.table) ? row.table : (Array.isArray(row.table?.rows) ? row.table.rows : []);
    return row.review_status === "approved" ? "done" : row.review_status === "pending_review" ? "review" : row.content?.trim() || row.inputs?.some(input => input.answer?.trim()) || rows.some(cell => Object.values(cell || {}).some(value => String(value || "").trim())) ? "draft" : "todo";
  };

  function formatGuidance(value) {
    const concise = String(value || "").replace(/\s*表格名称\s*\d+\s*\/\s*\d+[\s\S]*$/u, "").trim();
    return escape(concise).replace(/【咨询顾问推荐表格模板】/g, '<button class="guidance-link" data-open-template="table">咨询顾问推荐表格模板</button>');
  }
  function legacyRows(item) {
    if (item.tableTemplate?.length) return item.tableTemplate;
    const templateText = item.templates?.find(template => template.source === "咨询顾问推荐表格模板")?.text || "";
    if (!templateText || /(?:暂无|无预设).*表格/.test(templateText)) return [];
    const source = /表格名称\s*\d+\s*\/\s*\d+/.test(item.guidance || "") ? item.guidance : templateText;
    const normalized = source.replace(/表格名称\s*\d+\s*\/\s*\d+/g, "").replace(/定量披露项\s*单位\s*年份/g, "").trim();
    const units = "吨二氧化碳当量|兆瓦时|立方米|吨标煤|万元|人次|小时|千克|吨|人|次|项|%";
    const rows = []; const matcher = new RegExp(`(.{2,}?)\\s+(${units})(?=\\s|$)`, "g"); let match;
    while ((match = matcher.exec(normalized)) && rows.length < 40) {
      const metric = match[1].replace(/(其中：按[^\s]+分类|披露项)$/g, "").trim();
      if (metric && !/^(单位|年份|定量)$/.test(metric)) rows.push({ metric, value: "", unit: match[2], series: "" });
    }
    if (rows.length) return rows;
    const fields = templateText.replace(/表格名称\s*\d+\s*\/\s*\d+/g, "").split(/\s+/).map(value => value.trim()).filter(value => value.length >= 2 && value.length <= 80 && !/^(单位|年份|定量披露项)$/.test(value));
    return fields.slice(0, 40).map(metric => ({ metric, value: "", unit: "", series: "" }));
  }
  function renderTemplate(item, type) {
    const box = $("#templateBody"); if (!box || !item) return;
    const tables = item.templates?.filter(template => template.source === "咨询顾问推荐表格模板") || [];
    const cases = item.templates?.filter(template => /案例/.test(template.source || "") && !/暂无/.test(template.text || "")) || [];
    if (type === "table") {
      const rows = legacyRows(item);
      const previewRows = rows.slice(0, 20).map((row, index) => `<tr><td>${index + 1}</td><td>${escape(row.metric || "未命名指标")}</td><td>${escape(row.unit || "—")}</td><td>${escape(row.series || "待填写")}</td></tr>`).join("");
      box.innerHTML = `<div class="template-overview"><div><b>数据表结构建议</b><span>${rows.length ? `共 ${rows.length} 个指标，可直接建立表格结构` : "当前披露项没有预设结构"}</span></div><span class="template-count">${rows.length} 项</span></div>${rows.length ? `<div class="template-table-scroll"><table class="template-table-preview"><thead><tr><th>序号</th><th>指标 / 披露项</th><th>单位</th><th>统计期间</th></tr></thead><tbody>${previewRows}</tbody></table></div>${rows.length > 20 ? `<p class="template-preview-more">另有 ${rows.length - 20} 项，套用后可在数据表中完整查看。</p>` : ""}<div class="template-actions"><button class="btn primary" id="applyTemplate">应用结构到数据表</button><small>只建立指标与单位，不会生成企业数值。</small></div>` : '<p class="template-empty">本项没有可套用的数据表结构，可使用“添加数据表”自行创建。</p>'}`;
      $("#applyTemplate")?.addEventListener("click", () => applyTable(rows));
    } else if (type === "case") {
      const text = cases.map(template => `[${template.source || "优秀案例"}]\n${template.text || template.note || ""}`).join("\n\n") || "本项暂无可展示的优秀案例。";
      box.innerHTML = `<p class="template-source">案例只用于理解表达结构；不得直接当作本企业事实写入报告。</p><pre class="template-preview">${escape(text)}</pre><p class="template-empty">使用“深度生成”时，系统会结合本项已填写资料生成候选稿，仍须人工确认。</p>`;
    } else {
      box.innerHTML = `<p class="template-source">上年填报仅显示当前企业同一报告模板的历史已确认内容。</p><p class="template-empty">当前演示账号尚无可引用的上年填报内容。</p>`;
    }
  }
  function applyTable(rows) {
    const target = $("#tableRows"); if (!target) return;
    const hasUserData = [...target.querySelectorAll('input[data-column="value"],input[data-column="series"],input[data-column="note"]')].some(input => input.value.trim());
    if (hasUserData && !window.confirm("当前数据表已有填写内容。确定用建议结构覆盖第一个数据表吗？")) return;
    if (typeof window.chengjianApplyTable === "function") {
      window.chengjianApplyTable(rows);
      const section = $("#tableSection"); if (section?.tagName === "DETAILS") section.open = true;
      requestAnimationFrame(() => section?.scrollIntoView({ behavior: "smooth", block: "start" }));
      toast(`已应用 ${rows.length} 项数据表结构，请继续填写企业数据`); return;
    }
    target.innerHTML = rows.map((row, index) => `<tr><td><input data-column="metric" value="${escape(row.metric)}"></td><td><input data-column="value" value=""></td><td><input data-column="unit" value="${escape(row.unit)}"></td><td><input data-column="series" value=""></td><td><button class="icon-button" data-remove="${index}" title="删除">×</button></td></tr>`).join("");
    $("#saveButton")?.click(); toast("已套用表格结构，请填写并核实企业数据");
  }
  function addTemplatePanel() {
    const main = $("#main"), item = activeItem(); if (!main || !item) return;
    const referenceCards = [...main.querySelectorAll("details.card")].filter(card => /管理参考模板|管理模板|参考模板/.test(card.querySelector(":scope > summary")?.textContent || ""));
    if (referenceCards.length) { referenceCards.slice(1).forEach(card => card.remove()); return; }
    const guidance = $(".guidance"); if (guidance) guidance.innerHTML = formatGuidance(item.guidance);
    const card = document.createElement("details"); card.className = "card template-card"; card.id = "templateCard";
    card.innerHTML = '<summary>管理模板 <span class="chip">正文 / 数据表 / 配图</span></summary><div class="template-manage-toolbar"><button type="button" data-template-action="table">⊞ 添加数据表</button><button type="button" data-template-action="flow">⊕ 上传流程图</button><i></i><button type="button" data-template-tab="last">↶ 上年填报</button><button type="button" class="active" data-template-tab="table">▤ 数据表建议</button><button type="button" data-template-tab="case">✓ 顾问优秀案例</button></div><div class="template-tabs"><button class="active" data-template-tab="table">数据表建议</button><button data-template-tab="case">优秀案例</button><button data-template-tab="last">上年填报</button></div><div class="template-body" id="templateBody"></div>';
    guidance?.closest("section")?.insertAdjacentElement("afterend", card);
    const show = type => { card.querySelectorAll("[data-template-tab]").forEach(button => button.classList.toggle("active", button.dataset.templateTab === type)); renderTemplate(item, type); };
    card.querySelectorAll("[data-template-tab]").forEach(button => button.onclick = () => show(button.dataset.templateTab));
    const jump = selector => { const target = $(selector); if (target?.tagName === "DETAILS") target.open = true; target?.scrollIntoView({ behavior: "smooth", block: "start" }); };
    card.querySelector('[data-template-action="table"]').onclick = () => { jump("#tableSection"); $("#tableSection input")?.focus(); };
    card.querySelector('[data-template-action="flow"]').onclick = () => $("#assetUpload")?.click();
    main.querySelectorAll("[data-open-template]").forEach(button => button.onclick = () => { card.open = true; show(button.dataset.openTemplate); card.scrollIntoView({ behavior: "smooth", block: "start" }); });
    show("table");
  }
  function compactReportCard() {
    const old = $(".report-card"); if (!old) return;
    if (old.classList.contains("ux-report-card")) { updateCompactReportMeta(old); return; }
    const detail = document.createElement("details"); detail.className = "report-card ux-report-card";
    detail.innerHTML = '<summary><span class="ux-report-name"></span><span class="ux-report-meta"></span></summary><div class="ux-report-body"></div>';
    const body = $(".ux-report-body", detail); while (old.firstChild) body.append(old.firstChild); old.replaceWith(detail);
    ["reportName", "reportYear", "reportPeriod", "reportSelect"].forEach(id => $("#" + id)?.addEventListener("change", () => updateCompactReportMeta(detail))); updateCompactReportMeta(detail);
    const archive = $("#archiveReport"); if (archive) { archive.title = "归档后将从当前填报列表移出，可在“查看已归档报告”中恢复。"; archive.insertAdjacentHTML("afterend", '<p class="ux-archive-copy">归档会从当前填报列表移出，报告及内容不会删除。</p>'); }
    const recover = document.createElement("button"); recover.className = "btn ux-restore"; recover.type = "button"; recover.textContent = "查看已归档报告"; recover.onclick = openArchiveDialog; body.append(recover);
  }
  function collapseContextCard() {
    const main = $("#main"); if (!main) return;
    const card = [...main.querySelectorAll("section.card")].find(node => node.querySelector(".card-head")?.textContent.includes("本项资料"));
    if (!card || card.dataset.collapsible) return;
    card.dataset.collapsible = "1";
    const detail = document.createElement("details"); detail.className = "card context-card"; detail.dataset.collapsible = "1";
    const body = card.querySelector(".card-body"); const filled = [...card.querySelectorAll(".contextInput")].filter(input => input.value.trim()).length;
    detail.innerHTML = `<summary>本项资料 <span class="chip">${filled} / 3 已填写</span></summary>`;
    if (body) detail.append(body); card.replaceWith(detail);
  }
  function updateCompactReportMeta(card) {
    const select = $("#reportSelect"); const option = select?.selectedOptions?.[0];
    const name = option?.textContent || $("#reportName")?.value || "当前报告";
    const year = $("#reportYear")?.value || ""; const period = $("#reportPeriod")?.value || "";
    $(".ux-report-name", card).textContent = name; $(".ux-report-meta", card).textContent = [year, period].filter(Boolean).join(" · ") || "报告设置";
  }
  async function openArchiveDialog() {
    try {
      const result = await request("/api/filing/reports?archived=1");
      const mask = document.createElement("div"); mask.className = "report-preview-mask";
      mask.innerHTML = `<section class="report-preview archive-dialog"><header><b>已归档报告</b><button class="btn" data-close>关闭</button></header><div class="archive-list">${result.data.length ? result.data.map(report => `<div class="archive-row"><div><b>${escape(report.name)}</b><span>${escape(report.report_year || "")} · ${escape(report.report_period || "")} · 已归档</span></div><button class="btn" data-restore="${escape(report.id)}">恢复填报</button></div>`).join("") : '<p class="template-empty">暂无已归档报告。</p>'}</div></section>`;
      document.body.append(mask); mask.onclick = event => { if (event.target === mask || event.target.matches("[data-close]")) mask.remove(); };
      mask.querySelectorAll("[data-restore]").forEach(button => button.onclick = async () => { button.disabled = true; try { await request(`/api/filing/reports/${button.dataset.restore}/restore`, { method: "POST" }); window.location.reload(); } catch (error) { button.disabled = false; toast(error.message); } });
    } catch (error) { toast(error.message); }
  }
  function addResizers() {
    const workspace = $(".workspace"), side = $(".side"), main = $(".main"), copilot = $(".copilot");
    if (!workspace || !window.matchMedia("(min-width: 1251px)").matches || workspace.classList.contains("ux-v4")) return;
    workspace.classList.add("ux-v4"); const add = (panel, variable, min, max, invert) => { const bar = document.createElement("div"); bar.className = "resizer"; panel.insertAdjacentElement("afterend", bar); bar.addEventListener("pointerdown", event => { if (window.innerWidth < 1251) return; bar.setPointerCapture(event.pointerId); const startX = event.clientX, startWidth = panel.getBoundingClientRect().width; bar.classList.add("dragging"); const move = moveEvent => { const delta = (moveEvent.clientX - startX) * (invert ? -1 : 1); const width = Math.max(min, Math.min(max, startWidth + delta)); document.documentElement.style.setProperty(variable, `${width}px`); localStorage.setItem(variable, String(width)); }; const up = () => { bar.classList.remove("dragging"); bar.removeEventListener("pointermove", move); }; bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up, { once: true }); }); };
    [["--cj-side-w", 240, 460], ["--cj-ai-w", 300, 520]].forEach(([variable, min, max]) => { const saved = Number(localStorage.getItem(variable)); if (saved >= min && saved <= max) document.documentElement.style.setProperty(variable, `${saved}px`); else localStorage.removeItem(variable); }); add(side, "--cj-side-w", 240, 460, false); add(copilot, "--cj-ai-w", 300, 520, true); if (main) main.dataset.uxV4 = "1";
  }
  function stabilizeAssistantPanel() {
    const workspace = $(".workspace"), copilot = $(".copilot"), title = $(".copilot-title");
    if (!workspace || !copilot || !title || $("#assistantCollapse")) return;
    const button = document.createElement("button"); button.className = "assistant-panel-toggle"; button.id = "assistantCollapse"; button.type = "button";
    const sync = collapsed => { workspace.classList.toggle("assistant-collapsed", collapsed); button.textContent = collapsed ? "展开助手" : "收起"; button.setAttribute("aria-expanded", String(!collapsed)); localStorage.setItem("chengjian-ai-collapsed", collapsed ? "1" : "0"); };
    // Never inherit the old narrow-panel state: it made the assistant look like a
    // broken vertical strip on return visits. The user can collapse it explicitly.
    sync(false); button.onclick = () => sync(!workspace.classList.contains("assistant-collapsed")); title.append(button);
  }
  function compactChat() {
    const chat = $("#chat"), copilot = $(".copilot"), item = activeItem(), reportId = $("#reportSelect")?.value; if (!chat || !copilot || !item || !reportId) return;
    const messages = [...chat.querySelectorAll(".message")]; messages.slice(0, -5).forEach(node => node.hidden = true);
    if (messages.length > 5 && !$("#chatHistoryToggle")) { const button = document.createElement("button"); button.className = "btn chat-history-toggle"; button.id = "chatHistoryToggle"; button.textContent = `展开较早消息（${messages.length - 5} 条）`; button.onclick = () => { const hidden = messages.filter(node => node.hidden); hidden.forEach(node => node.hidden = false); button.remove(); }; chat.insertAdjacentElement("afterbegin", button); }
  }
  function removeDuplicateAssistantIntro() {
    const chat = $("#chat"); if (!chat) return;
    chat.querySelectorAll(".message.ai").forEach(node => {
      if (/请先填写左侧的“本项资料”|已按模板快速生成候选稿|已通过深度生成创建候选草稿/.test(node.textContent)) node.remove();
    });
  }
  function simplifyAssistantHeader() {
    const title = $(".copilot-title"); if (!title || title.dataset.simple) return;
    title.dataset.simple = "1";
    title.querySelector("div > span")?.remove();
    title.querySelector(".state")?.remove();
    $(".assistant-note")?.remove();
  }
  function openAssetPreview(image) {
    if (!image?.src) return;
    document.querySelector(".asset-preview-mask")?.remove();
    const mask = document.createElement("div"); mask.className = "asset-preview-mask"; mask.innerHTML = `<section class="asset-preview" role="dialog" aria-modal="true" aria-label="内容预览"><header><b>${escape(image.alt || "内容预览")}</b><div><button class="btn" data-minus>－</button><button class="btn" data-plus>＋</button><button class="btn" data-reset>适配</button><button class="btn" data-close>关闭</button></div></header><div class="asset-preview-stage"><img src="${image.src}" alt="${escape(image.alt || "内容预览")}"></div></section>`;
    document.body.append(mask); const preview = $("img", mask); let scale = 1; const setScale = () => preview.style.transform = `scale(${scale})`;
    $("[data-plus]", mask).onclick = () => { scale = Math.min(3, +(scale + .2).toFixed(1)); setScale(); }; $("[data-minus]", mask).onclick = () => { scale = Math.max(.5, +(scale - .2).toFixed(1)); setScale(); }; $("[data-reset]", mask).onclick = () => { scale = 1; setScale(); }; $("[data-close]", mask).onclick = () => mask.remove(); mask.onclick = event => { if (event.target === mask) mask.remove(); };
    $(".asset-preview-stage", mask).addEventListener("wheel", event => { event.preventDefault(); scale = Math.max(.5, Math.min(3, +(scale + (event.deltaY < 0 ? .15 : -.15)).toFixed(2))); setScale(); }, { passive: false });
  }
  async function renderTreeState() {
    const reportId = $("#reportSelect")?.value; const tree = $("#tree"); if (!reportId || !tree || tree.dataset.loading === reportId) return; tree.dataset.loading = reportId;
    try {
      const result = await request(`/api/filing/?reportId=${encodeURIComponent(reportId)}`); const rows = new Map((result.data || []).map(row => [String(row.item_id), row])); const topics = new Map(); let done = 0, review = 0, draft = 0;
      const catalog = visibleItems();
      tree.querySelectorAll(".tree-item").forEach(button => { const item = catalog.find(row => String(row.id) === button.dataset.id); const state = statusOf(rows.get(button.dataset.id) || {}); button.classList.remove("s-done", "s-review", "s-draft"); if (state !== "todo") button.classList.add(`s-${state}`); const serial = item ? (catalog.filter(row => row.l1 === item.l1 && row.l2 === item.l2).findIndex(row => String(row.id) === String(item.id)) + 1) : ""; button.title = item ? `${item.item}（参考模板第 ${item.pageIndex} 页）` : ""; button.innerHTML = `<i class="dot"></i><span class="tree-index">${serial}</span><span class="tree-label">${escape(item?.item || button.textContent)}</span>`; const key = `${item?.l1}|${item?.l2}`; const value = topics.get(key) || { done: 0, total: 0 }; value.total += 1; value.done += state === "done" ? 1 : 0; topics.set(key, value); if (state === "done") done += 1; else if (state === "review") review += 1; else if (state === "draft") draft += 1; });
      tree.querySelectorAll(".tree-topic").forEach(node => { const item = node.nextElementSibling && catalog.find(row => String(row.id) === node.nextElementSibling.dataset.id); const value = topics.get(`${item?.l1}|${item?.l2}`); if (value) node.innerHTML = `<span>${escape(item.l2)}</span><span class="topic-count">${value.done}/${value.total}</span>`; });
      const count = $("#count"); if (count) count.className = "ux-count", count.innerHTML = `<b>完成 ${done} · 待确认 ${review}</b><span>填写中 ${draft} · 未填 ${catalog.length - done - review - draft}</span>`;
    } catch (_) { tree.dataset.loading = ""; }
  }
  function enhance() {
    const workspace = $(".workspace"); if (!workspace) return;
    // The original responsive grid owns panel placement. Do not inject extra grid
    // children here: at browser zoom levels they can force the AI panel into a
    // narrow implicit column.
    workspace.classList.remove("ux-v4"); workspace.querySelectorAll(":scope > .resizer").forEach(node => node.remove());
    compactReportCard(); collapseContextCard(); addTemplatePanel(); simplifyAssistantHeader(); stabilizeAssistantPanel(); removeDuplicateAssistantIntro(); compactChat(); renderTreeState();
  }
  const refreshTree = () => { const tree = $("#tree"); if (tree) tree.dataset.loading = ""; setTimeout(renderTreeState, 180); };
  window.addEventListener("chengjian:ready", () => setTimeout(() => { enhance(); refreshTree(); }, 40));
  document.addEventListener("change", event => { if (event.target.matches("#reportSelect, #drawerReportSelect")) refreshTree(); });
  document.addEventListener("click", event => { if (event.target.closest("#saveButton, #completeButton, #send, [data-adopt], [data-reject]")) refreshTree(); });
  document.addEventListener("click", event => { const image = event.target.closest(".asset-candidate img, .asset-gallery img"); if (image) openAssetPreview(image); });
  const observer = new MutationObserver(() => requestAnimationFrame(enhance)); observer.observe(document.body, { childList: true, subtree: true }); window.addEventListener("load", () => setTimeout(enhance, 80));
  if (!document.querySelector('link[data-ux-v5]')) { const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "/ux-v5.css?v=20260909-01"; style.dataset.uxV5 = "1"; document.head.append(style); }
  if (!document.querySelector('link[data-ux-v5-overrides]')) { const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "/ux-v5-overrides.css?v=20260914-03"; style.dataset.uxV5Overrides = "1"; document.head.append(style); }
  if (!document.querySelector('script[data-ux-v5]')) { const script = document.createElement("script"); script.src = "/ux-v5.js?v=20260919-01"; script.defer = true; script.dataset.uxV5 = "1"; document.head.append(script); }
})();
