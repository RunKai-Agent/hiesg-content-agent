(() => {
  const $ = (selector, root = document) => (root || document).querySelector(selector);
  const escape = value => String(value ?? "").replace(/[&<>\"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  const items = () => typeof window.chengjianGetActiveItems === "function" ? window.chengjianGetActiveItems() : (window.CHENGJIAN_ITEMS || []);
  const reportId = () => $("#reportSelect")?.value || "";
  const currentItem = () => {
    const id = $(".tree-item.active")?.dataset.id;
    return items().find(item => String(item.id) === String(id)) || items()[0];
  };
  const toast = (text, type = "info") => {
    const node = document.createElement("div"); node.className = `toast ${type}`; node.textContent = text; document.body.append(node);
    const timer = setTimeout(() => node.remove(), type === "error" ? 6500 : 3200); node.onclick = () => { clearTimeout(timer); node.remove(); };
  };
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      ...options,
      signal: options.signal || quickFillAbortController?.signal,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(sessionStorage.getItem("chengjian_token") ? { Authorization: `Bearer ${sessionStorage.getItem("chengjian_token")}` } : {}), ...(options.headers || {}) },
    });
    const data = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent("chengjian-auth-expired"));
      throw new Error("登录状态已过期，请重新登录");
    }
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const post = (url, body = {}) => request(url, { method: "POST", body: JSON.stringify(body) });
  let assistantMode = "quick";
  let quickFillAbortController = null;
  let quickFillStopRequested = false;
  let quickFillRunId = 0;
  let quickFillBatchId = "";
  const quickFillActive = runId => !quickFillStopRequested && runId === quickFillRunId;
  const requireQuickFillActive = runId => { if (!quickFillActive(runId)) throw new DOMException("快速填报已停止", "AbortError"); };
  const GENERATION_BATCH_SIZE = 10;
  const GENERATION_CONCURRENCY = 6;
  const QUICK_REVEAL_CHARS_PER_SECOND = 1000;
  const QUICK_REVEAL_INTERVAL_MS = 20;
  let quickRevealQueue = Promise.resolve();

  const deepCommands = [
    ["生成正文", "依据当前披露项已填写资料生成正文；缺少事实用【待补充：具体信息】标记，不要猜测。"],
    ["检查缺失事实与口径", "检查当前披露项仍缺少的事实、数据、单位、统计期间和依据，只列出待补充项，不要猜测或补写数字。"],
    ["优化数据表", "依据当前披露项已填写资料分析数据表的指标、单位、统计期间和数据口径；缺少数值留空并标记待补充，不要生成假数据。"],
    ["核对正文与数据表", "核对当前正文与数据表的指标、数值、单位和统计期间，列出不一致或需要复核的地方，不要擅自修改事实。"],
    ["正式审慎改写", "在保留已确认事实和待补充标记的前提下，将当前正文改写为正式、克制、可用于 ESG 报告的表述，删除空泛套话。"],
    ["生成并插入流程图", "__CHENGJIAN_GENERATE_AND_INSERT_FLOW__"],
    ["生成并插入配图", "__CHENGJIAN_GENERATE_AND_INSERT_IMAGE__"],
  ];

  function focusSection(selector, focusSelector = "") {
    const target = $(selector) || $(focusSelector)?.closest(".card") || $(focusSelector)?.closest("details");
    if (!target) return false;
    if (target.tagName === "DETAILS") target.open = true;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusSelector) setTimeout(() => $(focusSelector)?.focus?.(), 220);
    return true;
  }

  async function generateAndInsertImage() {
    const item = currentItem(), report = reportId();
    if (!item || !report) return toast("请先选择一个披露项", "error");
    const box = $("#deepCommandBox"), select = $("#deepCommandSelect", box), label = $(".deep-command-head>span", box);
    if (select) select.disabled = true; if (label) label.textContent = "配图生成中…";
    try {
      const result = await post("/api/filing/generate-image", { reportId: report, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, instruction: "依据当前披露项已确认资料生成适合 ESG 报告正文的章节配图，画面克制、清晰，不添加虚构数字或企业事实。", imageSize: "landscape", imageStyle: "report" });
      if (result.asset?.status !== "adopted") await post(`/api/filing/reports/${encodeURIComponent(report)}/items/${encodeURIComponent(item.id)}/assets/${encodeURIComponent(result.asset.id)}/adopt`);
      await refreshAssets(true);
      focusSection("#assetSection", "#assetBoard");
      toast(result.fallback ? result.warning : "配图已生成并插入当前披露项", result.fallback ? "info" : "success");
    } catch (error) { toast(`配图生成失败：${error.message}`, "error"); }
    finally { if (select) { select.disabled = false; select.value = ""; } if (label) label.textContent = "深度工作"; }
  }

  async function generateAndInsertFlowchart() {
    const item = currentItem(), report = reportId();
    if (!item || !report) return toast("请先选择一个披露项", "error");
    const box = $("#deepCommandBox"), select = $("#deepCommandSelect", box), label = $(".deep-command-head>span", box);
    if (select) select.disabled = true; if (label) label.textContent = "流程图生成中…";
    try {
      const result = await post("/api/filing/generate-flowchart", { reportId: report, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, mode: "deep", flowTheme: "jade", flowLayout: "horizontal" });
      if (result.asset?.status !== "adopted") await post(`/api/filing/reports/${encodeURIComponent(report)}/items/${encodeURIComponent(item.id)}/assets/${encodeURIComponent(result.asset.id)}/adopt`);
      await refreshAssets(true);
      focusSection("#assetSection", "#assetBoard");
      toast("已生成与当前披露项相关的流程图并插入正文", "success");
    } catch (error) { toast(`流程图生成失败：${error.message}`, "error"); }
    finally { if (select) { select.disabled = false; select.value = ""; } if (label) label.textContent = "深度工作"; }
  }

  function ensureDeepCommandBox() {
    const copilot = $(".copilot"), chat = $("#chat", copilot);
    if (!copilot || !chat || $("#deepCommandBox")) return;
    const box = document.createElement("section"); box.id = "deepCommandBox"; box.className = "deep-command-box";
    box.innerHTML = '<div class="deep-command-head"><div><b>快捷指令</b><small>选择一个方向，直接交给 AI 深度处理</small></div><span>深度工作</span></div><select id="deepCommandSelect" aria-label="选择深度思考快捷指令"><option value="">请选择快捷指令…</option>' + deepCommands.map(([label, command]) => '<option value="' + escape(command) + '">' + escape(label) + '</option>').join("") + '</select>';
    chat.insertAdjacentElement("beforebegin", box);
    $("#deepCommandSelect", box).onchange = event => {
      const command = event.target.value;
      if (!command) return;
      if (command === "__CHENGJIAN_GENERATE_AND_INSERT_FLOW__") { event.target.value = ""; generateAndInsertFlowchart(); return; }
      if (command === "__CHENGJIAN_GENERATE_AND_INSERT_IMAGE__") { event.target.value = ""; generateAndInsertImage(); return; }
      const prompt = $("#prompt"), send = $("#send");
      if (!prompt || !send) { event.target.value = ""; return toast("深度对话尚未准备好，请稍后再试", "error"); }
      setAssistantMode("deep");
      if ($("#textMode")) $("#textMode").value = "deep";
      prompt.value = command;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      event.target.value = "";
      toast("已按深度模式发送给 AI", "info");
      setTimeout(() => { if (!send.disabled) send.click(); }, 40);
    };
  }

  function setQuickFillCollapsed(mask, collapsed, focus = false) {
    if (!mask || mask.dataset.qfRunning) return;
    const copilot = mask.closest(".copilot"); if (!copilot) return;
    let reopen = $("#quickFillReopen", copilot);
    if (collapsed && !reopen) {
      reopen = document.createElement("button");
      reopen.id = "quickFillReopen"; reopen.type = "button"; reopen.className = "quick-fill-reopen";
      reopen.innerHTML = '<span aria-hidden="true">✦</span><span>展开 AI 填报助手</span>';
      reopen.onclick = () => setQuickFillCollapsed(mask, false, true);
      mask.insertAdjacentElement("afterend", reopen);
    }
    mask.dataset.qfCollapsed = collapsed ? "1" : "0";
    mask.classList.toggle("hidden", collapsed);
    if (reopen) {
      reopen.hidden = !collapsed;
      reopen.setAttribute("aria-expanded", String(!collapsed));
    }
    if (focus && !collapsed) $("[data-qf-collapse]", mask)?.focus();
  }

  function setAssistantMode(next, openDialog = false) {
    assistantMode = "quick";
    localStorage.removeItem("chengjian_assistant_mode");
    $(".copilot")?.classList.remove("assistant-deep-active");
    const quickPanel = $("#assistantQuickPanel");
    if (quickPanel?.dataset.qfCollapsed !== "1") quickPanel?.classList.remove("hidden");
    $("#chat")?.classList.add("assistant-hidden");
    $(".prompt")?.classList.add("assistant-hidden");
    $(".quick")?.classList.add("assistant-hidden");
    $("#deepCommandBox, #assistantDeepBar, #assistantInfo")?.remove();
    $("#textMode") && ($("#textMode").value = "quick");
    if (openDialog) openQuickFillDialog();
  }

  function ensureAssistantResources() {
    const copilot = $(".copilot"); if (!copilot || $("#assistantResources")) return;
    const dock = document.createElement("details"); dock.id = "assistantResources"; dock.className = "assistant-resource-dock"; dock.open = true;
    dock.innerHTML = '<summary><span><b>管理当前项</b><small>文本、数据表、配图统一处理</small></span><span class="assistant-info-status">当前披露项</span></summary><div class="assistant-resource-grid"><button type="button" data-assistant-resource="contentSection" data-assistant-focus="#editor"><b>文本</b><small>编辑正文</small></button><button type="button" data-assistant-resource="tableSection"><b>数据表</b><small>调整结构与数据</small></button><button type="button" data-assistant-resource="assetSection"><b>配图</b><small>上传、确认或移除</small></button></div>';
    $("#chat", copilot)?.insertAdjacentElement("beforebegin", dock) || $(".copilot-title", copilot)?.insertAdjacentElement("afterend", dock);
    dock.querySelectorAll("[data-assistant-resource]").forEach(button => button.onclick = () => {
      const target = $("#" + button.dataset.assistantResource); if (target?.tagName === "DETAILS") target.open = true;
      target?.scrollIntoView({ behavior: "smooth", block: "start" }); if (button.dataset.assistantFocus) $(button.dataset.assistantFocus)?.focus?.();
    });
  }

  function ensureAssistantModes() {
    const title = $(".copilot-title"), copilot = $(".copilot"); if (!title || !copilot) return;
    title.querySelectorAll(".assistant-mode-bar").forEach(node => node.remove());
    title.querySelectorAll("#quickFillLaunch").forEach(node => node.remove());
    if (!$("#assistantQuickPanel")) {
      const panel = document.createElement("section"); panel.id = "assistantQuickPanel"; panel.className = "assistant-quick-panel";
      title.insertAdjacentElement("afterend", panel);
    }
    $("#assistantInfo, #assistantDeepBar, #deepCommandBox", copilot)?.remove();
    $("#chat", copilot)?.classList.add("assistant-hidden");
    $(".prompt, .quick", copilot)?.classList.add("assistant-hidden");
    $("#textOptions")?.classList.add("assistant-hidden");
    setAssistantMode("quick");
    openQuickFillDialog();
  }

  async function refreshAssets(force = false) {
    const board = $("#assetBoard"), item = currentItem(), id = reportId();
    if (!board || !item || !id) return;
    const key = `${id}:${item.id}`;
    if (!force && board.dataset.loaded === key) return;
    board.dataset.loaded = key; board.dataset.itemId = item.id; board.innerHTML = '<div class="asset-empty asset-loading"><span class="loading-dot"></span>正在读取已落地内容…</div>';
    try {
      const result = await request(`/api/filing/reports/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}/assets`);
      if (!document.body.contains(board) || currentItem()?.id !== item.id) return;
      const seenFallback = new Set();
      const assets = (result.data || []).filter(asset => {
        if (asset.model !== "visual-svg-fallback-v1") return true;
        const key = `${asset.asset_type || asset.assetType || "visual"}:${asset.prompt || ""}`;
        if (seenFallback.has(key)) return false;
        seenFallback.add(key);
        return true;
      });
      if (!assets.length) { board.innerHTML = '<div class="asset-empty"><b>正文配图位</b><span>流程图、统计图或上传图片会居中显示在这里。</span></div>'; return; }
      board.innerHTML = assets.map(asset => {
        const type = asset.asset_type || asset.assetType || "visual";
        const label = ({ flowchart: "流程图", chart: "统计图", visual: "章节配图" })[type] || "配图";
        const source = asset.source_type || asset.sourceType || "ai";
        const image = asset.data_url || asset.dataUrl || "";
        return `<article class="asset-board-item is-adopted"><div class="asset-board-image"><img src="${escape(image)}" alt="${label}"><span class="asset-status">已保存</span></div><div class="asset-board-meta"><div><b>${label}</b><span>${source === "upload" ? "人工上传" : source === "system" ? "系统生成" : "AI 生成"}</span></div><small>随本项正文进入报告</small><div class="asset-board-actions"><button class="btn reject" data-asset-action="delete" data-asset-id="${escape(asset.id)}">删除 / 替换</button></div></div></article>`;
      }).join("");
    } catch (error) { if (document.body.contains(board)) board.innerHTML = `<div class="asset-empty asset-error">暂时无法读取配图：${escape(error.message)}</div>`; }
  }

  function bindAssetBoard(card) {
    if (!card || card.dataset.bound) return;
    card.dataset.bound = "1";
    const board = $("#assetBoard", card), input = $("#assetUpload", card);
    card.onclick = async event => {
      const button = event.target.closest("[data-asset-action]"); if (!button) return;
      const item = currentItem(), id = reportId(), action = button.dataset.assetAction;
      if (!item || !id) return;
      button.disabled = true;
      const assetCard = button.closest(".asset-board-item");
      try {
        const url = `/api/filing/reports/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}/assets/${encodeURIComponent(button.dataset.assetId)}`;
        if (action === "adopt") await post(`${url}/adopt`);
        else {
          assetCard?.classList.add("is-removing"); button.textContent = "正在移除…"; toast("正在移除配图…");
          assetCard?.remove();
          if (board && !board.querySelector(".asset-board-item")) board.innerHTML = '<div class="asset-empty"><b>正文配图位</b><span>流程图、统计图或上传图片会居中显示在这里。</span></div>';
          try { await request(url, { method: "DELETE" }); } catch (error) { await refreshAssets(true); throw error; }
        }
        if (action === "adopt") {
          await refreshAssets(true); toast("已插入正文并完成回读校验", "success");
        } else {
          toast("配图已移除", "success");
        }
      } catch (error) { button.disabled = false; toast(error.message, "error"); }
    };
    input?.addEventListener("change", async event => {
      const file = event.target.files?.[0]; if (!file) return;
      if (file.size > 3 * 1024 * 1024) { toast("图片大小需不超过 3MB", "error"); input.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const item = currentItem(), id = reportId(); if (!item || !id) return;
          toast("正在保存图片并回读校验…");
          await request(`/api/filing/reports/${encodeURIComponent(id)}/items/${encodeURIComponent(item.id)}/assets/upload`, { method: "POST", body: JSON.stringify({ dataUrl: reader.result, assetType: file.type === "image/svg+xml" ? "flowchart" : "visual", caption: file.name }) });
          await refreshAssets(true); toast("图片已保存并回读校验完成", "success");
        } catch (error) { toast(error.message, "error"); }
        finally { input.value = ""; }
      };
      reader.onerror = () => { input.value = ""; toast("图片读取失败", "error"); };
      reader.readAsDataURL(file);
    });
  }

  function ensureAssetBoard() {
    const main = $(".main"); if (!main || $(".asset-board-card", main)) return;
    const target = $("#addRow")?.closest(".card") || $("#editor")?.closest(".card"); if (!target) return;
    const card = document.createElement("section"); card.className = "card asset-board-card"; card.id = "assetBoardCard";
    card.innerHTML = `<div class="card-head"><span>配图</span><span class="chip">正文中间展示</span></div><div class="card-body"><div class="asset-board-toolbar"><div><b>让数据与图形一起落地</b><small>生成或上传的流程图、统计图和章节配图会居中展示，并随报告预览与导出。</small></div><label class="btn asset-upload"><input id="assetUpload" type="file" accept="image/png,image/jpeg,image/svg+xml">上传流程图 / 图片</label></div><div id="assetBoard"></div></div>`;
    const collapsible = makeCollapsibleCard(card);
    target.insertAdjacentElement("afterend", collapsible); bindAssetBoard(collapsible); refreshAssets(true);
  }

  function makeCollapsibleCard(card) {
    if (!card || card.tagName === "DETAILS" || card.dataset.collapsible === "1") return card;
    const details = document.createElement("details"); details.className = `${card.className} collapsible-content-card`; details.id = card.id; details.open = false; details.dataset.collapsible = "1";
    const head = [...card.children].find(child => child.classList?.contains("card-head"));
    if (head) {
      const summary = document.createElement("summary"); summary.className = head.className; summary.innerHTML = head.innerHTML; head.replaceWith(summary);
    }
    details.dataset.bound = card.dataset.bound || ""; details.onclick = card.onclick;
    while (card.firstChild) details.append(card.firstChild);
    card.replaceWith(details); return details;
  }

  function ensureCollapsibleSections() {
    const main = $(".main"); if (!main) return;
    const tableCard = [...main.querySelectorAll(".card")].find(card => { const text = card.querySelector(":scope > .card-head, :scope > summary")?.textContent || ""; return /数据表/u.test(text) && !/管理参考模板|管理模板/u.test(text); });
    makeCollapsibleCard(tableCard); makeCollapsibleCard($(".asset-board-card", main));
  }

  function ensureSectionTree() {
    const main = $(".main"); if (!main) return; const title = $(".title-row", main); if (!title) return;
    const existing = $("#sectionTree", main);
    const findCard = matcher => [...main.querySelectorAll(".card")].find(card => card !== existing && matcher(card.querySelector(":scope > .card-head, :scope > summary")?.textContent || ""));
    const sections = [
      ["templateSection", "管理模板", text => /管理模板|管理参考模板|参考模板/u.test(text)],
      ["contextSection", "本项资料", text => /本项资料/u.test(text)],
      ["tableSection", "数据表", text => /数据表/u.test(text) && !/管理模板|管理参考模板/u.test(text)],
      ["assetSection", "配图", text => /正文中间展示/u.test(text) || (/配图/u.test(text) && !/管理模板|管理参考模板/u.test(text))],
      ["contentSection", "填报正文", text => /填报正文/u.test(text)],
    ].map(([id, label, matcher]) => { const card = findCard(matcher); if (card) card.id = id; return card ? { id, label, card, panel: id !== "contentSection" } : null; }).filter(Boolean);
    if (!sections.length) return;
    const navigation = sections.map((section, index) => `<button type="button" class="section-tree-item" data-section-target="${section.id}" aria-controls="${section.id}" aria-expanded="false"><i>${String(index + 1).padStart(2, "0")}</i><span>${section.label}</span></button>`).join("");
    const signature = sections.map(section => `${section.id}:${section.label}`).join("|");
    const tree = existing || document.createElement("details");
    tree.className = "card section-tree-card"; tree.id = "sectionTree"; tree.open = false;
    if (!existing) {
      tree.innerHTML = '<summary><span><b>本项结构</b><small>快速定位填报区域</small></span><span class="chip"></span></summary><nav aria-label="本项填报工具"></nav><div class="section-tree-panel-host" aria-live="polite"></div>';
      title.insertAdjacentElement("afterend", tree);
    }
    const nav = $(":scope > nav", tree), host = $(":scope > .section-tree-panel-host", tree), chip = $(":scope > summary .chip", tree);
    if (!nav || !host) return;
    if (chip) chip.textContent = `${sections.filter(section => section.panel).length} 个工具 · 正文`;
    if (tree.dataset.signature !== signature) nav.innerHTML = navigation;
    tree.dataset.signature = signature;
    sections.filter(section => section.panel).forEach(section => {
      section.card.classList.add("section-tree-managed");
      if (section.card.tagName === "DETAILS") section.card.open = true;
      if (section.card.parentElement !== host) host.append(section.card);
      if (!section.card.dataset.sectionTreeReady) section.card.hidden = true;
      section.card.dataset.sectionTreeReady = "1";
    });
    nav.querySelectorAll("[data-section-target]").forEach(button => {
      button.onclick = () => {
        const targetId = button.dataset.sectionTarget;
        const section = sections.find(entry => entry.id === targetId);
        if (!section) return;
        if (!section.panel) {
          section.card.open = true;
          section.card.scrollIntoView({ behavior: "smooth", block: "start" });
          section.card.querySelector("textarea, input, button")?.focus({ preventScroll: true });
          return;
        }
        const willOpen = section.card.hidden;
        sections.filter(entry => entry.panel).forEach(entry => {
          entry.card.hidden = true;
          nav.querySelector(`[data-section-target="${entry.id}"]`)?.classList.remove("active");
          nav.querySelector(`[data-section-target="${entry.id}"]`)?.setAttribute("aria-expanded", "false");
        });
        if (willOpen) {
          section.card.hidden = false;
          button.classList.add("active");
          button.setAttribute("aria-expanded", "true");
        }
      };
    });
  }

  function groupedItems() {
    return items().reduce((groups, item) => { (groups[item.l1] ||= []).push(item); return groups; }, {});
  }
  function allItems() {
    return items().slice().sort((a, b) => Number(a.pageIndex || 0) - Number(b.pageIndex || 0) || Number(a.id || 0) - Number(b.id || 0));
  }
  function quickProfileStorageKey() {
    const report = reportId();
    return report ? `chengjian_quick_profile_${report}` : "";
  }
  function defaultQuickProfile() {
    const company = $("#companyName")?.value.trim() || "";
    const industry = $("#industryName")?.value.trim() || "";
    const year = $("#reportYear")?.value.trim() || "";
    return [company && `企业：${company}`, industry && `行业：${industry}`, year && `报告年度：${year}`].filter(Boolean).join("；");
  }
  function savedQuickProfile() {
    const key = quickProfileStorageKey();
    return (key && localStorage.getItem(key)) || defaultQuickProfile();
  }
  function pageBounds(item) {
    const sameChapter = items().filter(row => row.l1 === item?.l1);
    return { start: Math.min(...sameChapter.map(row => Number(row.pageIndex) || 1), Number(item?.pageIndex) || 1), end: Math.max(...sameChapter.map(row => Number(row.pageIndex) || 1), Number(item?.pageIndex) || 1) };
  }
  function selectionFrom(mask) {
    return allItems();
  }
  function updateQuickSummary(mask, existing = new Map()) {
    const selected = selectionFrom(mask), filled = selected.filter(item => existing.get(String(item.id))?.content?.trim()).length;
    const node = $("#qfSummary", mask); if (node) node.innerHTML = `<b>已选 ${selected.length} 项</b><span>${filled} 项已有正文 · ${selected.length - filled} 项待生成正文</span>`;
  }

  async function revealQuickContent(text, runId) {
    const editor = $("#editor"), content = String(text || "");
    if (!editor || !content || !quickFillActive(runId)) return;
    editor.value = "";
    let lastRendered = "";
    const charsPerTick = Math.max(1, Math.round(QUICK_REVEAL_CHARS_PER_SECOND * QUICK_REVEAL_INTERVAL_MS / 1000));
    for (let index = 0; index < content.length; index += charsPerTick) {
      if (!quickFillActive(runId)) {
        // 正文已由采用接口保存；停止时只将当前显示补齐一次，不再继续逐字动画。
        if (editor.isConnected && editor.value === lastRendered) {
          editor.value = content;
          const count = $("#wordCount"); if (count) count.textContent = `${content.length} 字`;
        }
        return;
      }
      const nextIndex = Math.min(index + charsPerTick, content.length);
      lastRendered = content.slice(0, nextIndex);
      editor.value = lastRendered;
      const count = $("#wordCount"); if (count) count.textContent = `${nextIndex} 字`;
      if (nextIndex < content.length) await new Promise(resolve => setTimeout(resolve, QUICK_REVEAL_INTERVAL_MS));
    }
  }

  function jumpToQuickItem(itemId) {
    const item = items().find(row => String(row.id) === String(itemId));
    if (!item) return;
    if (typeof window.chengjianNavigateToItem === "function") {
      Promise.resolve(window.chengjianNavigateToItem(item.id)).catch(error => toast(`打开披露项失败：${error.message}`, "error"));
      return;
    }
    const button = [...document.querySelectorAll(".tree-item")].find(node => String(node.dataset.id) === String(item.id));
    button?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function queueQuickReveal(item, content, runId) {
    const task = quickRevealQueue.catch(() => {}).then(async () => {
      if (!quickFillActive(runId)) return;
      if (typeof window.chengjianNavigateToItem === "function") await window.chengjianNavigateToItem(item.id);
      else jumpToQuickItem(item.id);
      if (quickFillActive(runId)) await revealQuickContent(content, runId);
    });
    quickRevealQueue = task.catch(() => {});
    return task;
  }

  function continueQuickSelection(mask) {
    mask.classList.remove("qf-progress-focus");
    const start = $("#qfStartButton", mask);
    if (!start) return;
    const stopButton = $("#qfStopButton", mask);
    if (stopButton) { stopButton.disabled = true; stopButton.textContent = "停止"; stopButton.onclick = () => stopQuickFill(mask); }
    start.textContent = "开始生成";
    start.disabled = false;
    start.onclick = () => runQuickFill(mask);
    const oneClick = $("[data-qf-one-click]", mask);
    if (oneClick) {
      oneClick.textContent = "一键生成";
      oneClick.disabled = false;
      oneClick.onclick = () => runQuickFillOneClick(mask);
    }
    mask.querySelectorAll("[data-qf-close]").forEach(button => button.disabled = false);
    $(".qf-methods", mask)?.scrollIntoView({ behavior: "smooth", block: "start" });
    toast("已保留本次日志，可以继续选择其他披露项填写。");
  }

  function focusFilingBody() {
    const target = $("#contentSection") || $("#editor")?.closest(".card");
    if (!target) return;
    if (target.tagName === "DETAILS") target.open = true;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function normalizeQuickOptions(mask) {
    const options = $(".qf-options", mask); if (!options || options.querySelector(".qf-overwrite-row")) return;
    const note = $(".assistant-quick-header p", mask); if (note) note.textContent = "每项单独调用轻量模型生成，完成后写入当前报告；已有正文默认覆盖。";
    options.innerHTML = '<div class="qf-overwrite-row"><div class="qf-option-copy"><b>已填写内容</b><span>范围内已有正文时：</span></div><div class="qf-choice-row"><label><input type="radio" name="qf-overwrite" value="skip">跳过</label><label><input type="radio" name="qf-overwrite" value="overwrite" checked>覆盖</label></div></div><div class="qf-asset-copy"><b>附属生成</b><span>快速填写后同步准备内容：</span></div><div class="qf-asset-row"><label><input type="checkbox" id="qfTable" checked>表格</label><label><input type="checkbox" id="qfFlow">流程图</label></div>';
  }

  function dedupeAssetBoards() {
    const main = $(".main"); if (!main) return;
    [...main.querySelectorAll(".asset-board-card")].slice(1).forEach(card => card.remove());
  }

  function runQuickFillOneClick(mask) {
    const all = $("input[name=qf-method][value=all]", mask), overwrite = $("input[name=qf-overwrite][value=overwrite]", mask);
    if (all) all.checked = true;
    if (overwrite) overwrite.checked = true;
    $("#qfTable", mask) && ($("#qfTable", mask).checked = true);
    $("#qfFlow", mask) && ($("#qfFlow", mask).checked = false);
    all?.dispatchEvent(new Event("change", { bubbles: true }));
    runQuickFill(mask);
  }

  function syncTrialBanner(mask) {
    if (!mask) return;
    const gate = window.ChengjianClientGate;
    let banner = $("#qfTrialBanner", mask);
    if (!gate?.isLockedClient?.()) { banner?.remove(); return; }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "qfTrialBanner";
      banner.className = "qf-trial-banner";
      const summary = $("#qfSummary", mask);
      if (summary) summary.before(banner); else mask.prepend(banner);
    }
    if (gate.hasUsedTrialGenerate?.()) {
      banner.className = "qf-trial-banner is-used";
      banner.innerHTML = `<div><b>免费试用生成已体验完成</b><span>如需再次生成、预览打印或导出 Word，请联系专属客服解锁正式版。</span></div><button type="button" class="btn primary" data-qf-open-qr>联系客服解锁</button>`;
      banner.querySelector("[data-qf-open-qr]").onclick = () => gate.showServiceQrModal("generate_limit");
    } else {
      banner.className = "qf-trial-banner is-available";
      banner.innerHTML = `<div><b>免费试用机会（剩余 1 / 1 次）· 推荐使用批量生成</b><span>先完成顶部「企业资料分析」上传资料，再直接点击下方「开始生成」，一次体验整份报告 192 项自动撰写！</span></div>`;
    }
  }

  let refineAbortController = null;
  let refineRunning = false;
  let lastRefineSnapshot = null; // { reportId, scope, label, items: [{ id, prevContent }] }

  const REFINE_PRESETS = [
    ["结合资料库补全案例与奖项", "请充分结合客户资料库中的企业基础信息、代表案例与获得奖项，自然融入本披露项正文，避免空泛表述。"],
    ["补充具体措施与执行细节", "请进一步细化本披露项的管理制度、责任部门、执行流程、考核监督与闭环机制，增强专业度与落地感。"],
    ["精简去套话、更正式", "请删除空泛过渡句和重复套话，改为上市公司 ESG 报告风格的简洁、审慎、专业表述，保留所有真实数据与事实。"],
    ["突出企业亮点与合规实践", "请突出本企业在本议题下的实际亮点举措、合规管理成效与差异化优势，仅依据已有企业资料不编造数据。"],
    ["按最新资料库重新生成", "请以当前客户资料库及本项已填写资料为准，重新完整撰写本披露项正文。"],
  ];

  function moduleItemsOf(item) {
    if (!item) return [];
    return allItems().filter(row => row.l1 === item.l1 && row.l2 === item.l2);
  }

  function syncRefineTarget(mask) {
    if (!mask) return;
    const item = currentItem();
    if (!item) return;
    const modItems = moduleItemsOf(item);
    const titleEl = $("#qfRefineItemTitle", mask);
    const modEl = $("#qfRefineModLabel", mask);
    const modOptEl = $("#qfRefineModOptText", mask);
    if (titleEl) titleEl.textContent = `P${item.pageIndex} · ${item.item}`;
    if (modEl) modEl.textContent = `${item.l1} / ${item.l2}（共 ${modItems.length} 项）`;
    if (modOptEl) modOptEl.textContent = `完善当前模块「${item.l2}」全部 ${modItems.length} 项`;
    const scope = $("input[name=qf-refine-scope]:checked", mask)?.value || "item";
    const startBtn = $("#qfRefineStartBtn", mask);
    if (startBtn && !refineRunning) {
      startBtn.textContent = scope === "module" ? `精修当前模块（${modItems.length} 项）` : "精修当前披露项";
    }
  }

  function switchAssistantTab(mask, tabName) {
    if (!mask) return;
    const next = tabName === "refine" ? "refine" : "batch";
    mask.dataset.qfTab = next;
    mask.querySelectorAll("[data-qf-tab]").forEach(btn => {
      const active = btn.dataset.qfTab === next;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    const refinePane = $("#qfRefinePane", mask);
    const batchPane = $("#qfBatchPane", mask);
    if (refinePane) refinePane.hidden = next !== "refine";
    if (batchPane) batchPane.hidden = next !== "batch";
    if (next === "refine") syncRefineTarget(mask);
  }

  function renderRefineResult(mask, { tone = "success", title = "", detail = "", canUndo = false } = {}) {
    const box = $("#qfRefineResult", mask);
    if (!box) return;
    box.hidden = false;
    box.className = `qf-refine-result is-${tone}`;
    box.innerHTML = `<div class="qf-refine-result-copy"><b>${escape(title)}</b>${detail ? `<small>${escape(detail)}</small>` : ""}</div>${canUndo ? `<button type="button" class="btn sm ghost" id="qfRefineUndoBtn">撤销并恢复上一版</button>` : ""}`;
    const undoBtn = $("#qfRefineUndoBtn", box);
    if (undoBtn && lastRefineSnapshot) {
      undoBtn.onclick = async () => {
        undoBtn.disabled = true;
        undoBtn.textContent = "正在恢复…";
        try {
          let restored = 0;
          for (const snap of lastRefineSnapshot.items) {
            if (typeof window.chengjianRestoreItemContent === "function") {
              const ok = await window.chengjianRestoreItemContent(snap.id, snap.prevContent);
              if (ok) restored += 1;
            }
          }
          await Promise.resolve(window.chengjianRefreshCurrent?.()).catch(() => {});
          lastRefineSnapshot = null;
          renderRefineResult(mask, { tone: "info", title: `已恢复上一版内容（${restored} 项）`, detail: "原有正文已还原并保存。", canUndo: false });
          toast("已撤销本次 AI 精修并恢复上一版正文", "success");
        } catch (err) {
          toast(`恢复失败：${err.message}`, "error");
          undoBtn.disabled = false;
          undoBtn.textContent = "撤销并恢复上一版";
        }
      };
    }
  }

  async function runScopedRefine(mask) {
    if (refineRunning || mask.dataset.qfRunning) return toast("当前已有生成任务在运行，请稍候", "info");
    if (window.ChengjianClientGate?.isLockedClient?.() && window.ChengjianClientGate?.hasUsedTrialGenerate?.()) {
      window.ChengjianClientGate.showServiceQrModal("generate_limit");
      return;
    }
    const identityGate = $("#identityGate");
    if (identityGate && !identityGate.classList.contains("is-confirmed")) {
      return toast("请先在「客户资料库」或顶部「企业资料分析」上传并确认本企业资料后再生成", "info");
    }
    const active = currentItem();
    const report = reportId();
    if (!active || !report) return toast("请先选择报告与披露项", "error");

    const scope = $("input[name=qf-refine-scope]:checked", mask)?.value || "item";
    const userNote = ($("#qfRefineInstruction", mask)?.value || "").trim().slice(0, 2000);
    const targetItems = scope === "module" ? moduleItemsOf(active) : [active];
    if (!targetItems.length) return toast("当前模块暂无可精修的披露项", "error");

    const startBtn = $("#qfRefineStartBtn", mask);
    const stopBtn = $("#qfRefineStopBtn", mask);
    const progressEl = $("#qfRefineProgress", mask);
    refineRunning = true;
    refineAbortController = new AbortController();
    if (startBtn) { startBtn.disabled = true; startBtn.textContent = scope === "module" ? "模块精修中…" : "AI 精修中…"; }
    if (stopBtn) { stopBtn.hidden = false; stopBtn.disabled = false; stopBtn.textContent = "停止"; }
    if (progressEl) { progressEl.hidden = false; progressEl.textContent = `准备精修（共 ${targetItems.length} 项）…`; }

    const snapshotItems = [];
    const batchId = window.ChengjianHarnessTrace?.nextBatchId("refine") || `refine-${Date.now()}`;
    try {
      // 读取现有正文做撤销快照
      const existingRes = await request(`/api/filing/?reportId=${encodeURIComponent(report)}`, { signal: refineAbortController.signal });
      const existingMap = new Map((existingRes.data || []).map(r => [String(r.item_id), String(r.content || "")]));
      let updatedCount = 0;
      let skippedCount = 0;
      let preservedCount = 0;
      const errors = [];

      for (let i = 0; i < targetItems.length; i += 1) {
        if (refineAbortController.signal.aborted) break;
        const item = targetItems[i];
        const prevContent = String(item.id) === String(active.id)
          ? ($("#editor")?.value ?? existingMap.get(String(item.id)) ?? "")
          : (existingMap.get(String(item.id)) ?? "");
        if (progressEl) {
          progressEl.textContent = scope === "module"
            ? `正在精修 (${i + 1}/${targetItems.length})：P${item.pageIndex} ${item.item}`
            : `正在深度精修：P${item.pageIndex} ${item.item}…`;
        }
        const composedInstruction = [
          "请围绕当前披露项完善 ESG 报告正式正文，充分结合客户资料库（企业基本信息、案例简介、获得奖项及已上传文档）和本项已填写资料。",
          prevContent.trim() ? `当前已有正文供在此基础上优化完善（不超过800字摘录）：\n${prevContent.trim().slice(0, 800)}` : "当前披露项尚无正文，请直接生成高质量正式正文。",
          userNote ? `用户本次定向修改要求（务必重点落实）：${userNote}` : "请增强专业度、具体管理动作与本企业真实案例/事实贴合度，去掉空泛套话。",
          "严格依据已有企业事实与数据，不得虚构数值，不得出现同行企业名称、标准代码或“待补充/暂未”类占位词；每段首行缩进两个汉字。",
        ].join("\n\n");

        try {
          const clientRequestId = window.ChengjianHarnessTrace?.nextClientRequestId("refine-item") || `refine-${item.id}-${Date.now()}`;
          const generated = await request("/api/filing/generate", {
            method: "POST",
            signal: refineAbortController.signal,
            body: JSON.stringify({
              reportId: report,
              itemId: item.id,
              pageIndex: item.pageIndex,
              l1: item.l1,
              l2: item.l2,
              itemTitle: item.item,
              guidance: item.guidance,
              templates: item.templates,
              instruction: composedInstruction,
              referenceMode: "reference",
              mode: scope === "item" ? "deep" : "quick",
              generationProfile: scope === "item" ? "single_item_review" : "formal_quick_fill",
              applyMode: "overwrite",
              batchMode: scope === "module",
              clientRequestId,
              batchId,
            }),
          });
          if (window.ChengjianClientGate?.isLockedClient?.()) window.ChengjianClientGate.markTrialUsedLocal();
          if (generated.skipped) { skippedCount += 1; continue; }
          if (generated.outcome === "conflict_preserved" || generated.autoAdoptAllowed === false) {
            preservedCount += 1;
            continue;
          }
          if (!generated.draft?.id) { errors.push(`${item.item}：未返回可用草稿`); continue; }
          const adopted = await request(`/api/filing/${encodeURIComponent(item.id)}/drafts/${encodeURIComponent(generated.draft.id)}/adopt`, {
            method: "POST",
            signal: refineAbortController.signal,
            body: JSON.stringify({ reportId: report, applyMode: "overwrite", writeMode: "overwrite" }),
          });
          snapshotItems.push({ id: item.id, prevContent });
          updatedCount += 1;
          if (String(item.id) === String(currentItem()?.id) && $("#editor")) {
            const nextText = adopted.content || generated.draft.content || "";
            $("#editor").value = nextText;
            if ($("#wordCount")) $("#wordCount").textContent = `${nextText.length} 字`;
          }
        } catch (err) {
          if (err?.name === "AbortError") break;
          if (/免费试用生成次数已用完/.test(String(err?.message || ""))) {
            window.ChengjianClientGate?.markTrialUsedLocal?.();
            window.ChengjianClientGate?.showServiceQrModal?.("generate_limit");
            break;
          }
          errors.push(`P${item.pageIndex}：${err.message || "生成失败"}`);
        }
      }

      await Promise.resolve(window.chengjianRefreshCurrent?.()).catch(() => {});
      window.dispatchEvent(new Event("chengjian:filing-saved"));
      if (snapshotItems.length) {
        lastRefineSnapshot = { reportId: report, scope, label: scope === "module" ? active.l2 : active.item, items: snapshotItems };
      }
      const aborted = refineAbortController.signal.aborted;
      const summary = [
        `已更新 ${updatedCount} 项`,
        skippedCount ? `跳过 ${skippedCount} 项（缺定量数据）` : "",
        preservedCount ? `保留原稿 ${preservedCount} 项` : "",
        errors.length ? `失败 ${errors.length} 项` : "",
      ].filter(Boolean).join(" · ");
      renderRefineResult(mask, {
        tone: updatedCount > 0 ? "success" : (errors.length ? "error" : "info"),
        title: aborted ? "已停止精修" : (updatedCount > 0 ? "AI 精修已完成并自动保存" : "本次未改写正文"),
        detail: errors.length ? `${summary}（${errors[0]}）` : summary,
        canUndo: snapshotItems.length > 0,
      });
      if (updatedCount > 0) {
        focusFilingBody();
        toast(`AI 精修完成：${summary}`, "success");
      } else if (errors.length) {
        toast(errors[0], "error");
      } else {
        toast(summary || "当前项未产生新改写", "info");
      }
    } catch (err) {
      if (err?.name !== "AbortError") {
        renderRefineResult(mask, { tone: "error", title: "精修未能完成", detail: err.message || "请求异常", canUndo: snapshotItems.length > 0 });
        toast(`精修失败：${err.message}`, "error");
      }
    } finally {
      refineRunning = false;
      refineAbortController = null;
      if (stopBtn) stopBtn.hidden = true;
      if (progressEl) progressEl.hidden = true;
      if (startBtn) startBtn.disabled = false;
      syncRefineTarget(mask);
    }
  }

  function openQuickFillDialog() {
    const mask = $("#assistantQuickPanel"); if (!mask) return;
    if (mask.dataset.ready !== "1") {
      const totalItems = allItems().length;
      const active = currentItem();
      const modCount = moduleItemsOf(active).length || 1;
      mask.dataset.ready = "1";
      mask.dataset.qfTab = "batch";
      mask.classList.add("assistant-quick-panel-ready");
      mask.innerHTML = [
        '<div class="assistant-quick-header"><div><span class="eyebrow">AI WORKBENCH</span><h3>AI 填报与精修</h3><p>支持单模块定向精修，或整份报告一键批量填报。</p></div><button class="btn ghost qf-collapse-button" type="button" data-qf-collapse aria-expanded="true">收起</button></div>',
        '<div class="qf-mode-tabs" role="tablist"><button type="button" class="qf-mode-tab" data-qf-tab="refine" role="tab" aria-selected="false">精修当前项/模块</button><button type="button" class="qf-mode-tab is-active" data-qf-tab="batch" role="tab" aria-selected="true">批量一键生成</button></div>',
        '<div class="ai-disclaimer-bar" role="note" aria-label="AI 免责声明"><b>AI 免责声明</b><span>以下生成与精修内容由人工智能辅助产出，仅供参考与起草提效，不构成专业 ESG 鉴证、审计或法律意见；对外披露前请务必人工核验全部事实、数据与合规口径。</span></div>',
        '<div class="qf-refine-pane" id="qfRefinePane" hidden>',
        `  <div class="qf-refine-target"><span class="qf-refine-badge">当前定位</span><b id="qfRefineItemTitle">${escape(active ? `P${active.pageIndex} · ${active.item}` : "当前披露项")}</b><small id="qfRefineModLabel">${escape(active ? `${active.l1} / ${active.l2}（共 ${modCount} 项）` : "")}</small></div>`,
        `  <div class="qf-refine-scope"><label><input type="radio" name="qf-refine-scope" value="item" checked><span><b>仅完善当前披露项</b><small>深度精修并保留一键撤销</small></span></label><label><input type="radio" name="qf-refine-scope" value="module"><span><b id="qfRefineModOptText">完善当前模块「${escape(active?.l2 || "")}」全部 ${modCount} 项</b><small>仅重跑本模块，不影响其他章节</small></span></label></div>`,
        '  <div class="qf-refine-presets"><span class="qf-refine-label">常用优化方向（点击填入）</span><div class="qf-preset-chips">' + REFINE_PRESETS.map(([label, prompt]) => `<button type="button" class="qf-preset-chip" data-refine-preset="${escape(prompt)}">${escape(label)}</button>`).join("") + '</div></div>',
        '  <div class="qf-refine-input"><label for="qfRefineInstruction">定向修改指令（选填）</label><textarea id="qfRefineInstruction" rows="3" placeholder="例如：把资料库里的代表案例和获奖情况写进去，补充管理流程细节，去掉空泛套话…"></textarea></div>',
        '  <div class="qf-refine-progress" id="qfRefineProgress" hidden></div>',
        '  <div class="qf-refine-result" id="qfRefineResult" hidden></div>',
        '  <div class="qf-refine-actions"><button type="button" class="btn primary" id="qfRefineStartBtn">精修当前披露项</button><button type="button" class="btn ghost" id="qfRefineStopBtn" hidden>停止</button></div>',
        '</div>',
        '<div class="qf-batch-pane" id="qfBatchPane">',
        `  <div class="qf-summary" id="qfSummary"><b>正在读取当前报告…</b></div>`,
        `  <section class="qf-primary-action"><div><span class="qf-primary-kicker">正式填报${window.ChengjianClientGate?.isLockedClient?.() && !window.ChengjianClientGate?.hasUsedTrialGenerate?.() ? " · 推荐试用" : ""}</span><b>生成全部披露项</b><small>共 ${totalItems} 项；自动调用客户资料库与已上传文件，完成一项即保存一项。</small></div></section>`,
        '  <section class="qf-profile"><div><b>补充说明（可选）</b><small>客户资料库已自动关联，这里只补充本次报告的业务场景或重点口径。</small></div><textarea id="qfProfile" rows="3" placeholder="例如：报告期内主要服务对象、重点经营场景或希望体现的数据口径。">' + escape(savedQuickProfile()) + '</textarea></section>',
        '  <div class="qf-options"><div class="qf-overwrite-row"><div class="qf-option-copy"><b>已有正文</b><span>快速填报默认覆盖，生成结果直接写入当前报告。</span></div><div class="qf-choice-row"><label><input type="radio" name="qf-overwrite" value="overwrite" checked>覆盖</label></div></div><div class="qf-asset-copy"><b>附属内容</b><span>表格默认开启，流程图按需开启。</span></div><div class="qf-asset-row"><label><input type="checkbox" id="qfTable" checked>表格</label><label><input type="checkbox" id="qfFlow">流程图</label></div></div>',
        '  <div class="qf-progress hidden" id="qfProgress"><div class="qf-progress-head"><div class="qf-progress-label">准备开始…</div><button class="btn qf-stop" type="button" id="qfStopButton" disabled>停止</button></div><div class="qf-progress-track"><i></i></div><div class="qf-progress-log"></div></div>',
        '  <footer><button class="btn primary" type="button" id="qfStartButton" data-qf-one-click>开始生成</button></footer>',
        '</div>',
      ].join("");
      syncTrialBanner(mask);
      window.addEventListener("chengjian:profile-updated", () => syncTrialBanner(mask));
      $("[data-qf-collapse]", mask).onclick = () => setQuickFillCollapsed(mask, true);
      mask.querySelectorAll("[data-qf-tab]").forEach(btn => btn.onclick = () => switchAssistantTab(mask, btn.dataset.qfTab));
      mask.querySelectorAll("input[name=qf-refine-scope]").forEach(r => r.onchange = () => syncRefineTarget(mask));
      mask.querySelectorAll("[data-refine-preset]").forEach(chip => chip.onclick = () => {
        const ta = $("#qfRefineInstruction", mask);
        if (!ta) return;
        const val = chip.dataset.refinePreset || "";
        ta.value = ta.value.trim() && !ta.value.includes(val) ? `${ta.value.trim()}\n${val}` : val;
        ta.focus();
      });
      $("#qfRefineStartBtn", mask).onclick = () => runScopedRefine(mask);
      $("#qfRefineStopBtn", mask).onclick = () => {
        if (refineAbortController) refineAbortController.abort();
      };
      $("#qfStartButton", mask).onclick = () => runQuickFillOneClick(mask);
      request(`/api/filing/?reportId=${encodeURIComponent(reportId())}`).then(result => { mask._existing = new Map((result.data || []).map(row => [String(row.item_id), row])); updateQuickSummary(mask, mask._existing); }).catch(() => updateQuickSummary(mask));
    }
    syncRefineTarget(mask);
    if (mask.dataset.ready === "1") { setQuickFillCollapsed(mask, mask.dataset.qfCollapsed === "1"); return; }
    const active = currentItem(), bounds = pageBounds(active), groups = groupedItems(), totalItems = allItems().length; mask.dataset.ready = "1"; mask.classList.add("assistant-quick-panel-ready");
    const tree = Object.entries(groups).map(([chapter, list]) => `<details class="qf-group" ${chapter === active?.l1 ? "open" : ""}><summary><label><input type="checkbox" data-qf-group="${escape(chapter)}"><span>${escape(chapter)}</span></label><em>${list.length} 项</em></summary><div class="qf-group-items">${list.map(item => `<label class="qf-item" data-qf-label="${escape(`${item.l1} ${item.l2} ${item.item}`.toLowerCase())}"><input type="checkbox" data-qf-item value="${escape(item.id)}" ${String(item.id) === String(active?.id) ? "checked" : ""}><span><b>P${escape(item.pageIndex)}</b>${escape(item.item)}</span></label>`).join("")}</div></details>`).join("");
    mask.innerHTML = [
      `<div class="assistant-quick-header"><div><span class="eyebrow">BATCH GENERATION</span><h3>一键生成工作台</h3><p>10项一组、每组6项并行调用轻量模型；每项独立分析，完成后写入当前报告。</p></div><button class="btn ghost qf-collapse-button" type="button" data-qf-collapse aria-expanded="true">收起</button></div>`,
      `<div class="qf-summary" id="qfSummary"><b>正在读取当前报告…</b></div>`,
      `<section class="qf-primary-action"><div><span class="qf-primary-kicker">推荐操作</span><b>一键生成本报告</b><small>自动处理 ${totalItems} 项，按10项一组并行调用轻量模型；已有正文默认覆盖。</small></div><button type="button" class="btn primary" data-qf-one-click data-qf-mode="all">一键生成</button></section>`,
      `<details class="qf-advanced"><summary><span><b>更多设置</b><small>企业简档、填报范围、表格和流程图</small></span><em>按需展开</em></summary><div class="qf-advanced-body">`,
      `<section class="qf-profile"><div><b>生成补充说明（可选）</b><small>企业主资料会自动作为生成依据；这里仅补充报告期内的业务场景或重点口径，不替代企业资料。</small></div><textarea id="qfProfile" rows="3" placeholder="例如：报告期内主要服务对象、重点经营场景或本次希望优先体现的数据口径。">${escape(savedQuickProfile())}</textarea><span class="qf-profile-hint">补充越具体，生成结果越贴近当前企业。</span></section>`,
      `<div class="qf-methods"><label class="qf-method qf-method-all active"><input type="radio" name="qf-method" value="all" checked><span><b>整本未填写项</b><small>最省事，已填写正文自动跳过</small></span></label><label class="qf-method"><input type="radio" name="qf-method" value="page"><span><b>按页码范围</b><small>适合只处理一个章节</small></span></label><label class="qf-method"><input type="radio" name="qf-method" value="items"><span><b>按披露项选择</b><small>从目录树勾选指定项</small></span></label></div>`,
      `<div class="qf-panel hidden" id="qfPagePanel"><div class="qf-range"><label>从第 <input id="qfStart" type="number" min="1" value="${bounds.start}"> 页</label><span>至</span><label>第 <input id="qfEnd" type="number" min="1" value="${bounds.end}"> 页</label></div><p class="qf-hint">只处理当前章节范围内的披露项。</p></div>`,
      `<div class="qf-panel hidden" id="qfItemsPanel"><div class="qf-tree-toolbar"><input id="qfSearch" placeholder="搜索披露项或章节…"><button class="btn" type="button" data-qf-current>当前章节全选</button></div><div class="qf-tree">${tree}</div></div>`,
      `<div class="qf-panel" id="qfAllPanel"><p class="qf-all-hint">将按当前顺序分成每组最多10项、每组6项并行调用轻量模型处理全部 <b>${totalItems}</b> 项；已有正文默认覆盖，单项失败不会阻塞其他项。</p></div>`,
      `<div class="qf-options"><div class="qf-overwrite-row"><div class="qf-option-copy"><b>已有正文</b><span>默认覆盖；如需保留原文可手动选择跳过</span></div><div class="qf-choice-row"><label><input type="radio" name="qf-overwrite" value="skip">跳过</label><label><input type="radio" name="qf-overwrite" value="overwrite" checked>覆盖</label></div></div><div class="qf-asset-copy"><b>附属内容</b><span>表格默认开启，流程图按需开启</span></div><div class="qf-asset-row"><label><input type="checkbox" id="qfTable" checked>表格</label><label><input type="checkbox" id="qfFlow">流程图</label></div></div>`,
      `</div></details>`,
      `<div class="qf-progress hidden" id="qfProgress"><div class="qf-progress-head"><div class="qf-progress-label">准备开始…</div><button class="btn qf-stop" type="button" id="qfStopButton" disabled>停止</button></div><div class="qf-progress-track"><i></i></div><div class="qf-progress-log"></div></div>`,
      `<footer><button class="btn primary" type="button" id="qfStartButton">开始生成</button></footer>`,
    ].join("");
    $("[data-qf-collapse]", mask).onclick = () => setQuickFillCollapsed(mask, true);
    const refreshMethod = () => { const method = $("input[name=qf-method]:checked", mask)?.value; $("#qfPagePanel", mask).classList.toggle("hidden", method !== "page"); $("#qfItemsPanel", mask).classList.toggle("hidden", method !== "items"); $("#qfAllPanel", mask).classList.toggle("hidden", method !== "all"); mask.querySelectorAll(".qf-method").forEach(node => node.classList.toggle("active", $("input", node).checked)); updateQuickSummary(mask, mask._existing || new Map()); };
    mask.querySelectorAll("input[name=qf-method], #qfStart, #qfEnd").forEach(node => node.addEventListener("change", refreshMethod));
    mask.querySelectorAll("[data-qf-group]").forEach(node => node.addEventListener("click", event => { event.stopPropagation(); const group = node.closest(".qf-group"); group?.querySelectorAll("[data-qf-item]").forEach(item => item.checked = node.checked); updateQuickSummary(mask, mask._existing || new Map()); }));
    mask.querySelectorAll("[data-qf-item]").forEach(node => node.addEventListener("change", () => updateQuickSummary(mask, mask._existing || new Map())));
    $("[data-qf-current]", mask).onclick = () => { mask.querySelectorAll("[data-qf-item]").forEach(node => { const item = items().find(row => String(row.id) === node.value); node.checked = item?.l1 === active?.l1; }); updateQuickSummary(mask, mask._existing || new Map()); };
    $("#qfSearch", mask).oninput = event => { const query = event.target.value.trim().toLowerCase(); mask.querySelectorAll(".qf-item").forEach(node => node.hidden = query && !node.dataset.qfLabel.includes(query)); };
    request(`/api/filing/?reportId=${encodeURIComponent(reportId())}`).then(result => { mask._existing = new Map((result.data || []).map(row => [String(row.item_id), row])); updateQuickSummary(mask, mask._existing); }).catch(() => updateQuickSummary(mask));
    $("#qfStartButton", mask).onclick = () => runQuickFill(mask);
    $("[data-qf-one-click]", mask).onclick = () => runQuickFillOneClick(mask);
    refreshMethod();
  }

  function updateProgress(mask, done, total, label, log = "", tone = "", item = null) {
    const progress = $("#qfProgress", mask); progress.classList.remove("hidden"); $(".qf-progress-label", progress).textContent = label; $(".qf-progress-track i", progress).style.width = `${Math.round(done / Math.max(total, 1) * 100)}%`;
    if (log) {
      const entry = document.createElement("div"); if (tone) entry.className = `qf-log-${tone}`;
      if (tone === "error" && item?.id) {
        const link = document.createElement("button"); link.type = "button"; link.className = "qf-log-link"; link.textContent = log; link.title = "点击查看对应披露项"; link.onclick = () => jumpToQuickItem(item.id); entry.append(link);
      } else entry.textContent = log;
      $(".qf-progress-log", progress)?.append(entry);
    }
    const logBox = $(".qf-progress-log", progress); if (logBox) logBox.scrollTop = logBox.scrollHeight;
  }
  function showQuickProgress(mask) {
    const progress = $("#qfProgress", mask); if (!progress) return;
    progress.classList.remove("hidden");
    mask.scrollTop = Math.max(0, mask.scrollTop + progress.getBoundingClientRect().top - mask.getBoundingClientRect().top - 12);
    $("#qfStopButton", mask)?.focus({ preventScroll: true });
  }
  function splitGenerationBatches(source, size = GENERATION_BATCH_SIZE) {
    const batches = [];
    for (let index = 0; index < source.length; index += size) batches.push(source.slice(index, index + size));
    return batches;
  }
  async function runGenerationWorkers(source, worker, onSettled, concurrency = GENERATION_CONCURRENCY, runId = quickFillRunId) {
    const results = new Array(source.length);
    let cursor = 0;
    const consume = async () => {
      while (quickFillActive(runId)) {
        const index = cursor++;
        if (index >= source.length) return;
        try {
          results[index] = { index, item: source[index], status: "fulfilled", value: await worker(source[index], index) };
        } catch (error) {
          results[index] = { index, item: source[index], status: "rejected", reason: error };
          if (error?.name === "AbortError") quickFillStopRequested = true;
        }
        onSettled?.(results[index], index, source.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, source.length) }, consume));
    return { results: results.filter(Boolean), stopped: quickFillStopRequested };
  }
  function stopQuickFill(mask) {
    if (!mask?.dataset.qfRunning) return;
    quickFillStopRequested = true;
    quickFillRunId += 1;
    mask.dataset.qfStopped = "1";
    if (quickFillBatchId) {
      window.ChengjianHarnessTrace?.cancelServerRun({ reportId: reportId(), batchId: quickFillBatchId });
    }
    quickFillAbortController?.abort();
    const button = $("#qfStopButton", mask);
    if (button) { button.disabled = true; button.textContent = "已停止"; }
    $(".qf-progress-label", mask).textContent = "快速填写已停止";
    const log = $(".qf-progress-log", mask);
    if (log) { const entry = document.createElement("div"); entry.className = "qf-log-warning"; entry.textContent = "已停止新请求和逐字显示；已经保存的披露项会保留。"; log.append(entry); log.scrollTop = log.scrollHeight; }
    toast("已停止生成，已保存的内容会保留。", "info");
  }

  function tableEntriesOf(table) { return Array.isArray(table?.tables) && table.tables.length ? table.tables : [table]; }
  function rowsOf(table) { return tableEntriesOf(table).flatMap(entry => Array.isArray(entry) ? entry : entry?.rows || []); }
  function parseTableRowsFromText(rawSource) {
    const markers = [...String(rawSource || "").matchAll(/表格名称\s*\d+\s*\/\s*\d+/gu)];
    const source = markers.length ? String(rawSource).slice(markers.at(-1).index + markers.at(-1)[0].length) : String(rawSource || "");
    const normalized = source.replace(/\s+/gu, " ").replace(/(?:定量披露项|披露项)\s*(?:单位)?\s*(?:年份\d*)?/gu, " ").trim();
    const units = "(?<=\\s)(?:吨二氧化碳当量|吨标煤\\s*\/\\s*产量\\s*单位|吨标煤\\s*\/\\s*产量|吨\\s*\/\\s*(?:万元|产量单位|单产量)|兆瓦时|立方米|吨标煤|万元|人次|小时|千克|升|吨|人|次|项|%|（能源单位）)(?=\\s|$)";
    const headers = ["大气污染物", "水污染物", "土壤污染物", "能源使用的基本情况", "清洁能源使用情况", "其中：按废弃物类型分类", "其中：按能源类型分类", "其中：按范围分类", "其中：按业务单位或设施划分", "其中，按国家或地区划分", "其中：按国家或地区划分", "其中：按来源类型划分", "其中：按照不同减排措施划分"];
    const cleanMetric = value => {
      let metric = String(value || "").replace(/[；;，,]+/gu, " ").replace(/\s+/gu, " ").trim();
      let changed = true;
      while (changed) {
        changed = false;
        for (const header of ["定量披露项", "披露项", "单位", "年份", "年份1", ...headers]) {
          if (metric.startsWith(header)) { metric = metric.slice(header.length).trim(); changed = true; }
        }
      }
      return metric.replace(/^（[^）]{0,100}）\s*/u, "").replace(/^[:：\-]+\s*/u, "").trim();
    };
    const rows = []; const matcher = new RegExp(units, "gu"); let cursor = 0; let match;
    while ((match = matcher.exec(normalized)) && rows.length < 80) {
      const metric = cleanMetric(normalized.slice(cursor, match.index));
      const unit = match[0].replace(/\s+/gu, "");
      if (metric && !/^(单位|年份|定量|定量披露项)$/u.test(metric)) rows.push({ metric, value: "", unit, series: "", note: "" });
      cursor = matcher.lastIndex;
    }
    return rows;
  }

  function tableRowsFromItem(item) {
    const direct = Array.isArray(item?.tableTemplate) ? item.tableTemplate.filter(row => Object.values(row || {}).some(value => String(value || "").trim())) : [];
    if (direct.length) return direct;
    const template = (item?.templates || []).find(row => row.source === "咨询顾问推荐表格模板");
    if (!template || /(?:暂无|无预设).*表格/u.test(`${template.text || ""}${template.note || ""}`)) return [];
    const structured = (template.tables || []).flatMap(table => (table.rows || []).map(row => ({ metric: row.metric || row.indicator || row.name || row["指标"] || row["指标名称"] || "", value: row.value || row["数值"] || "", unit: row.unit || row["单位"] || "", series: row.series || row["系列"] || "", note: row.note || row["备注"] || row["口径"] || "" }))).filter(row => Object.values(row).some(value => String(value || "").trim()));
    if (structured.length) return structured;
    const parsed = parseTableRowsFromText(/表格名称\s*\d+\s*\/\s*\d+/u.test(item.guidance || "") ? item.guidance : template.text || "");
    if (parsed.length) return parsed;
    const source = /表格名称\s*\d+\s*\/\s*\d+/u.test(item.guidance || "") ? item.guidance : template.text || "";
    const normalized = source.replace(/表格名称\s*\d+\s*\/\s*\d+/gu, "").replace(/定量披露项\s*单位\s*年份/gu, "").trim();
    const units = "吨二氧化碳当量|兆瓦时|立方米|吨标煤|万元|人次|小时|千克|吨|人|次|项|%";
    const rows = []; const matcher = new RegExp(`(.{2,}?)\\s+(${units})(?=\\s|$)`, "gu"); let match;
    while ((match = matcher.exec(normalized)) && rows.length < 40) { const metric = match[1].replace(/(其中：按[^\s]+分类|披露项)$/gu, "").trim(); if (metric && !/^(单位|年份|定量|定量披露项)$/u.test(metric)) rows.push({ metric, value: "", unit: match[2], series: "" }); }
    if (rows.length) return rows;
    return (template.text || "").replace(/表格名称\s*\d+\s*\/\s*\d+/gu, "").split(/\s+/u).map(value => value.trim()).filter(value => value.length >= 2 && value.length <= 80 && !/^(单位|年份|定量披露项)$/u.test(value)).slice(0, 40).map(metric => ({ metric, value: "", unit: "", series: "" }));
  }
  async function createQuickAssets(item, report, mask, counts, reminders) {
    const context = await request(`/api/filing/reports/${encodeURIComponent(report)}/items/${encodeURIComponent(item.id)}/context`);
    const rows = rowsOf(context.table);
    const common = { reportId: report, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2 };
    if ($("#qfTable", mask)?.checked) {
      const sourceRows = tableRowsFromItem(item).length ? tableRowsFromItem(item) : rows;
      const templateRows = sourceRows.map(row => ({ metric: row.metric || "", value: row.value || "", unit: row.unit || "", series: row.series || "", note: row.note || "" })).filter(row => row.metric || row.value || row.unit || row.series || row.note);
      const rowsHaveData = rows.some(row => Object.entries(row || {}).some(([key, cell]) => !["metric", "indicator", "name"].includes(key) && String(cell || "").trim()));
      if (rowsHaveData) { counts.tables += 1; reminders.push(`${item.item}数据表已自动创建并填写`); }
      else if (templateRows.length) {
        await request(`/api/filing/reports/${encodeURIComponent(report)}/items/${encodeURIComponent(item.id)}/context`, { method: "PUT", body: JSON.stringify({ table: { columns: [{ key: "metric", label: "指标 / 披露项" }, { key: "value", label: "报告期数值 / 描述" }, { key: "unit", label: "单位" }, { key: "series", label: "统计期间 / 系列" }, { key: "note", label: "数据口径 / 备注" }], rows: templateRows } }) });
        counts.tables += 1; reminders.push(`${item.item}已生成表格结构，数值需核实`);
      } else if (rows.length) reminders.push(`${item.item}已有空表结构，已保留现有结构`);
      else reminders.push(`${item.item}暂无可用数据表结构，请手动补充表格`);
    }
    if ($("#qfFlow", mask)?.checked) {
      const result = await post("/api/filing/generate-flowchart", { ...common, mode: "quick", flowTheme: "jade", flowLayout: "horizontal" });
      counts.assets += 1;
    }
  }
  async function runQuickFill(mask) {
    if (mask.dataset.qfRunning) return;
    if (window.ChengjianClientGate?.isLockedClient?.() && window.ChengjianClientGate?.hasUsedTrialGenerate?.()) {
      window.ChengjianClientGate.showServiceQrModal("generate_limit");
      return;
    }
    const identityGate = $("#identityGate");
    if (identityGate && !identityGate.classList.contains("is-confirmed")) return toast("请先上传并确认本企业资料，确认主体后才能批量生成", "info");
    const selected = selectionFrom(mask); if (!selected.length) return toast("请至少选择一个披露项或有效页码范围", "error");
    const report = reportId(), overwrite = $("input[name=qf-overwrite]:checked", mask)?.value === "overwrite", start = $("#qfStartButton", mask);
    const oneClick = $("[data-qf-one-click]", mask), stopButton = $("#qfStopButton", mask), controls = [start, oneClick].filter(Boolean);
    const profile = $("#qfProfile", mask)?.value.trim().slice(0, 3000) || defaultQuickProfile();
    const profileKey = quickProfileStorageKey(); if (profileKey) localStorage.setItem(profileKey, profile);
    const sharedInstruction = `逐项生成完整的正式填报正文，不要写模板化套话，也不要把披露项改写成资料缺失说明。当前报告的企业主体、行业、业务活动和组织边界只能以已确认的企业资料为准。${profile ? `用户补充要求（只作写作提示，不得覆盖企业资料）：${profile}。` : ""}每一项都要结合本企业业务场景写出责任角色、执行流程、控制动作、记录与复核、管理用途；事件类项目写识别、分级、上报、处置、整改和复盘。必须依赖定量数据的披露项只有在企业资料、填报输入或数据表已经提供数值和单位时才生成，并将这些企业数据写入正文或紧凑统计表；没有企业数据时由系统直接跳过，不生成替代性管理话术，也不写入最终报告。不得虚构数字，不得使用“暂未、尚未、待补充、待核实、正在完善”替代作答，不得出现同行企业名称、标准名称、来源码、训练过程或生成说明。正文不设硬字数上限，但应避免重复；正文段落之间不留空行，每段首行缩进两个汉字。`;
    quickFillStopRequested = false;
    const runId = ++quickFillRunId;
    const batchId = window.ChengjianHarnessTrace?.nextBatchId("qf") || `qf-${Date.now()}-${runId}`;
    quickFillBatchId = batchId;
    quickFillAbortController = new AbortController();
    mask.dataset.qfRunning = "1";
    mask.dataset.qfStopped = "";
    mask.classList.add("qf-progress-focus");
    if (stopButton) { stopButton.disabled = false; stopButton.textContent = "停止"; stopButton.onclick = () => stopQuickFill(mask); }
    controls.forEach(button => { button.disabled = true; }); mask.querySelectorAll("[data-qf-close]").forEach(button => button.disabled = true);
    const progress = $("#qfProgress", mask); if (progress) $(".qf-progress-log", progress).innerHTML = "";
    updateProgress(mask, 0, selected.length, "准备生成…", "正在读取当前报告，开始后逐项保存。", "info");
    showQuickProgress(mask);
    const counts = { written: 0, skipped: 0, failed: 0, assets: 0, tables: 0, reminders: 0 };
    const reminders = [];
    const quickRevealTasks = [];
    quickRevealQueue = Promise.resolve();
    try {
      const filing = await request(`/api/filing/?reportId=${encodeURIComponent(report)}`), existing = new Map((filing.data || []).map(row => [String(row.item_id), row]));
      requireQuickFillActive(runId);
      const todo = [], writtenItems = [];
      let settledCount = 0;
      selected.forEach(item => {
        const old = existing.get(String(item.id));
        if (!overwrite && old?.content?.trim()) {
          counts.skipped += 1; settledCount += 1;
          updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `跳过：P${item.pageIndex} ${item.item}（已有正文）`);
        } else todo.push(item);
      });
      const batches = splitGenerationBatches(todo);
      for (let batchIndex = 0; batchIndex < batches.length && quickFillActive(runId); batchIndex += 1) {
        const batch = batches[batchIndex];
        updateProgress(mask, settledCount, selected.length, `第 ${batchIndex + 1} / ${batches.length} 组生成中…`, `本组 ${batch.length} 项同时生成，完成后自动保存到当前报告。`);
        await runGenerationWorkers(batch, async item => {
           const clientRequestId = window.ChengjianHarnessTrace?.nextClientRequestId("qf-item") || `qf-item-${item.id}-${Date.now()}`;
           let generated;
           try {
             generated = await post("/api/filing/generate", { reportId: report, itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, templates: item.templates, instruction: sharedInstruction, referenceMode: "reference", mode: "quick", generationProfile: "formal_quick_fill", applyMode: "overwrite", batchMode: true, clientRequestId, batchId });
           } catch (err) {
             if (err?.code === "CLIENT_UNLOCK_REQUIRED" || /免费试用生成次数已用完/.test(String(err?.message || ""))) {
               window.ChengjianClientGate?.markTrialUsedLocal?.();
               quickFillStopRequested = true;
               quickFillAbortController?.abort();
               window.ChengjianClientGate?.showServiceQrModal?.("generate_limit");
             }
             throw err;
           }
           if (window.ChengjianClientGate?.isLockedClient?.()) window.ChengjianClientGate.markTrialUsedLocal();
           requireQuickFillActive(runId);
           if (generated.skipped) return { item, skipped: true, skipReason: generated.skip?.message || "缺少必须的企业数据" };
           if (window.ChengjianHarnessTrace?.isStopped({ batchId, clientRequestId })) {
             const aborted = new Error("快速填写已停止，忽略迟到响应");
             aborted.name = "AbortError";
             throw aborted;
           }
           if (generated.outcome === "conflict_preserved" || generated.autoAdoptAllowed === false) {
             return { item, conflictPreserved: true, conflictReason: generated.unresolvedReason?.summary || "存在未解决的数据冲突或确定性校验未通过，已保留原正文。" };
           }
           const generatedText = generated.draft?.content || "";
          if (!generated.timing?.demoMock && (generated.timing?.fallbackApplied || ["fast-local-fallback", "chengjian-template", "local"].includes(String(generated.draft?.providerId || "")))) {
            throw new Error("正式快速填报未获得外部模型结果，已停止写入，避免把本地回退稿写入报告");
          }
          const validationStatus = String(generated.draft?.validationStatus || "").toLowerCase();
          if (["failed", "pending"].includes(validationStatus)) throw new Error("生成内容无法使用，请重新生成此项");
          if (window.ChengjianHarnessTrace && !window.ChengjianHarnessTrace.canAutoAdoptGeneratedResult(generated, { batchId, clientRequestId })) {
            const aborted = new Error("快速填写已停止或禁止自动采纳");
            aborted.name = "AbortError";
            throw aborted;
          }
          const qualityWarning = false;
          const needsReview = false;
          const adopted = await post(`/api/filing/${encodeURIComponent(item.id)}/drafts/${encodeURIComponent(generated.draft.id)}/adopt`, { reportId: report, applyMode: "overwrite", writeMode: "overwrite" });
          if (adopted.reviewStatus !== "draft") throw new Error("快速填报未能保存为草稿，请检查当前项状态");
          return { item, content: adopted.content || generatedText, needsReview, qualityWarning };
        }, row => {
          if (!quickFillActive(runId)) {
            if (row.status === "fulfilled" && !row.value.skipped && !row.value.conflictPreserved) { counts.written += 1; settledCount += 1; }
            return;
          }
          if (row.status === "fulfilled" && row.value.skipped) {
            counts.skipped += 1; settledCount += 1;
            updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `跳过：P${row.value.item.pageIndex} ${row.value.item.item}（未提供本项必须的企业数据）`, "warning", row.value.item);
          } else if (row.status === "fulfilled" && row.value.conflictPreserved) {
            counts.reminders += 1; settledCount += 1;
            reminders.push(`${row.value.item.item}：${row.value.conflictReason}`);
            updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `保留原正文：P${row.value.item.pageIndex} ${row.value.item.item}（${row.value.conflictReason}）`, "warning", row.value.item);
          } else if (row.status === "fulfilled") {
            quickRevealTasks.push(queueQuickReveal(row.value.item, row.value.content, runId).catch(error => {
              if (quickFillActive(runId)) updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `已写入但无法自动打开：${error.message}`, "error", row.value.item);
            }));
            counts.written += 1; writtenItems.push(row.value.item); settledCount += 1;
            if (row.value.needsReview) { counts.reminders += 1; reminders.push(`${row.value.item.item}正文已填入${row.value.qualityWarning ? "，质量检查提示请人工看一眼" : "，请人工核实数据口径"}`); }
            updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `已保存并定位：P${row.value.item.pageIndex} ${row.value.item.item}${row.value.qualityWarning ? "（质量检查提示，已照常保存）" : row.value.needsReview ? "（需核实数据口径）" : ""}`, row.value.needsReview ? "warning" : "");
          } else if (row.reason?.name !== "AbortError") {
            counts.failed += 1; settledCount += 1;
            updateProgress(mask, settledCount, selected.length, `已处理 ${settledCount} / ${selected.length}`, `失败：${row.item.item} · ${row.reason?.message || "请求失败"}`, "error", row.item);
          }
        });
        await Promise.all(quickRevealTasks.splice(0));
      }
      if (quickFillActive(runId) && writtenItems.length && ($("#qfFlow", mask)?.checked || $("#qfTable", mask)?.checked)) {
        updateProgress(mask, selected.length, selected.length, "正文已完成，正在整理附属内容…", `正文已写入 ${writtenItems.length} 项；表格和流程图在后台分组处理。`);
        await runGenerationWorkers(writtenItems, async item => {
          const before = reminders.length;
          try { await createQuickAssets(item, report, mask, counts, reminders); }
          catch (assetError) { if (assetError?.name !== "AbortError") reminders.push(`${item.item}附属内容未完成：${assetError.message}`); }
          return { item, newReminders: reminders.slice(before) };
        }, row => {
          if (quickFillActive(runId) && row.status === "fulfilled") row.value.newReminders.forEach(reminder => { counts.reminders += 1; const tone = /暂无可用数据表结构|失败|未完成|手动补充/u.test(reminder) ? "error" : "warning"; updateProgress(mask, selected.length, selected.length, "正在整理附属内容…", `提示：${reminder}`, tone, row.value.item); });
        }, 3, runId);
      }
      updateProgress(mask, quickFillStopRequested ? settledCount : selected.length, selected.length, quickFillStopRequested ? "快速填写已停止" : "本次快速填写完成", `${quickFillStopRequested ? "已停止；" : ""}已保存 ${counts.written} 项 · 跳过 ${counts.skipped} 项 · 失败 ${counts.failed} 项 · 表格 ${counts.tables} 项 · 流程图 ${counts.assets} 项 · 提醒 ${counts.reminders} 条`);
      $("#qfStartButton", mask).textContent = "继续选择其他项"; $("#qfStartButton", mask).disabled = false; $("#qfStartButton", mask).onclick = () => continueQuickSelection(mask); mask.querySelectorAll("[data-qf-close]").forEach(button => button.disabled = false);
      if (oneClick) { oneClick.textContent = "继续快速填报"; oneClick.disabled = false; oneClick.onclick = () => continueQuickSelection(mask); }
      mask.dataset.qfRunning = "";
      if (stopButton) { stopButton.disabled = true; stopButton.textContent = quickFillStopRequested ? "已停止" : "已完成"; }
      if (!quickFillStopRequested) focusFilingBody();
      setTimeout(() => Promise.resolve().then(() => window.chengjianRefreshCurrent?.()).then(() => request(`/api/filing/?reportId=${encodeURIComponent(report)}`)).then(latest => { mask._existing = new Map((latest.data || []).map(row => [String(row.item_id), row])); updateQuickSummary(mask, mask._existing); return refreshAssets(true); }).catch(() => refreshAssets(true)), 0);
      toast(quickFillStopRequested ? "快速填写已停止，已保存完成的内容" : `快速填写完成：已保存 ${counts.written} 项${counts.reminders ? `，${counts.reminders} 项需核实` : ""}`, quickFillStopRequested ? "info" : (counts.failed ? "error" : "success"));
    } catch (error) {
      controls.forEach(button => { button.disabled = false; });
      mask.querySelectorAll("[data-qf-close]").forEach(button => button.disabled = false);
      mask.dataset.qfRunning = "";
      if (stopButton) { stopButton.disabled = true; stopButton.textContent = quickFillStopRequested ? "已停止" : "停止"; }
      if (quickFillStopRequested || error?.name === "AbortError") {
        updateProgress(mask, 0, selected.length, "快速填写已停止", "已停止新请求，已保存的内容会保留。", "warning");
        Promise.resolve(window.chengjianRefreshCurrent?.()).catch(() => {});
      } else {
        toast(error.message, "error");
        updateProgress(mask, 0, selected.length, "快速填写未完成", error.message);
      }
    } finally {
      quickFillAbortController = null;
    }
  }

  function enhance() {
    ensureAssistantModes();
    syncRefineTarget($("#assistantQuickPanel"));
    document.querySelectorAll('[data-text-mode="quick"]').forEach(button => { button.textContent = "快速填写"; button.title = "按页码或披露项批量填入报告"; });
    ensureAssetBoard();
    ensureCollapsibleSections();
    ensureSectionTree();
  }
  document.addEventListener("click", event => {
    const modeButton = event.target.closest('[data-text-mode="quick"]');
    if (modeButton) { event.preventDefault(); event.stopImmediatePropagation(); openQuickFillDialog(); return; }
    const send = event.target.closest("#send"); if (send && $("#textMode")?.value === "quick") { event.preventDefault(); event.stopImmediatePropagation(); openQuickFillDialog(); return; }
    if (event.target.closest("[data-adopt], [data-reject]")) setTimeout(() => refreshAssets(true), 260);
  }, true);
  let deepTimer = null;
  document.addEventListener("click", event => {
    const send = event.target.closest("#send");
    if (!send || $("#textMode")?.value === "quick") return;
    clearInterval(deepTimer);
    const startedAt = Date.now();
    deepTimer = setInterval(() => {
      if (!send.disabled) { clearInterval(deepTimer); deepTimer = null; return; }
      send.textContent = `深度生成中 · ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))} 秒`;
    }, 1000);
  }, true);
  window.openQuickFillDialog = openQuickFillDialog;
  window.chengjianRefreshAssets = refreshAssets;
  window.chengjianEnsureSectionTree = ensureSectionTree;
  window.addEventListener("chengjian:ready", () => setTimeout(enhance, 40));
  const quickOptionsObserver = new MutationObserver(() => { normalizeQuickOptions($("#assistantQuickPanel")); dedupeAssetBoards(); });
  quickOptionsObserver.observe(document.body, { childList: true, subtree: true });
  const isEnhancementNode = node => node.nodeType === 1 && (node.id === "sectionTree" || node.id === "assetBoardCard" || node.closest?.("#sectionTree, #assetBoardCard"));
  const observer = new MutationObserver(records => {
    const needsEnhancement = records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 && !isEnhancementNode(node)));
    if (!needsEnhancement) return;
    clearTimeout(observer.timer);
    observer.timer = setTimeout(enhance, 140);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("load", () => setTimeout(enhance, 240));
})();
if (!document.querySelector('link[data-ux-v6]')) { const style = document.createElement("link"); style.rel = "stylesheet"; style.href = "/ux-v6.css?v=20261019-01"; style.dataset.uxV6 = "1"; document.head.append(style); }
if (!document.querySelector('script[data-ux-v6]')) { const script = document.createElement("script"); script.src = "/ux-v6.js?v=20261212-02"; script.defer = true; script.dataset.uxV6 = "1"; document.head.append(script); }
