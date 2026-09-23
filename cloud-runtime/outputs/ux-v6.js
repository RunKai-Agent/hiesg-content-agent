(() => {
  const $ = (selector, root = document) => (root || document).querySelector(selector);
  const items = () => typeof window.chengjianGetActiveItems === "function" ? window.chengjianGetActiveItems() : (window.CHENGJIAN_ITEMS || []);
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  const token = () => sessionStorage.getItem("chengjian_token") || "";
  const reportId = () => $("#reportSelect")?.value || "";
  const currentItem = () => {
    const active = $(".tree-item.active")?.dataset.id;
    return items().find(item => String(item.id) === String(active)) || items()[0];
  };
  const toast = (text, type = "info") => {
    const node = document.createElement("div"); node.className = "toast " + type; node.textContent = text; document.body.append(node);
    const timer = setTimeout(() => node.remove(), type === "error" ? 6200 : 3200);
    node.onclick = () => { clearTimeout(timer); node.remove(); };
  };
  const request = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(token() ? { Authorization: "Bearer " + token() } : {}), ...(options.headers || {}) } });
    const raw = await response.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { /* 网关错误页不是 JSON */ }
    if (!data) {
      const message = response.status === 413
        ? "文件上传数据超过服务器限制，请选择 50MB 以内的文件"
        : response.status === 504
          ? "文件分析等待超时，已保留可读取内容，请稍后查看共享资料库"
          : `服务暂时无法处理本次请求（HTTP ${response.status || "未知"}）`;
      throw new Error(message);
    }
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const withTimeout = (promise, milliseconds, message) => Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => setTimeout(() => reject(new Error(message)), milliseconds))
  ]);

  function cleanDeepCopy() {
    $("#assistantResources")?.remove();
    const copilot = $(".copilot");
    copilot?.querySelectorAll(".assistant-info-body p").forEach(node => {
      const next = node.textContent.replace(/模板/g, "披露");
      if (next !== node.textContent) node.textContent = next;
    });
  }

  function makeSubgroups() {
    const tree = $("#tree"); if (!tree) return;
    tree.querySelectorAll(":scope > .tree-group").forEach(group => {
      if (group.dataset.v6Tree === "1") return;
      const originalSummary = $(":scope > summary", group);
      const chapter = originalSummary?.textContent.trim() || "报告章节";
      const nodes = [...group.children].filter(node => node !== originalSummary);
      const topics = []; let current = null;
      nodes.forEach(node => {
        if (node.classList.contains("tree-topic")) {
          current = { label: node.textContent.replace(/\s*·\s*\d+\s*$/u, "").trim() || "未分类", buttons: [] };
          topics.push(current);
        } else if (current && node.matches(".tree-item")) current.buttons.push(node);
      });
      if (!topics.length) return;
      const activeId = $(".tree-item.active", group)?.dataset.id;
      const chapterSummary = document.createElement("summary");
      chapterSummary.innerHTML = '<span class="tree-section-name">' + escape(chapter).replace(/管理参考模板/g, "管理模板") + '</span><span class="tree-section-progress">0 / 0</span>';
      group.replaceChildren(chapterSummary);
      topics.forEach(topic => {
        const sub = document.createElement("details"); sub.className = "tree-subgroup"; sub.dataset.l2 = topic.label; sub.open = false;
        const summary = document.createElement("summary");
        summary.innerHTML = '<span class="tree-topic-name">' + escape(topic.label) + '</span><span class="tree-topic-progress">0 / ' + topic.buttons.length + '</span>';
        sub.append(summary, ...topic.buttons); group.append(sub);
        if (activeId && topic.buttons.some(button => String(button.dataset.id) === String(activeId))) sub.open = true;
      });
      group.dataset.v6Tree = "1"; group.open = Boolean(activeId);
    });
  }

  function rowIsFilled(row) {
    return Boolean(row?.content?.trim()) || row?.review_status === "approved" || row?.review_status === "pending_review";
  }

  async function refreshTreeProgress() {
    const tree = $("#tree"), id = reportId(); if (!tree || !id) return;
    makeSubgroups();
    try {
      const result = await request("/api/filing/?reportId=" + encodeURIComponent(id));
      const rows = new Map((result.data || []).map(row => [String(row.item_id), row]));
      tree.querySelectorAll(":scope > .tree-group").forEach(group => {
        let groupDone = 0, groupTotal = 0;
        group.querySelectorAll(":scope > .tree-subgroup").forEach(sub => {
          const buttons = [...sub.querySelectorAll(":scope > .tree-item")];
          const done = buttons.filter(button => rowIsFilled(rows.get(String(button.dataset.id)))).length;
          const counter = $(":scope > summary .tree-topic-progress", sub);
          if (counter) counter.textContent = done + " / " + buttons.length;
          groupDone += done; groupTotal += buttons.length;
        });
        const counter = $(":scope > summary .tree-section-progress", group);
        if (counter) counter.textContent = groupDone + " / " + groupTotal;
      });
    } catch (_) { /* 目录仍可使用，进度在下一次保存后重试 */ }
  }

  async function refreshReportSourceLibrary(card, force = false) {
    const id = reportId(), library = $("#reportSourceLibrary", card); if (!id || !library) return;
    if (!force && (card.dataset.sourceReport === id || card.dataset.sourceLoading === id)) return;
    card.dataset.sourceLoading = id;
    library.innerHTML = '<div class="report-source-library-head"><b>报告共享资料</b><span>读取中…</span></div>';
    try {
      const result = await request("/api/filing/reports/" + encodeURIComponent(id) + "/sources");
      if (reportId() !== id || !library.isConnected) return;
      const rows = Array.isArray(result.data) ? result.data : [];
      library.innerHTML = '<div class="report-source-library-head"><b>报告共享资料</b><span>' + Number(result.count || rows.length) + ' 份 · 所有披露项可用</span></div>' + (rows.length ? '<div class="report-source-list">' + rows.slice(0, 6).map(row => '<div class="report-source-item"><span aria-hidden="true">✓</span><div><b>' + escape(row.fileName || "企业资料") + '</b><small>' + Number(row.extractedChars || 0).toLocaleString() + ' 字 · 已汇入当前报告</small></div></div>').join("") + '</div>' : '<p class="report-source-empty">尚未上传共享资料。上传后，所有披露项的快速填写、深度思考、流程图和配图生成均可引用。</p>');
      card.dataset.sourceReport = id;
    } catch (error) {
      if (reportId() === id && library.isConnected) library.innerHTML = '<div class="report-source-library-head"><b>报告共享资料</b><span class="is-error">读取失败</span></div>';
    } finally { if (card.dataset.sourceLoading === id) card.dataset.sourceLoading = ""; }
  }

  async function confirmUploadedCompanyIdentity(result, reportId, status) {
    if (result?.sourceRole !== "enterprise_profile") return true;
    const identity = result.identity || {};
    const candidate = identity.primary?.legal_name || "";
    if (!candidate) {
      status.className = "is-warning";
      status.innerHTML += '<span class="file-analysis-warning">文件中没有识别出明确企业名称。请先在左侧“企业名称”中填写全称并保存，再重新上传或确认资料。</span>';
      return false;
    }
    const current = identity.current_report_company || "未确认";
    const message = current === "未确认"
      ? `系统从资料中识别到企业：${candidate}。确认这是当前报告所属企业吗？`
      : `当前报告企业为“${current}”，资料中识别到“${candidate}”。确认资料属于当前报告企业吗？`;
    if (!window.confirm(message)) {
      status.className = "is-warning";
      status.innerHTML += '<span class="file-analysis-warning">资料已暂存，但尚未确认企业归属；确认前不会进入披露项生成。</span>';
      return false;
    }
    try {
      const confirmed = await request(`/api/filing/reports/${encodeURIComponent(reportId)}/sources/${encodeURIComponent(result.sourceId)}/confirm-identity`, {
        method: "POST",
        body: JSON.stringify({ companyName: candidate, registrationId: identity.registration_id || "" }),
      });
      const report = confirmed.data?.report || {};
      window.dispatchEvent(new CustomEvent("chengjian-report-identity-confirmed", { detail: { report } }));
      const companyInput = document.querySelector("#companyName");
      if (companyInput && report.company_name) {
        companyInput.value = report.company_name;
        companyInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      status.className = "is-success";
      status.innerHTML += '<span class="file-analysis-identity-ok">已确认企业主体：' + escape(report.company_name || candidate) + '。后续披露项只使用该企业资料。</span>';
      return true;
    } catch (error) {
      status.className = "is-warning";
      status.innerHTML += '<span class="file-analysis-warning">企业主体尚未确认：' + escape(error.message || "请新建对应企业报告") + '</span>';
      return false;
    }
  }

  function ensureFileAnalysisCard() {
    const top = $(".top"); if (!top) return;
    const existing = $("#fileAnalysisCard");
    if (existing && existing.closest(".top")) { refreshReportSourceLibrary(existing); return; }
    existing?.remove();
    const card = document.createElement("details"); card.id = "fileAnalysisCard"; card.className = "top-file-analysis";
    card.innerHTML = '<summary><span>企业资料分析</span><small>全报告共享资料库</small></summary><div class="top-file-analysis-panel"><div class="file-analysis-head"><div><b>分析企业资料</b><small>提取后供当前报告全部披露项使用</small></div><span>全报告共享</span></div><div class="file-analysis-actions"><label class="file-analysis-field file-analysis-picker"><span class="file-analysis-field-label">资料文件</span><input id="enterpriseFileInput" type="file" accept=".txt,.md,.csv,.json,.html,.xml,.docx,.xlsx,.pdf,text/plain,text/csv,application/json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><span class="file-analysis-picker-value" id="enterpriseFileName">选择资料文件</span></label><label class="file-analysis-field file-analysis-role"><span class="file-analysis-field-label">资料用途</span><select id="enterpriseFileRole"><option value="enterprise_profile">本企业资料</option><option value="reference">同行 / 标准参考</option></select></label><div class="file-analysis-field file-analysis-submit"><span class="file-analysis-field-label">处理操作</span><button type="button" class="btn primary" id="analyzeEnterpriseFile" disabled>上传并分析</button></div></div><p class="file-analysis-privacy"><b>用途要选对：</b>本企业资料可作为当前报告事实底稿；同行 / 标准参考只用于学习披露结构和口径，不会把对方名称和数字写入本企业正文。</p><div id="fileAnalysisStatus" role="status" aria-live="polite"></div><div class="report-source-library" id="reportSourceLibrary"></div></div>';
    $(".top-actions", top)?.insertAdjacentElement("beforebegin", card) || $(".report-switch", top)?.insertAdjacentElement("afterend", card);
    let selectedFile = null;
    const role = $("#enterpriseFileRole", card), input = $("#enterpriseFileInput", card), name = $("#enterpriseFileName", card), button = $("#analyzeEnterpriseFile", card), status = $("#fileAnalysisStatus", card);
    input.onchange = () => {
      selectedFile = input.files?.[0] || null;
      if (!selectedFile) { name.textContent = "选择资料文件"; button.disabled = true; return; }
      name.textContent = selectedFile.name.length > 22 ? selectedFile.name.slice(0, 20) + "…" : selectedFile.name;
      button.disabled = false; status.textContent = (selectedFile.size / 1024 / 1024).toFixed(2) + " MB · 等待上传";
    };
    button.onclick = async () => {
      const file = selectedFile, id = reportId();
      if (!file || !id) return toast("请先选择报告", "error");
      if (file.size > 50 * 1024 * 1024) return toast("单个分析文件不能超过 50MB", "error");
      if (!window.confirm("隐私提醒：文件文字内容将发送给 AI 服务进行分析。原文件不会长期保存，但提取文本和分析结果会保存在当前报告资料库，供所有披露项使用。请确认文件已脱敏，并确认继续。")) return;
      button.disabled = true; status.className = "is-loading"; status.textContent = "正在读取文件并交给 AI 分析…";
      try {
        const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("文件读取失败")); reader.readAsDataURL(file); });
        const result = await request("/api/filing/reports/" + encodeURIComponent(id) + "/analyze-file", { method: "POST", body: JSON.stringify({ fileName: file.name, mimeType: file.type, dataUrl, sourceRole: role.value, isCurrent: role.value === "enterprise_profile", instruction: "请提取可供本报告全部 ESG 披露项复用的企业事实、数据、口径、统计期间和依据，并列出需要补充或核实的内容。" }) });
        status.className = result.warning ? "is-warning" : "is-success"; status.innerHTML = "<b>资料已读取</b><span>读取 " + Number(result.extractedChars || 0).toLocaleString() + " 字；确认企业归属后，披露项才会使用这份本企业资料。</span>" + (result.analysisPending ? '<span class="file-analysis-warning">资料已保存，AI摘要正在后台整理。</span>' : "") + (result.warning ? '<span class="file-analysis-warning">' + escape(result.warning) + "</span>" : "") + '<details class="file-analysis-result"><summary>' + (result.analysisPending ? "查看已提取要点" : "查看本次分析摘要") + "</summary><div>" + escape(result.analysis || "分析已完成") + "</div></details>";
        await confirmUploadedCompanyIdentity(result, id, status);
        card.dataset.sourceReport = ""; await refreshReportSourceLibrary(card, true);
        toast(result.warning || (result.sourceRole === "enterprise_profile" ? "资料已读取，请先确认企业主体" : result.analysisPending ? "资料已入库，AI摘要正在后台整理" : "资料已加入当前报告"), result.warning ? "info" : "success");
      } catch (error) { status.className = "is-error"; status.textContent = error.message; toast("文件分析失败：" + error.message, "error"); }
      finally { button.disabled = false; input.value = ""; selectedFile = null; name.textContent = "选择资料文件"; }
    };
    refreshReportSourceLibrary(card);
  }

  function openTableBuilder() {
    if ($("#tableBuilderMask")) return;
    const mask = document.createElement("div"); mask.id = "tableBuilderMask"; mask.className = "modal-mask table-builder-mask";
    mask.innerHTML = '<form class="table-builder-modal"><header><div><b>添加数据表</b><small>输入表格名称、表头和行数，生成独立的可编辑数据表</small></div><button type="button" class="btn ghost" data-close aria-label="关闭">×</button></header><label>表格名称<input id="builderName" maxlength="200" value="数据表" placeholder="例如：温室气体排放情况"></label><label>表头（用逗号或换行分隔）<textarea id="builderHeaders" rows="3" placeholder="例如：指标，数值，单位，统计期间">指标 / 披露项，报告期数值 / 描述，单位，统计期间 / 系列</textarea></label><div class="table-builder-counts"><label>列数<input id="builderColumns" type="number" min="1" max="8" value="4"></label><label>行数<input id="builderRows" type="number" min="1" max="30" value="4"></label></div><p class="table-builder-hint">最多 8 列、30 行；生成后仍可继续编辑表名、表头并增删行列。</p><footer><button type="button" class="btn" data-close>取消</button><button type="submit" class="btn primary">生成数据表</button></footer></form>';
    document.body.append(mask);
    const close = () => mask.remove(); mask.querySelectorAll("[data-close]").forEach(button => button.onclick = close); mask.onclick = event => { if (event.target === mask) close(); };
    mask.querySelector("form").onsubmit = event => {
      event.preventDefault();
      const columnCount = Math.max(1, Math.min(8, Number($("#builderColumns", mask).value) || 1));
      const rowCount = Math.max(1, Math.min(30, Number($("#builderRows", mask).value) || 1));
      const rawHeaders = $("#builderHeaders", mask).value.split(/[，,\n]+/u).map(value => value.trim()).filter(Boolean);
      const headers = Array.from({ length: columnCount }, (_, index) => rawHeaders[index] || "字段 " + (index + 1));
      const name = $("#builderName", mask).value.trim() || "数据表";
      if (typeof window.chengjianAddDataTable !== "function") { close(); return toast("数据表功能尚未就绪，请稍后重试", "error"); }
      window.chengjianAddDataTable({ name, headers, rowCount });
      $("#tableSection")?.setAttribute("open", ""); close(); toast("已添加“" + name + "”（" + columnCount + " 列 " + rowCount + " 行）", "success");
    };
    $("#builderHeaders", mask).focus();
  }

  function enhanceTemplatePanel() {
    const main = $("#main"); if (!main) return;
    const cards = [...main.querySelectorAll("details.card")].filter(node => /管理参考模板|管理模板|参考模板/u.test($(":scope > summary", node)?.textContent || ""));
    if (!cards.length) return;
    const card = cards[0]; cards.slice(1).forEach(node => node.remove());
    card.id = "templateCard"; card.classList.add("template-card");
    const summary = $(":scope > summary", card); if (summary) { const next = summary.innerHTML.replace(/管理参考模板/g, "管理模板").replace(/文本 \/ 表格 \/ 配图/g, "正文 / 数据表 / 配图"); if (next !== summary.innerHTML) summary.innerHTML = next; }
    card.querySelector('[data-template-action="text"]')?.remove();
    const tableAction = card.querySelector('[data-template-action="table"]');
    if (tableAction) { if (tableAction.textContent !== "⊞ 添加数据表") tableAction.textContent = "⊞ 添加数据表"; tableAction.onclick = event => { event.preventDefault(); openTableBuilder(); }; }
    card.querySelectorAll('[data-template-tab="table"]').forEach(button => { const next = button.textContent.replace(/顾问表格模板/g, "数据表建议"); if (next !== button.textContent) button.textContent = next; });
    card.querySelectorAll(".template-source, .template-empty").forEach(node => { const next = node.textContent.replace(/顾问表格模板/g, "数据表建议"); if (next !== node.textContent) node.textContent = next; });
  }

  let expandedChatState = null;

  function closeExpandedChat() {
    const state = expandedChatState; if (!state) return;
    expandedChatState = null;
    document.removeEventListener("keydown", state.onKeydown);
    document.body.classList.remove("chat-window-open");
    if (state.marker.isConnected) state.marker.replaceWith(state.copilot);
    else document.querySelector(".workspace")?.append(state.copilot);
    state.mask.remove();
    const expand = $("#expandChat", state.copilot);
    if (expand) { expand.innerHTML = '<span aria-hidden="true">⛶</span> 放大聊天'; expand.setAttribute("aria-expanded", "false"); }
    state.previousFocus?.focus?.();
  }

  function openExpandedChat() {
    if (expandedChatState) return closeExpandedChat();
    const copilot = $(".copilot"), chat = $("#chat", copilot); if (!copilot || !chat) return;
    const item = currentItem();
    const marker = document.createComment("expanded-chat-origin");
    copilot.before(marker);
    const mask = document.createElement("div");
    mask.className = "wechat-chat-mask";
    mask.innerHTML = '<section class="wechat-chat-window" role="dialog" aria-modal="true" aria-labelledby="expandedChatTitle"><aside class="wechat-chat-sidebar"><div class="wechat-chat-brand"><span class="wechat-brand-mark">澄</span><div><b>澄见 ESG</b><small>智能填报工作台</small></div></div><div class="wechat-chat-search">搜索当前对话</div><button type="button" class="wechat-chat-contact active"><span class="wechat-contact-avatar">AI</span><span><b>澄见助手</b><small>' + escape(item?.item || "当前披露项") + '</small></span></button><div class="wechat-chat-privacy"><b>隐私提示</b><span>仅围绕当前披露项处理已授权资料，不对未知事实或数据进行推测。</span></div></aside><section class="wechat-chat-main"><header class="wechat-chat-header"><div><b id="expandedChatTitle">澄见 AI 填报助手</b><span>' + escape(item?.item || "当前披露项") + ' · 深度思考</span></div><button type="button" class="wechat-chat-close" aria-label="关闭放大聊天窗口">×</button></header><div class="wechat-chat-host"></div></section></section>';
    document.body.append(mask);
    $(".wechat-chat-host", mask).append(copilot);
    const onKeydown = event => { if (event.key === "Escape") closeExpandedChat(); };
    expandedChatState = { mask, marker, copilot, onKeydown, previousFocus: document.activeElement };
    document.body.classList.add("chat-window-open");
    document.addEventListener("keydown", onKeydown);
    $(".wechat-chat-close", mask).onclick = closeExpandedChat;
    mask.onclick = event => { if (event.target === mask) closeExpandedChat(); };
    const expand = $("#expandChat", copilot);
    if (expand) { expand.innerHTML = '<span aria-hidden="true">↙</span> 还原侧栏'; expand.setAttribute("aria-expanded", "true"); }
    requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; $("#prompt", copilot)?.focus(); });
  }

  function ensureChatToolbar() {
    const copilot = $(".copilot"), chat = $("#chat", copilot); if (!copilot || !chat) return;
    let toolbar = $("#deepChatToolbar", copilot);
    if (toolbar && toolbar.nextElementSibling !== chat) { toolbar.remove(); toolbar = null; }
    if (!toolbar) {
      $("#clearChat")?.remove();
      toolbar = document.createElement("div"); toolbar.id = "deepChatToolbar"; toolbar.className = "deep-chat-toolbar";
      toolbar.innerHTML = '<div class="deep-chat-toolbar-copy"><b>对话记录</b><span>仅保留当前披露项的沟通内容</span></div><div class="deep-chat-toolbar-actions"><button type="button" class="btn chat-expand-button" id="expandChat" aria-expanded="false"><span aria-hidden="true">⛶</span> 放大聊天</button><button type="button" class="btn clear-chat-button" id="clearChat">清空聊天记录</button></div>';
      chat.insertAdjacentElement("beforebegin", toolbar);
    }
    let actions = $(".deep-chat-toolbar-actions", toolbar);
    if (!actions) {
      actions = document.createElement("div"); actions.className = "deep-chat-toolbar-actions";
      const clearButton = $("#clearChat", toolbar);
      actions.innerHTML = '<button type="button" class="btn chat-expand-button" id="expandChat" aria-expanded="false"><span aria-hidden="true">⛶</span> 放大聊天</button>';
      if (clearButton) actions.append(clearButton);
      toolbar.append(actions);
    }
    const expand = $("#expandChat", toolbar);
    if (expand && expand.dataset.bound !== "1") { expand.dataset.bound = "1"; expand.onclick = openExpandedChat; }
    const clear = $("#clearChat", toolbar); if (!clear || clear.dataset.bound === "1") return;
    clear.dataset.bound = "1";
    clear.onclick = async () => {
      if (clear.dataset.busy === "1") return;
      const item = currentItem(), id = reportId(); if (!item || !id) return toast("请先选择报告和披露项", "error");
      if (!window.confirm("确定清空当前披露项的聊天记录吗？未确认写入的候选稿也会一并清除，已写入正文的内容不受影响。")) return;
      clear.dataset.busy = "1"; clear.disabled = true; clear.textContent = "正在清空…";
      let success = false;
      try {
        await withTimeout(
          request("/api/filing/reports/" + encodeURIComponent(id) + "/items/" + encodeURIComponent(item.id) + "/chat", { method: "DELETE" }),
          12000,
          "清空请求超时，请稍后重试"
        );
        success = true; clear.textContent = "已清空";
        const empty = document.createElement("div"); empty.className = "message ai chat-empty-state";
        empty.innerHTML = "<small>澄见助手</small><span>聊天记录已清空，你可以继续提出新的处理要求。</span>";
        chat.replaceChildren(empty);
        setTimeout(() => Promise.resolve().then(() => window.chengjianRefreshCurrent?.()).catch(() => {}), 0);
        toast("当前披露项的聊天记录已清空", "success");
      } catch (error) { toast(error.message, "error"); }
      finally {
        clear.disabled = false; clear.dataset.busy = "";
        if (!success) clear.textContent = "清空聊天记录";
        else setTimeout(() => { if (clear.isConnected && clear.dataset.busy !== "1") clear.textContent = "清空聊天记录"; }, 1200);
      }
    };
  }

  function tuneCopy() {
    document.querySelectorAll(".copilot-title span, .assistant-note").forEach(node => { const next = node.textContent.replace(/资料与模板/g, "资料与披露").replace(/模板要求/g, "披露要求"); if (next !== node.textContent) node.textContent = next; });
    cleanDeepCopy(); enhanceTemplatePanel();
  }

  const choiceSelector = "#reportSelect, #drawerReportSelect, #reportPeriod, #enterpriseFileRole, [data-pc-venue], [data-report-mode], [data-template-style], [data-layout], .report-modal select[name=period]";
  let openChoice = null;
  const closeChoice = wrapper => {
    const target = wrapper || openChoice;
    if (!target) return;
    target.classList.remove("is-open");
    target.querySelector(".cji-select-trigger")?.setAttribute("aria-expanded", "false");
    if (openChoice === target) openChoice = null;
  };
  const closeAllChoices = except => document.querySelectorAll(".cji-select.is-open").forEach(wrapper => { if (wrapper !== except) closeChoice(wrapper); });
  const choiceSignature = select => [...select.options].map(option => `${option.value}\\u0000${option.text}\\u0000${option.disabled ? "1" : "0"}`).join("\\u0001");
  function syncChoiceSelect(select) {
    const wrapper = select.previousElementSibling;
    if (!wrapper?.classList.contains("cji-select") || wrapper._nativeSelect !== select) return;
    const trigger = $(".cji-select-trigger", wrapper), selected = select.selectedOptions?.[0] || select.options[0];
    trigger.querySelector(".cji-select-value").textContent = selected?.textContent?.trim() || "请选择";
    trigger.disabled = select.disabled;
    trigger.setAttribute("aria-disabled", String(Boolean(select.disabled)));
    const signature = choiceSignature(select);
    if (wrapper.dataset.choiceSignature === signature) {
      wrapper.querySelectorAll(".cji-select-option").forEach(option => option.setAttribute("aria-selected", String(option.dataset.value === select.value)));
      return;
    }
    wrapper.dataset.choiceSignature = signature;
    const menu = $(".cji-select-menu", wrapper);
    menu.replaceChildren(...[...select.options].map((option, index) => {
      const item = document.createElement("button");
      item.type = "button"; item.className = "cji-select-option"; item.dataset.value = option.value; item.dataset.index = String(index);
      item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(option.value === select.value)); item.disabled = option.disabled;
      item.innerHTML = `<span>${escape(option.textContent || "")}</span><i aria-hidden="true">✓</i>`;
      item.onclick = () => {
        if (option.disabled) return;
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        syncChoiceSelect(select); closeChoice(wrapper); trigger.focus();
      };
      item.onkeydown = event => {
        const options = [...menu.querySelectorAll(".cji-select-option:not(:disabled)")];
        const at = options.indexOf(item);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); options[(at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus(); }
        else if (event.key === "Home") { event.preventDefault(); options[0]?.focus(); }
        else if (event.key === "End") { event.preventDefault(); options.at(-1)?.focus(); }
        else if (event.key === "Escape") { event.preventDefault(); closeChoice(wrapper); trigger.focus(); }
        else if (event.key === "Tab") closeChoice(wrapper);
      };
      return item;
    }));
  }
  function makeChoiceSelect(select) {
    if (select.dataset.cjiChoice === "1") return syncChoiceSelect(select);
    const wrapper = document.createElement("div");
    wrapper.className = "cji-select";
    if (select.matches("#enterpriseFileRole")) wrapper.classList.add("cji-select--file-role");
    if (select.matches("[data-pc-venue]")) wrapper.classList.add("cji-select--venue");
    if (select.matches("[data-report-mode], [data-template-style], [data-layout]")) wrapper.classList.add("cji-select--preview");
    if (select.matches("[data-layout]")) wrapper.classList.add("cji-select--layout");
    const listId = `cji-choice-${Math.random().toString(36).slice(2, 10)}`;
    wrapper.innerHTML = `<button type="button" class="cji-select-trigger" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="${listId}"><span class="cji-select-value"></span><i aria-hidden="true"></i></button><div class="cji-select-menu" id="${listId}" role="listbox"></div>`;
    wrapper._nativeSelect = select;
    select.before(wrapper);
    select.dataset.cjiChoice = "1";
    select.classList.add("cji-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    const trigger = $(".cji-select-trigger", wrapper), menu = $(".cji-select-menu", wrapper);
    const open = focusSelected => {
      if (select.disabled) return;
      syncChoiceSelect(select); closeAllChoices(wrapper); wrapper.classList.add("is-open"); openChoice = wrapper;
      trigger.setAttribute("aria-expanded", "true");
      if (focusSelected) (menu.querySelector('[aria-selected="true"]') || menu.querySelector(".cji-select-option:not(:disabled)"))?.focus();
    };
    trigger.onclick = event => { event.stopPropagation(); wrapper.classList.contains("is-open") ? closeChoice(wrapper) : open(false); };
    trigger.onkeydown = event => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); open(event.key !== " "); }
      else if (event.key === "Escape") closeChoice(wrapper);
    };
    select.addEventListener("change", () => syncChoiceSelect(select));
    syncChoiceSelect(select);
  }
  function ensureChoiceSelects() {
    document.querySelectorAll(".cji-select").forEach(wrapper => { if (!wrapper._nativeSelect?.isConnected || wrapper.nextElementSibling !== wrapper._nativeSelect) { if (openChoice === wrapper) openChoice = null; wrapper.remove(); } });
    document.querySelectorAll(choiceSelector).forEach(makeChoiceSelect);
  }
  document.addEventListener("click", event => {
    if (!event.target.closest(".cji-select")) closeAllChoices();
    const fileCard = $("#fileAnalysisCard");
    if (fileCard?.open && !fileCard.contains(event.target)) fileCard.open = false;
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    closeAllChoices();
    const fileCard = $("#fileAnalysisCard");
    if (fileCard?.open) { fileCard.open = false; $("summary", fileCard)?.focus(); }
  });

  function enhance() { ensureFileAnalysisCard(); ensureChatToolbar(); makeSubgroups(); tuneCopy(); ensureChoiceSelects(); }
  function revealActivePath() {
    const active = $(".tree-item.active"); if (!active) return;
    const sub = active.closest(".tree-subgroup"), group = active.closest(".tree-group");
    if (sub) sub.open = true;
    if (group) group.open = true;
  }
  const scheduleTree = () => { clearTimeout(scheduleTree.timer); scheduleTree.timer = setTimeout(refreshTreeProgress, 180); };
  window.addEventListener("chengjian:ready", () => setTimeout(() => { enhance(); refreshTreeProgress(); }, 100));
  window.addEventListener("chengjian:demo-upload", () => {
    ensureFileAnalysisCard();
    const card = $("#fileAnalysisCard"), input = $("#enterpriseFileInput");
    if (card) card.open = true;
    setTimeout(() => input?.click(), 80);
  });
  document.addEventListener("change", event => { if (event.target.matches("#reportSelect, #drawerReportSelect")) setTimeout(() => { enhance(); refreshTreeProgress(); }, 240); });
  document.addEventListener("click", event => { if (event.target.closest(".tree-item")) setTimeout(revealActivePath, 60); if (event.target.closest("#saveButton, #completeButton, #send, [data-adopt], [data-reject]")) scheduleTree(); });
  const observer = new MutationObserver(() => { clearTimeout(observer.timer); observer.timer = setTimeout(enhance, 180); }); observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("load", () => setTimeout(() => { enhance(); refreshTreeProgress(); }, 280));
})();
if (!document.querySelector('link[data-ux-v7-responsive]')) { const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "/ux-v7-responsive.css?v=20260830-02"; style.dataset.uxV7Responsive = "1"; document.head.append(style); }
if (!document.querySelector('#mobileActionToggle')) {
  const top = document.querySelector('.top');
  if (top) {
    const toggle = document.createElement('button');
    toggle.type = 'button'; toggle.id = 'mobileActionToggle'; toggle.className = 'mobile-action-toggle';
    toggle.setAttribute('aria-label', '打开更多报告操作'); toggle.setAttribute('aria-controls', 'mobileActionMenu'); toggle.setAttribute('aria-expanded', 'false'); toggle.textContent = '⋯';
    const menu = document.createElement('div'); menu.id = 'mobileActionMenu'; menu.className = 'mobile-action-menu'; menu.setAttribute('role', 'menu');
    menu.innerHTML = '<button type="button" role="menuitem" data-mobile-action="preview">预览报告</button><button type="button" role="menuitem" data-mobile-action="exportWord">导出 Word</button><button type="button" role="menuitem" data-mobile-action="printPdf">打印 / PDF</button><button type="button" role="menuitem" data-mobile-action="logout">退出登录</button>';
    top.append(toggle, menu);
    const close = () => { menu.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); };
    toggle.addEventListener('click', event => { event.stopPropagation(); const open = !menu.classList.contains('open'); menu.classList.toggle('open', open); toggle.setAttribute('aria-expanded', String(open)); });
    menu.addEventListener('click', event => { const action = event.target.closest('[data-mobile-action]')?.dataset.mobileAction; if (!action) return; close(); document.getElementById(action)?.click(); });
    document.addEventListener('click', event => { if (!event.target.closest('#mobileActionToggle, #mobileActionMenu')) close(); });
  }
}
