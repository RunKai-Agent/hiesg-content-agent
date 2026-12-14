(() => {
  const items = window.CHENGJIAN_ITEMS || [];
  const $ = (selector, root = document) => root.querySelector(selector);
  const tokenStorage = window.sessionStorage;
  const state = { token: tokenStorage.getItem("chengjian_token") || "", staffToken: tokenStorage.getItem("chengjian_staff_token") || "", staffClients: [], clientId: tokenStorage.getItem("chengjian_active_client_id") || "", switchingClient: false, report: null, reports: [], index: 0, contents: new Map(), statuses: new Map(), context: null, drafts: [], chat: [], metricDictionary: null, autosave: null, savePromise: null, changeVersion: 0, dirty: false, saving: false, workspaceMode: "filing", onboardingPending: sessionStorage.getItem("chengjian_tutorial_pending") === "1", onboardingUserId: sessionStorage.getItem("chengjian_tutorial_user_id") || "" };
  const filledRows = new Map();
  const recoveryOffered = new Set();
  const recoveryPrefix = "cj_unsaved_";
  const recoveryKey = () => `${recoveryPrefix}${state.clientId || state.report?.user_id || "owner"}_${state.report?.id}_${current()?.id}`;
  function backUpEditor() {
    if (!state.report || !$("#editor")) return;
    try {
      const value = JSON.stringify({ at: Date.now(), content: $("#editor").value, detail: collectContext() });
      if (value.length > 180000) return;
      localStorage.setItem(recoveryKey(), value);
      const entries = Object.keys(localStorage).filter(key => key.startsWith(recoveryPrefix)).map(key => ({ key, at: JSON.parse(localStorage.getItem(key))?.at || 0 })).sort((a, b) => b.at - a.at);
      entries.slice(10).forEach(entry => localStorage.removeItem(entry.key));
    } catch { /* Saving to the server continues even if browser storage is full. */ }
  }
  function offerRecovery() {
    const key = recoveryKey(); if (recoveryOffered.has(key)) return;
    let saved; try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch { return; }
    if (!saved || Date.now() - saved.at > 7 * 86400000) return;
    if (saved.content === $("#editor")?.value && JSON.stringify(saved.detail) === JSON.stringify(collectContext())) { localStorage.removeItem(key); return; }
    recoveryOffered.add(key);
    const banner = document.createElement("div"); banner.className = "editor-recovery"; banner.setAttribute("role", "status");
    banner.innerHTML = '<span>发现本账号在当前披露项中未保存的内容。</span><button type="button" class="btn primary">恢复内容</button><button type="button" class="btn">舍弃备份</button>';
    $("#main").prepend(banner);
    banner.querySelector(".primary").onclick = () => {
      state.contents.set(current().id, saved.content);
      state.context = { inputs: (saved.detail.inputs || []).map(input => ({ question_key: input.questionKey, question_label: input.questionLabel, answer: input.answer })), table: saved.detail.table };
      renderMain(); scheduleSave();
    };
    banner.querySelector("button:last-child").onclick = () => { localStorage.removeItem(key); banner.remove(); };
  }
  window.addEventListener("beforeunload", event => { if (state.dirty || state.saving) { backUpEditor(); event.preventDefault(); event.returnValue = ""; } });
  window.chengjianGetFilingRows = () => [...filledRows.values()];
  window.chengjianEnsureSaved = () => ensureSaved();
  const applyBrandIdentity = () => {
    document.querySelectorAll("#app .brand, #app .login-mark").forEach(node => {
      if (node.dataset.cjBrandIdentity === "1") return;
      node.dataset.cjBrandIdentity = "1";
      const login = node.classList.contains("login-mark");
      node.setAttribute("aria-label", "金言玉策 ESG");
      node.innerHTML = login
        ? '<img class="brand-logo brand-logo-login" src="/brand-logo.png" alt="金言玉策 ESG">'
        : '<img class="brand-logo" src="/brand-logo.png" alt="金言玉策 ESG">';
    });
    document.title = "金言玉策 ESG · 智能填报工作台";
  };
  const appBrandHost = document.querySelector("#app");
  if (appBrandHost) {
    new MutationObserver(applyBrandIdentity).observe(appBrandHost, { childList: true, subtree: true });
    applyBrandIdentity();
  }
  let authExpired = false;
  window.addEventListener("chengjian-auth-expired", () => {
    if (authExpired && document.querySelector("#auth")) return;
    authExpired = true;
    tokenStorage.removeItem("chengjian_token");
    tokenStorage.removeItem("chengjian_staff_token");
    tokenStorage.removeItem("chengjian_active_client_id");
    state.token = "";
    state.staffToken = "";
    showLogin();
  });
  window.addEventListener("chengjian-report-identity-confirmed", event => {
    const report = event.detail?.report;
    if (!report || !state.report || String(report.id) !== String(state.report.id)) return;
    state.report = { ...state.report, ...report };
    state.reports = state.reports.map(item => String(item.id) === String(report.id) ? state.report : item);
    renderReportSelect();
  });
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" })[char]);
  const onboardingPendingKey = userId => `chengjian_tutorial_pending_${String(userId || "unknown")}`;
  function updateOnboardingLogin(user) {
    const userId = String(user?.id || "");
    if (!userId) return;
    const key = onboardingPendingKey(userId);
    if (user.role === "staff") {
      state.onboardingUserId = userId;
      state.onboardingPending = false;
      sessionStorage.setItem("chengjian_tutorial_user_id", userId);
      sessionStorage.removeItem("chengjian_tutorial_pending");
      return; // Employee state comes exclusively from the server after workspace load.
    }
    if (user.first_login && localStorage.getItem(key) !== "done") localStorage.setItem(key, "1");
    state.onboardingUserId = userId;
    state.onboardingPending = localStorage.getItem(key) === "1";
    sessionStorage.setItem("chengjian_tutorial_user_id", userId);
    if (state.onboardingPending) sessionStorage.setItem("chengjian_tutorial_pending", "1");
    else sessionStorage.removeItem("chengjian_tutorial_pending");
  }
  const onboardingSteps = [
    {
      title: "随时返回首页与客户资料库",
      target: "#backToHomeBtn",
      side: "bottom",
      tip: "资料库自动提取并直连填报台",
      body: "点击顶栏「返回首页」可随时切换回主页；在侧边栏「客户资料库」上传企业简介、年报或荣誉证书后，系统将自动抽取企业档案并按 ESG 模块归类，无需重复上传。",
    },
    {
      title: "切换客户与当前 ESG 报告",
      target: ".report-switch",
      side: "bottom",
      tip: "不同企业与年度分别独立成稿",
      body: "在顶栏快速切换当前服务的客户与报告；如需为新年度或新主体新建报告，直接点击「+ 新建」即可创建独立工作区。",
    },
    {
      title: "查看企业资料分析与同步",
      target: "#fileAnalysisCard > summary",
      side: "bottom",
      tip: "支持本企业事实与同行结构参考",
      body: "点击「企业资料分析」可查看已从客户资料库自动同步的全部文档，也可临时补充本企业原始资料或上传同行报告作为写法与结构参考。",
    },
    {
      title: "核对企业主体与章节目录",
      target: ".side .report-card",
      side: "right",
      tip: "192 项披露树形导航，进度实时统计",
      body: "左侧顶部可核对企业名称、所属行业、报告年度与期间；下方目录按 ESG 一级/二级议题展开，随时点击切换任意披露项。",
    },
    {
      title: "编辑正文、带入档案与随时保存",
      target: "#manualSaveBtn",
      side: "bottom",
      tip: "支持顶栏/正文区按钮与 Ctrl+S 快捷键",
      body: "中间区可编辑本项资料、数据表（第 1 项「公司信息」支持一键从资料库带入）和正文；除自动保存外，可随时点击「保存」按钮或按 Ctrl/Cmd + S 立即存盘。",
    },
    {
      title: "AI 精修模块、批量生成与报告导出",
      target: "#assistantQuickPanel",
      side: "left",
      tip: "支持单模块精修撤销与 Word/PDF 导出",
      body: "右侧 AI 助手支持「精修当前项/模块」（不满意可一键撤销恢复上一版）和「批量一键生成」；核对完成后点击顶栏「预览与打印」或「导出 Word」即可交付。",
    },
  ];
  let onboardingStep = 0;
  let onboardingReturnFocus = null;
  let onboardingStopFollowing = null;
  let onboardingPanels = null;
  const onboardingCompact = window.matchMedia("(max-width: 900px)");
  const onboardingAssistantDrawer = window.matchMedia("(max-width: 1250px)");
  let onboardingSaving = false;
  function followOnboardingTargetBuiltin(mask, resolveTarget, preferred = "bottom") {
    const dialog = mask.querySelector(".cj-onboarding-dialog");
    if (!dialog) return () => {};
    const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max));
    let target = null, raf = 0, stopped = false;
    const position = () => {
      raf = 0;
      if (stopped || !mask.isConnected) return;
      const next = resolveTarget();
      if (next !== target) {
        target?.classList.remove("cj-onboarding-target");
        target = next;
        target?.classList.add("cj-onboarding-target");
      }
      const vw = window.innerWidth, vh = window.innerHeight;
      const w = dialog.offsetWidth || 360, h = dialog.offsetHeight || 220;
      const margin = 14, gap = 16;
      const rect = target?.getClientRects?.().length ? target.getBoundingClientRect() : null;
      const visible = rect && rect.width > 4 && rect.height > 4 && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
      let x = (vw - w) / 2, y = Math.max(margin, (vh - h) / 2), side = "center";
      if (visible) {
        const room = { top: rect.top - gap - margin, bottom: vh - rect.bottom - gap - margin, left: rect.left - gap - margin, right: vw - rect.right - gap - margin };
        const order = [...new Set([preferred, "bottom", "left", "right", "top"])];
        side = order.find(s => room[s] >= (s === "left" || s === "right" ? w : h)) || "center";
        if (side === "bottom") { x = (rect.left + rect.right - w) / 2; y = rect.bottom + gap; }
        else if (side === "top") { x = (rect.left + rect.right - w) / 2; y = rect.top - gap - h; }
        else if (side === "left") { x = rect.left - gap - w; y = (rect.top + rect.bottom - h) / 2; }
        else if (side === "right") { x = rect.right + gap; y = (rect.top + rect.bottom - h) / 2; }
      }
      dialog.style.left = `${Math.round(clamp(x, margin, vw - margin - w))}px`;
      dialog.style.top = `${Math.round(clamp(y, margin, vh - margin - h))}px`;
      dialog.dataset.placement = side;
      mask.dataset.positioned = "true";
    };
    const schedule = () => { if (!stopped && !raf) raf = requestAnimationFrame(position); };
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    schedule();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      target?.classList.remove("cj-onboarding-target");
    };
  }
  async function finishOnboarding() {
    if (onboardingSaving) return;
    if (state.staffToken && state.onboardingPending) {
      onboardingSaving = true;
      const mask = document.querySelector(".cj-onboarding-mask");
      mask?.setAttribute("aria-busy", "true");
      try { await staffApi("/api/staff/onboarding/complete", { method: "POST" }); }
      catch (error) { toast(error.message || "新手指引状态未保存，请重试", "error"); return; }
      finally { onboardingSaving = false; mask?.removeAttribute("aria-busy"); }
    }
    onboardingStopFollowing?.();
    onboardingStopFollowing = null;
    document.querySelector(".cj-onboarding-target")?.classList.remove("cj-onboarding-target");
    document.querySelector(".cj-onboarding-mask")?.remove();
    document.removeEventListener("keydown", handleOnboardingKeydown, true);
    onboardingCompact.removeEventListener("change", renderOnboardingStep);
    onboardingAssistantDrawer.removeEventListener("change", renderOnboardingStep);
    if (onboardingPanels) {
      const reportCard = $(".report-card");
      if (reportCard?.tagName === "DETAILS") reportCard.open = onboardingPanels.reportOpen;
      if (onboardingPanels.quickCollapsed && $("#assistantQuickPanel")?.dataset.qfCollapsed !== "1") $("#assistantQuickPanel [data-qf-collapse]")?.click();
      $(".side")?.classList.toggle("open", onboardingPanels.side);
      $(".copilot")?.classList.toggle("open", onboardingPanels.copilot);
      $("#panelMask")?.classList.toggle("visible", (onboardingCompact.matches && onboardingPanels.side) || (onboardingAssistantDrawer.matches && onboardingPanels.copilot));
      onboardingPanels = null;
    }
    if (state.onboardingPending) {
      if (!state.staffToken) localStorage.setItem(onboardingPendingKey(state.onboardingUserId), "done");
      sessionStorage.removeItem("chengjian_tutorial_pending");
      state.onboardingPending = false;
    }
    if (onboardingReturnFocus?.isConnected) onboardingReturnFocus.focus({ preventScroll: true });
  }
  function handleOnboardingKeydown(event) {
    const mask = document.querySelector(".cj-onboarding-mask");
    if (!mask) return;
    if (event.key === "Escape") { event.preventDefault(); finishOnboarding(); return; }
    if (event.key === "ArrowRight") { event.preventDefault(); if (onboardingStep < onboardingSteps.length - 1) { onboardingStep += 1; renderOnboardingStep(); } return; }
    if (event.key === "ArrowLeft") { event.preventDefault(); if (onboardingStep > 0) { onboardingStep -= 1; renderOnboardingStep(); } return; }
    if (event.key === "Tab") {
      const controls = [...mask.querySelectorAll("button:not(:disabled)")];
      if (!controls.length) return;
      const first = controls[0], last = controls.at(-1);
      if (!mask.contains(document.activeElement)) { event.preventDefault(); first.focus(); return; }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }
  function renderOnboardingStep() {
    const mask = document.querySelector(".cj-onboarding-mask");
    const step = onboardingSteps[onboardingStep];
    if (!mask || !step) return;
    onboardingStopFollowing?.();
    mask.removeAttribute("data-positioned");
    document.querySelector(".cj-onboarding-target")?.classList.remove("cj-onboarding-target");
    const moreMenu = $("#topMoreMenu");
    if (moreMenu?.open) moreMenu.open = false;
    const compact = onboardingCompact.matches;
    const reportCard = $(".report-card");
    if (onboardingStep === 3 && reportCard?.tagName === "DETAILS") reportCard.open = true;
    if (onboardingStep === 5 && $("#assistantQuickPanel")?.dataset.qfCollapsed === "1") $("#quickFillReopen")?.click();
    const sideOpen = compact && onboardingStep === 3;
    const assistantOpen = onboardingAssistantDrawer.matches && onboardingStep === 5;
    $(".side")?.classList.toggle("open", sideOpen || (!compact && onboardingPanels?.side));
    $(".copilot")?.classList.toggle("open", assistantOpen || (!onboardingAssistantDrawer.matches && onboardingPanels?.copilot));
    $("#panelMask")?.classList.toggle("visible", sideOpen || assistantOpen);
    const fallbackChain = [
      step.target,
      onboardingStep === 0 ? ".top .brand" : null,
      onboardingStep === 4 ? "#editorSaveBtn" : null,
      onboardingStep === 5 ? ".copilot" : null,
      compact ? "#mobileActionToggle" : ".top",
    ].filter(Boolean);
    const resolveTarget = () => fallbackChain
      .map(sel => document.querySelector(sel))
      .find(node => node?.isConnected && node.getClientRects().length && node.getBoundingClientRect().width > 4 && node.getBoundingClientRect().height > 4) || null;
    const target = resolveTarget();
    target?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "nearest", inline: "nearest" });
    const dotsHtml = onboardingSteps.map((_, idx) => `<button type="button" class="cj-ob-dot ${idx === onboardingStep ? "is-active" : idx < onboardingStep ? "is-done" : ""}" data-tutorial-goto="${idx}" aria-label="跳至第 ${idx + 1} 步"></button>`).join("");
    mask.innerHTML = `<section class="cj-onboarding-dialog cj-onboarding-v2" role="dialog" aria-modal="true" aria-labelledby="cjOnboardingTitle" aria-describedby="cjOnboardingBody">
      <div class="cj-onboarding-kicker">
        <span>新版工作台引导</span>
        <b>第 ${onboardingStep + 1} / ${onboardingSteps.length} 步</b>
        <button type="button" class="cj-ob-close" data-tutorial-close aria-label="关闭教程">×</button>
      </div>
      <h2 id="cjOnboardingTitle">${escape(step.title)}</h2>
      <p id="cjOnboardingBody">${escape(step.body)}</p>
      ${step.tip ? `<div class="cj-ob-tip">${escape(step.tip)}</div>` : ""}
      <div class="cj-onboarding-progress" aria-hidden="true"><i style="width:${((onboardingStep + 1) / onboardingSteps.length) * 100}%"></i></div>
      <div class="cj-ob-dots" role="tablist" aria-label="教程步骤">${dotsHtml}</div>
      <div class="cj-onboarding-actions">
        <button class="btn ghost" type="button" data-tutorial-skip>跳过教程</button>
        <span>
          <button class="btn" type="button" data-tutorial-prev ${onboardingStep === 0 ? "disabled" : ""}>上一步</button>
          <button class="btn primary" type="button" data-tutorial-next>${onboardingStep === onboardingSteps.length - 1 ? "完成引导" : "下一步"}</button>
        </span>
      </div>
    </section>`;
    mask.querySelector("[data-tutorial-skip]").onclick = finishOnboarding;
    mask.querySelector("[data-tutorial-close]").onclick = finishOnboarding;
    mask.querySelector("[data-tutorial-prev]").onclick = () => { if (onboardingStep > 0) { onboardingStep -= 1; renderOnboardingStep(); } };
    mask.querySelector("[data-tutorial-next]").onclick = () => { if (onboardingStep < onboardingSteps.length - 1) { onboardingStep += 1; renderOnboardingStep(); } else finishOnboarding(); };
    mask.querySelectorAll("[data-tutorial-goto]").forEach(btn => btn.onclick = () => { onboardingStep = Number(btn.dataset.tutorialGoto) || 0; renderOnboardingStep(); });
    const follower = typeof window.CJOnboarding?.follow === "function" ? window.CJOnboarding.follow : followOnboardingTargetBuiltin;
    onboardingStopFollowing = follower(mask, resolveTarget, step.side || "bottom");
    mask.querySelector("[data-tutorial-next]")?.focus({ preventScroll: true });
  }
  function openOnboarding({ automatic = false } = {}) {
    if (automatic && !state.onboardingPending) return;
    if (!document.querySelector(".app")) return;
    if (document.querySelector(".cj-onboarding-mask")) return;
    const moreMenu = $("#topMoreMenu");
    if (moreMenu?.open) moreMenu.open = false;
    onboardingReturnFocus = document.activeElement;
    onboardingPanels = { side: $(".side")?.classList.contains("open") || false, copilot: $(".copilot")?.classList.contains("open") || false, reportOpen: $(".report-card")?.open || false, quickCollapsed: $("#assistantQuickPanel")?.dataset.qfCollapsed === "1" };
    onboardingStep = 0;
    const mask = document.createElement("div");
    mask.className = "cj-onboarding-mask";
    mask.setAttribute("role", "presentation");
    document.body.append(mask);
    document.addEventListener("keydown", handleOnboardingKeydown, true);
    onboardingCompact.addEventListener("change", renderOnboardingStep);
    onboardingAssistantDrawer.addEventListener("change", renderOnboardingStep);
    renderOnboardingStep();
  }
  async function scheduleFirstLoginTutorial() {
    const staffToken = state.staffToken;
    if (staffToken) {
      state.onboardingPending = false;
      try {
        const data = await staffApi("/api/staff/onboarding");
        if (state.staffToken !== staffToken) return;
        state.onboardingPending = !data.completed;
      } catch (error) { toast(error.message, "error"); return; }
    }
    if (state.onboardingPending) setTimeout(() => {
      if (state.staffToken === staffToken) openOnboarding({ automatic: true });
    }, 650);
  }
  const cleanReaderDraftContent = value => {
    const draftHeaderPattern = /^\s*【.*(?:快速参考底稿|参考稿).*】\s*$/u;
    const reportYearLinePattern = /^(?:报告年度|填报年度|披露年度|报告年份)\s*[：:]\s*(?:19|20)\d{2}(?:\s*(?:年度|年))?(?:\s*(?:报告期间|期间)\s*[：:]\s*[^。；;]*)?$/u;
    const lines = String(value ?? "").replace(/\{\{\s*cite\s*:\s*[^{}]+\s*\}\}/giu, "").replace(/\r\n?/gu, "\n").split("\n").filter(rawLine => {
      const line = rawLine.trim();
      return !draftHeaderPattern.test(line) && !reportYearLinePattern.test(line);
    });
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[0].trim()) lines.shift();
    return lines.join("\n").replace(/[ \t]+\n/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  };
  const api = async (url, options = {}) => { let response; try { response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) } }); } catch { throw new Error("报告服务暂不可用，请检查服务是否启动或网络连接。"); } if (response.status === 401) { window.dispatchEvent(new CustomEvent("chengjian-auth-expired")); throw new Error("登录状态已过期，请重新登录"); } const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" })); if (!response.ok || !body.ok) { const error = new Error(body.error || "请求失败"); error.status = response.status; error.code = body.code; error.reason = body.reason; error.data = body.data; throw error; } return body; };
  const staffApi = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.staffToken}`, ...(options.headers || {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw new Error(body.error || "客户工作区暂时不可用");
    return body.data;
  };
  const getHomeUser = () => { try { return JSON.parse(sessionStorage.getItem("cj_home_user") || "null"); } catch { return null; } };
  const setHomeUser = patch => {
    const next = { ...(getHomeUser() || {}), ...(patch || {}) };
    sessionStorage.setItem("cj_home_user", JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("chengjian:profile-updated", { detail: next }));
    return next;
  };
  const accountApi = async (url, options = {}) => {
    const authToken = state.staffToken || state.token;
    const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}), ...(options.headers || {}) } });
    const body = await response.json().catch(() => ({ ok: false }));
    if (!response.ok || !body.ok) throw new Error(body.error || "请求失败");
    return body.data;
  };
  const isPureClient = () => !state.staffToken && getHomeUser()?.role === "client";
  const isLockedClient = () => isPureClient() && getHomeUser()?.export_unlocked === false;
  const hasUsedTrialGenerate = () => Number(getHomeUser()?.trial_generate_used || 0) >= 1;
  async function refreshHomeUserProfile() {
    if (!(state.staffToken || state.token)) return getHomeUser();
    try {
      const profile = await accountApi("/api/account/profile");
      if (profile) return setHomeUser(profile);
    } catch { /* ignore transient profile fetch errors */ }
    return getHomeUser();
  }
  async function showServiceQrModal(reason = "export") {
    document.querySelector(".cj-qr-mask")?.remove();
    const copyMap = {
      export: { title: "导出 Word 需要解锁正式版", desc: "您的企业账号当前为试用体验状态，扫码联系专属客服确认解锁后，即可不限次导出规范 Word 报告。" },
      print: { title: "预览与打印需要解锁正式版", desc: "您的企业账号当前为试用体验状态，扫码联系专属客服确认解锁后，即可使用完整报告预览与打印 / PDF 保存功能。" },
      generate_limit: { title: "免费试用生成次数已用完", desc: "新客户账号默认享有 1 次免费 AI 生成试用机会。扫码联系专属客服确认解锁后，即可不限次生成并导出完整报告。" },
    };
    const copy = copyMap[reason] || copyMap.export;
    let qr = { qrUrl: "/assets/service-qr-default.svg", note: "请使用微信扫描上方二维码联系专属客服，告知您的账号名称即可快速解锁。" };
    try { qr = await accountApi("/api/account/service-qr"); } catch { /* fallback default */ }
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-qr-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-qr-card" role="dialog" aria-modal="true" aria-labelledby="cjQrTitle"><button type="button" class="cj-modal-close" aria-label="关闭">×</button><span class="cj-modal-kicker">专属客服解锁</span><h2 id="cjQrTitle">${escape(copy.title)}</h2><p class="cj-modal-desc">${escape(copy.desc)}</p><div class="cj-qr-box"><img src="${escape(qr.qrUrl || "/assets/service-qr-default.svg")}" alt="联系客服二维码"></div><p class="cj-qr-note">${escape(qr.note || "")}</p><div class="cj-modal-actions"><button type="button" class="btn primary" data-qr-close>我知道了</button></div></section>`;
    document.body.append(mask);
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close").onclick = close;
    mask.querySelector("[data-qr-close]").onclick = close;
    mask.onclick = event => { if (event.target === mask) close(); };
  }
  function confirmSingleTrialVsBatch() {
    if (!isLockedClient() || hasUsedTrialGenerate()) return Promise.resolve(true);
    return new Promise(resolve => {
      document.querySelector(".cj-trial-tip-mask")?.remove();
      const mask = document.createElement("div");
      mask.className = "cj-modal-mask cj-trial-tip-mask";
      mask.innerHTML = `<section class="cj-modal-card" role="dialog" aria-modal="true" aria-labelledby="cjTrialTipTitle"><button type="button" class="cj-modal-close" aria-label="关闭">×</button><span class="cj-modal-kicker">免费试用提示 · 剩余 1 / 1 次</span><h2 id="cjTrialTipTitle">推荐先用「批量一键生成」体验整份报告</h2><p class="cj-modal-desc">您当前账号享有 <b>1 次</b>免费生成机会。单条「生成正文」仅撰写当前 1 项，使用后将消耗本次机会；推荐使用右侧 <b>「开始生成（批量）」</b>，一次自动撰写整份 ESG 报告 192 项内容！</p><div class="cj-modal-actions"><button type="button" class="btn primary" data-go-batch>去使用批量一键生成（推荐）</button><button type="button" class="btn ghost" data-continue-single>仍只生成当前这一项</button></div></section>`;
      document.body.append(mask);
      const finish = val => { mask.remove(); resolve(val); };
      mask.querySelector(".cj-modal-close").onclick = () => finish(false);
      mask.onclick = event => { if (event.target === mask) finish(false); };
      mask.querySelector("[data-go-batch]").onclick = () => {
        finish(false);
        if ($("#assistantQuickPanel")?.dataset.qfCollapsed === "1") $("#quickFillReopen")?.click();
        const batchBtn = document.querySelector("#assistantQuickPanel [data-qf-one-click], #qfStartButton");
        batchBtn?.scrollIntoView({ behavior: "smooth", block: "center" });
        batchBtn?.classList.add("cj-pulse-highlight");
        setTimeout(() => batchBtn?.classList.remove("cj-pulse-highlight"), 2200);
      };
      mask.querySelector("[data-continue-single]").onclick = () => finish(true);
    });
  }
  window.ChengjianClientGate = {
    isPureClient,
    isLockedClient,
    hasUsedTrialGenerate,
    refreshProfile: refreshHomeUserProfile,
    showServiceQrModal,
    confirmSingleTrialVsBatch,
    markTrialUsedLocal: () => setHomeUser({ trial_generate_used: Math.max(1, Number(getHomeUser()?.trial_generate_used || 0)) }),
  };
  function compressAvatarFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("无法读取图片文件"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("图片格式无法解析"));
        img.onload = () => {
          const size = 256;
          const canvas = document.createElement("canvas");
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext("2d");
          const minSide = Math.min(img.width, img.height);
          const sx = Math.max(0, (img.width - minSide) / 2);
          const sy = Math.max(0, (img.height - minSide) / 2);
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }
  function openProfileModal(user, onSaved) {
    document.querySelector(".cj-profile-mask")?.remove();
    let pendingAvatar = user.avatar_data || "";
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-profile-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-profile-card" role="dialog" aria-modal="true" aria-labelledby="cjProfileTitle"><button type="button" class="cj-modal-close" aria-label="关闭">×</button><span class="cj-modal-kicker">个人资料</span><h2 id="cjProfileTitle">编辑个人资料与头像</h2><form id="cjProfileForm" class="cj-modal-form"><div class="cj-avatar-uploader"><div class="cj-avatar-preview" id="cjAvatarPreview">${pendingAvatar ? `<img src="${escape(pendingAvatar)}" alt="头像">` : `<span>${escape((user.display_name || user.username || "U").slice(0, 1).toUpperCase())}</span>`}</div><div class="cj-avatar-controls"><label class="btn">更换头像<input type="file" id="cjAvatarInput" accept="image/png,image/jpeg,image/webp" hidden></label>${pendingAvatar ? '<button type="button" class="btn ghost" id="cjAvatarClear">清除头像</button>' : ""}<small>支持 JPG / PNG / WebP，自动居中裁剪</small></div></div><label>显示昵称<input name="displayName" maxlength="80" value="${escape(user.display_name || "")}" placeholder="${escape(user.username)}"></label><label>所属单位<input name="companyName" maxlength="160" value="${escape(user.company_name || "")}" placeholder="请输入企业或部门名称"></label><label>联系电话<input name="phone" maxlength="40" value="${escape(user.phone || "")}" placeholder="选填，便于协作联系"></label><div class="cj-modal-actions"><button type="button" class="btn ghost" data-profile-close>取消</button><button type="submit" class="btn primary">保存资料</button></div></form></section>`;
    document.body.append(mask);
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close").onclick = close;
    mask.querySelector("[data-profile-close]").onclick = close;
    mask.onclick = event => { if (event.target === mask) close(); };
    mask.querySelector("#cjAvatarInput").onchange = async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        pendingAvatar = await compressAvatarFile(file);
        mask.querySelector("#cjAvatarPreview").innerHTML = `<img src="${escape(pendingAvatar)}" alt="头像">`;
      } catch (error) { toast(error.message, "error"); }
    };
    const clearBtn = mask.querySelector("#cjAvatarClear");
    if (clearBtn) clearBtn.onclick = () => { pendingAvatar = ""; mask.querySelector("#cjAvatarPreview").innerHTML = `<span>${escape((user.display_name || user.username || "U").slice(0, 1).toUpperCase())}</span>`; };
    mask.querySelector("#cjProfileForm").onsubmit = async event => {
      event.preventDefault();
      const fd = new FormData(event.currentTarget);
      const submitBtn = event.currentTarget.querySelector("button[type=submit]");
      submitBtn.disabled = true;
      try {
        const updated = await accountApi("/api/account/profile", { method: "PATCH", body: JSON.stringify({ displayName: fd.get("displayName"), companyName: fd.get("companyName"), phone: fd.get("phone"), avatarData: pendingAvatar }) });
        setHomeUser(updated);
        toast("个人资料已保存", "success");
        close();
        if (onSaved) onSaved(updated);
      } catch (error) { toast(error.message || "保存失败", "error"); submitBtn.disabled = false; }
    };
  }
  function confirmDialog({ kicker = "操作确认", title = "请确认", desc = "", confirmText = "确认", cancelText = "取消", danger = false } = {}) {
    return new Promise(resolve => {
      document.querySelector(".cj-confirm-mask")?.remove();
      const mask = document.createElement("div");
      mask.className = "cj-modal-mask cj-confirm-mask";
      mask.innerHTML = `<section class="cj-modal-card cj-confirm-card" role="dialog" aria-modal="true"><button type="button" class="cj-modal-close" aria-label="关闭">×</button><span class="cj-modal-kicker">${escape(kicker)}</span><h2>${escape(title)}</h2><p class="cj-modal-desc">${escape(desc)}</p><div class="cj-modal-actions"><button type="button" class="btn ghost" data-cfm-cancel>${escape(cancelText)}</button><button type="button" class="btn ${danger ? "danger" : "primary"}" data-cfm-ok>${escape(confirmText)}</button></div></section>`;
      document.body.append(mask);
      const finish = ok => { document.removeEventListener("keydown", onKey); mask.remove(); resolve(ok); };
      const onKey = e => { if (e.key === "Escape") finish(false); };
      document.addEventListener("keydown", onKey);
      mask.querySelector(".cj-modal-close").onclick = () => finish(false);
      mask.querySelector("[data-cfm-cancel]").onclick = () => finish(false);
      mask.querySelector("[data-cfm-ok]").onclick = () => finish(true);
      mask.onclick = e => { if (e.target === mask) finish(false); };
    });
  }
  const uiIcon = name => {
    const paths = {
      userPlus: '<path d="M15 19v-1.5a3.5 3.5 0 0 0-3.5-3.5H7.5A3.5 3.5 0 0 0 4 17.5V19"/><circle cx="9.5" cy="7.5" r="3.2"/><path d="M18 8v6M15 11h6"/>',
      users: '<path d="M16 19v-1.4a3.2 3.2 0 0 0-3.2-3.2H7.2A3.2 3.2 0 0 0 4 17.6V19"/><circle cx="10" cy="8" r="3"/><path d="M20 19v-1.2a2.8 2.8 0 0 0-2.1-2.7"/><path d="M15.6 5.2a2.8 2.8 0 0 1 0 5.4"/>',
      folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/>',
      upload: '<path d="M12 15V5m0 0-3.5 3.5M12 5l3.5 3.5"/><path d="M4.5 15.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2"/>',
      file: '<path d="M7 3.5h6.5L18 8v12.5H7a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M13.5 3.5V8H18"/>',
      eye: '<path d="M2.5 12s3.5-5.5 9.5-5.5 9.5 5.5 9.5 5.5-3.5 5.5-9.5 5.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.6"/>',
      spark: '<path d="M12 3.5 14 9l5.5 2-5.5 2-2 5.5-2-5.5-5.5-2L10 9l2-5.5Z"/>',
      download: '<path d="M12 4.5v10m0 0-3.5-3.5M12 14.5l3.5-3.5"/><path d="M4.5 16.5v2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2"/>',
      trash: '<path d="M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.5h6.4a1.5 1.5 0 0 0 1.5-1.5l.8-12"/>',
      table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10"/>',
      paste: '<rect x="7" y="4.5" width="10" height="15" rx="2"/><path d="M9.5 4.5V3.5h5v1M10 10h4M10 13.5h4"/>',
      search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
      copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
      key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5M18.5 4.5 21 7"/>',
      save: '<path d="M5.5 4.5h10.5L19.5 8v11.5h-14Z"/><path d="M8.5 4.5v5h6.5v-5M8.5 19.5v-5.5h7v5.5"/>',
      building: '<path d="M4.5 20.5h15M6.5 20.5v-15a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v15"/><path d="M15.5 11.5h3a1 1 0 0 1 1 1v8M9.5 8.5h1M12.5 8.5h1M9.5 12h1M12.5 12h1M9.5 15.5h1M12.5 15.5h1"/>',
      award: '<circle cx="12" cy="9" r="5"/><path d="M9.2 13.5 8 20.5l4-2 4 2-1.2-7"/>',
      edit: '<path d="M15.5 5.5 18.5 8.5M5 19l1-4 9.5-9.5a2.1 2.1 0 0 1 3 3L9 18Z"/>',
      refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 8A7 7 0 0 1 18 6l2 1M18.5 16A7 7 0 0 1 6 18l-2-1"/>',
      check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    };
    return `<svg class="cj-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.file}</svg>`;
  };
  const formatFileSize = bytes => {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  };
  const generateQuickPassword = (len = 10) => {
    const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghjkmnpqrstuvwxyz", "23456789"];
    const all = sets.join("");
    const out = sets.map(s => s[Math.floor(Math.random() * s.length)]);
    while (out.length < len) out.push(all[Math.floor(Math.random() * all.length)]);
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out.join("");
  };
  function uploadClientFileStream({ url, token, file, onProgress }) {
    return new Promise((resolve, reject) => {
      const ext = (String(file?.name || "").match(/\.[^.]+$/)?.[0] || "").toLowerCase();
      if (![".doc", ".docx", ".pdf"].includes(ext)) {
        return reject(new Error("仅支持上传 .doc、.docx 或 .pdf 格式文件"));
      }
      if (file.size > 30 * 1024 * 1024) {
        return reject(new Error(`「${file.name}」超过 30 MB 限制`));
      }
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && typeof onProgress === "function") {
          onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
        }
      };
      xhr.onload = () => {
        let body = {};
        try { body = JSON.parse(xhr.responseText || "{}"); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300 && body.ok) {
          if (typeof onProgress === "function") onProgress(100);
          resolve(body.data);
        } else {
          reject(new Error(body.error || `上传失败（HTTP ${xhr.status}）`));
        }
      };
      xhr.onerror = () => reject(new Error("网络异常，文件上传中断"));
      xhr.onabort = () => reject(new Error("已取消上传"));
      xhr.send(file);
    });
  }
  async function downloadOrPreviewClientFile({ url, token, fileName, inline = false }) {
    const res = await fetch(inline ? `${url}${url.includes("?") ? "&" : "?"}inline=1` : url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "文件读取失败");
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    if (inline) {
      window.open(objectUrl, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      return;
    }
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName || "企业资料";
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  }
  function openCreateClientModal(onCreated) {
    document.querySelector(".cj-create-client-mask")?.remove();
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-create-client-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-modal-refined cj-create-client-card" role="dialog" aria-modal="true" aria-labelledby="cjCreateClientTitle">
      <header class="cj-modal-head">
        <div class="cj-modal-title-group">
          <span class="cj-modal-icon-badge">${uiIcon("userPlus")}</span>
          <div>
            <h2 id="cjCreateClientTitle">新建客户账号</h2>
            <p class="cj-modal-subtitle">创建后所有员工与管理员均可共享查看、协助填报或一键解锁</p>
          </div>
        </div>
        <button type="button" class="cj-modal-close-btn" aria-label="关闭">×</button>
      </header>
      <form id="cjCreateClientForm" class="cj-modal-form-refined">
        <div class="cj-modal-body">
          <div id="cjCreateClientErr" class="cj-inline-error" hidden></div>
          <div class="cj-form-section">
            <label class="cj-field"><span>企业 / 客户名称 <em>*</em></span><input name="companyName" required minlength="2" maxlength="160" placeholder="例如：北京荣晟达汽车服务有限公司"></label>
            <div class="cj-form-grid-2">
              <label class="cj-field"><span>登录账号（11 位手机号或邮箱，支持同号多企）<em>*</em></span><input name="username" required maxlength="160" placeholder="13800138000 或 esg@company.com"></label>
              <label class="cj-field"><span>项目备注（选填）</span><input name="orderLabel" maxlength="160" placeholder="例如：2026 年度 ESG 报告项目"></label>
            </div>
            <label class="cj-field">
              <span>初始登录密码（至少 8 位）<em>*</em></span>
              <div class="cj-pwd-wrap">
                <input name="password" id="cjCreatePwd" type="password" required minlength="8" autocomplete="new-password" placeholder="请输入至少 8 位密码，或点击右侧随机生成">
                <button type="button" class="cj-pwd-act" id="cjTogglePwd" title="显示或隐藏密码">${uiIcon("eye")}</button>
                <button type="button" class="cj-pwd-gen" id="cjGenPwd">${uiIcon("spark")}<span>随机生成</span></button>
              </div>
            </label>
          </div>
          <div class="cj-form-section">
            <div class="cj-field-head"><span>客户初始资料（选填）</span><small>支持 .doc / .docx / .pdf · 单文件 ≤ 30 MB · 流式直传</small></div>
            <label class="cj-attach-zone" id="cjCreateFileZone">
              <input type="file" id="cjCreateFiles" accept=".doc,.docx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
              <span class="cj-attach-icon">${uiIcon("upload")}</span>
              <div><b>点击选择或拖拽企业文件到此</b><small>创建完成后自动挂载到该客户资料库</small></div>
            </label>
            <div id="cjCreateFileList" class="cj-attach-chips"></div>
          </div>
        </div>
        <footer class="cj-modal-footer">
          <span class="cj-modal-foot-note">默认试用态 · 1 次免费生成 · 随时可解锁</span>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn ghost" data-cc-close>取消</button>
            <button type="submit" class="btn primary">确认创建</button>
          </div>
        </footer>
      </form>
    </section>`;
    document.body.append(mask);
    const pendingFiles = [];
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close-btn").onclick = close;
    mask.querySelector("[data-cc-close]").onclick = close;
    mask.onclick = event => { if (event.target === mask) close(); };

    const pwdInput = mask.querySelector("#cjCreatePwd");
    mask.querySelector("#cjTogglePwd").onclick = () => {
      pwdInput.type = pwdInput.type === "password" ? "text" : "password";
    };
    mask.querySelector("#cjGenPwd").onclick = () => {
      pwdInput.value = generateQuickPassword(10);
      pwdInput.type = "text";
    };

    const fileListEl = mask.querySelector("#cjCreateFileList");
    const renderPendingFiles = () => {
      fileListEl.innerHTML = pendingFiles.map((f, idx) => `<span class="cj-attach-chip">${uiIcon("file")}<b>${escape(f.name)}</b><small>${formatFileSize(f.size)}</small><button type="button" data-rm-file="${idx}" aria-label="移除">×</button></span>`).join("");
      fileListEl.querySelectorAll("[data-rm-file]").forEach(btn => btn.onclick = () => {
        pendingFiles.splice(Number(btn.dataset.rmFile), 1);
        renderPendingFiles();
      });
    };
    const appendFiles = files => {
      for (const f of Array.from(files || [])) {
        const ext = (f.name.match(/\.[^.]+$/)?.[0] || "").toLowerCase();
        if (![".doc", ".docx", ".pdf"].includes(ext)) { toast(`「${f.name}」格式不支持，仅限 doc/docx/pdf`, "error"); continue; }
        if (f.size > 30 * 1024 * 1024) { toast(`「${f.name}」超过 30 MB 限制`, "error"); continue; }
        if (!pendingFiles.some(p => p.name === f.name && p.size === f.size)) pendingFiles.push(f);
      }
      renderPendingFiles();
    };
    const zone = mask.querySelector("#cjCreateFileZone");
    mask.querySelector("#cjCreateFiles").onchange = e => { appendFiles(e.target.files); e.target.value = ""; };
    zone.ondragover = e => { e.preventDefault(); zone.classList.add("is-dragover"); };
    zone.ondragleave = () => zone.classList.remove("is-dragover");
    zone.ondrop = e => { e.preventDefault(); zone.classList.remove("is-dragover"); appendFiles(e.dataTransfer?.files); };

    mask.querySelector("#cjCreateClientForm").onsubmit = async event => {
      event.preventDefault();
      const errBox = mask.querySelector("#cjCreateClientErr");
      errBox.hidden = true;
      const fd = new FormData(event.currentTarget);
      const rawLogin = String(fd.get("username") || "").trim();
      const phoneClean = rawLogin.replace(/[\s-]+/g, "").replace(/^\+?86/, "");
      if (!/^1[3-9]\d{9}$/.test(phoneClean) && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawLogin)) {
        errBox.textContent = "登录账号必须为 11 位中国大陆手机号或合法邮箱地址";
        errBox.hidden = false;
        return;
      }
      const submitBtn = event.currentTarget.querySelector("button[type=submit]");
      submitBtn.disabled = true;
      submitBtn.textContent = "正在创建…";
      try {
        const created = await staffApi("/api/staff/clients", {
          method: "POST",
          body: JSON.stringify({
            companyName: fd.get("companyName"),
            username: rawLogin,
            password: fd.get("password"),
            orderLabel: fd.get("orderLabel"),
          }),
        });
        let uploadedCount = 0;
        if (pendingFiles.length > 0) {
          for (let i = 0; i < pendingFiles.length; i += 1) {
            submitBtn.textContent = `上传资料 (${i + 1}/${pendingFiles.length})…`;
            try {
              await uploadClientFileStream({
                url: `/api/staff/clients/${encodeURIComponent(created.id)}/files`,
                token: state.staffToken,
                file: pendingFiles[i],
              });
              uploadedCount += 1;
            } catch (uploadErr) {
              toast(`「${pendingFiles[i].name}」上传失败：${uploadErr.message}`, "error");
            }
          }
        }
        toast(`客户「${created.company_name || created.username}」已创建${uploadedCount ? `，并挂载 ${uploadedCount} 份资料` : ""}`, "success");
        close();
        if (onCreated) await onCreated(created);
      } catch (error) {
        const msg = error.message || "创建客户失败";
        errBox.textContent = msg;
        errBox.hidden = false;
        errBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
        toast(msg, "error");
        submitBtn.disabled = false;
        submitBtn.textContent = "确认创建";
      }
    };
  }
  function parseBatchClientLines(rawText) {
    const cleaned = String(rawText || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const lines = cleaned.split("\n").map(line => line.trim()).filter(Boolean);
    const splitCsvLine = line => {
      if (line.includes("\t")) return line.split("\t").map(s => s.trim());
      if (line.includes("|")) return line.split("|").map(s => s.trim());
      const out = [];
      let cur = "", inQuotes = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
          else inQuotes = !inQuotes;
        } else if (!inQuotes && (ch === "," || ch === "，" || ch === ";" || ch === "；")) {
          out.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };
    const rows = [];
    lines.forEach((line, idx) => {
      const cols = splitCsvLine(line);
      if (idx === 0 && /企业|客户名称|公司名称/i.test(cols[0] || "") && /账号|手机|邮箱|username/i.test(cols[1] || "")) {
        return;
      }
      if (!cols.some(Boolean)) return;
      rows.push({
        companyName: cols[0] || "",
        username: cols[1] || "",
        password: cols[2] || "",
        orderLabel: cols[3] || "",
      });
    });
    return rows;
  }
  function openBatchCreateClientsModal(onCreated) {
    document.querySelector(".cj-batch-client-mask")?.remove();
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-batch-client-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-modal-refined cj-batch-client-card" role="dialog" aria-modal="true" aria-labelledby="cjBatchClientTitle">
      <header class="cj-modal-head">
        <div class="cj-modal-title-group">
          <span class="cj-modal-icon-badge">${uiIcon("users")}</span>
          <div>
            <h2 id="cjBatchClientTitle">批量新建客户账号</h2>
            <p class="cj-modal-subtitle">单次最多开通 100 家企业，创建后所有员工与管理员均可共享查看与填报</p>
          </div>
        </div>
        <div class="cj-batch-head-tools">
          <button type="button" class="btn sm secondary" id="cjBatchDownloadTpl">${uiIcon("download")}<span>CSV 模板</span></button>
          <label class="btn sm secondary cj-batch-upload-btn"><input type="file" id="cjBatchCsvFile" accept=".csv,.txt,text/csv,text/plain" hidden>${uiIcon("upload")}<span>导入 CSV</span></label>
          <button type="button" class="cj-modal-close-btn" aria-label="关闭">×</button>
        </div>
      </header>
      <div id="cjBatchEditor" class="cj-batch-editor-shell">
        <div class="cj-modal-body">
          <div id="cjBatchErr" class="cj-inline-error" hidden></div>
          <div class="cj-batch-control-bar">
            <div class="cj-batch-tabs" role="tablist">
              <button type="button" class="is-active" data-batch-tab="table">${uiIcon("table")}<span>表格录入</span></button>
              <button type="button" data-batch-tab="paste">${uiIcon("paste")}<span>粘贴导入</span></button>
              <button type="button" data-batch-tab="shared">${uiIcon("building")}<span>同账号批量建企</span></button>
            </div>
            <div class="cj-batch-pwd-strip">
              <label class="cj-batch-default-pwd">
                <span>统一密码</span>
                <input type="text" id="cjBatchDefaultPwd" maxlength="64" autocomplete="off" placeholder="选填，至少 8 位">
              </label>
              <label class="cj-switch cj-batch-autogen">
                <input type="checkbox" id="cjBatchAutoPwd" checked>
                <i></i>
                <span>留空自动生成随机密码</span>
              </label>
              <label class="cj-switch cj-batch-autogen" id="cjBatchSharedSwitchWrap">
                <input type="checkbox" id="cjBatchAllowShared" checked>
                <i></i>
                <span>允许同手机/邮箱建多家企业</span>
              </label>
            </div>
          </div>
          <div id="cjBatchTablePanel" class="cj-batch-panel">
            <div class="cj-batch-grid-wrap">
              <table class="cj-batch-grid cj-batch-grid-clean">
                <thead><tr><th style="width:40px">#</th><th>企业 / 客户名称 <em>*</em></th><th>登录账号（手机号或邮箱）<em>*</em></th><th style="width:175px">初始密码（可选）</th><th style="width:170px">项目备注（可选）</th><th style="width:38px"></th></tr></thead>
                <tbody id="cjBatchRows"></tbody>
              </table>
            </div>
          </div>
          <div id="cjBatchPastePanel" class="cj-batch-panel" hidden>
            <div class="cj-batch-paste-tip">格式：<code>企业名称, 手机号或邮箱, 初始密码(可留空), 项目备注(可留空)</code>，支持直接从 Excel 复制粘贴（支持多行使用同一手机号或邮箱）</div>
            <textarea id="cjBatchPasteText" class="cj-batch-paste" rows="8" placeholder="示例环保科技有限公司, 13800138001, , 2026年度ESG报告&#10;示例新能源股份有限公司, esg@example.com, EsG202688, 2026年度ESG报告"></textarea>
            <div class="cj-batch-paste-bar">
              <span id="cjBatchPasteStats" class="cj-batch-stats">等待粘贴或导入文件…</span>
              <button type="button" class="btn sm secondary" id="cjBatchSyncToTable">载入表格核对</button>
            </div>
          </div>
          <div id="cjBatchSharedPanel" class="cj-batch-panel" hidden>
            <div class="cj-batch-paste-tip">用一个手机号或邮箱批量开通多家独立企业账号：系统自动分配 <code>账号</code>、<code>账号#2</code>、<code>账号#3</code>…，各企业拥有独立报告与资料库；用共用手机号/邮箱登录时可直接选择进入哪家企业。</div>
            <div class="cj-form-grid-2 cj-batch-shared-grid">
              <label class="cj-field"><span>共用手机号或邮箱 <em>*</em></span><input id="cjBatchSharedContact" maxlength="160" placeholder="例如：13800138000 或 esg@group.com"></label>
              <label class="cj-field"><span>统一项目备注（选填）</span><input id="cjBatchSharedOrder" maxlength="160" placeholder="例如：2026 年度集团 ESG 项目"></label>
            </div>
            <label class="cj-field">
              <span>企业名称清单（每行一家企业，最多 100 家）<em>*</em></span>
              <textarea id="cjBatchSharedCompanies" class="cj-batch-paste" rows="7" placeholder="北京某集团环保科技有限公司&#10;北京某集团新能源股份有限公司&#10;北京某集团智慧水务有限公司"></textarea>
            </label>
            <div class="cj-batch-paste-bar">
              <span id="cjBatchSharedStats" class="cj-batch-stats">请输入共用手机号/邮箱及企业名称清单…</span>
            </div>
          </div>
        </div>
        <footer class="cj-modal-footer">
          <div class="cj-batch-foot-left" id="cjBatchTableFoot">
            <button type="button" class="btn sm secondary" id="cjBatchAdd1">+ 添加 1 行</button>
            <button type="button" class="btn sm secondary" id="cjBatchAdd5">+ 添加 5 行</button>
            <span id="cjBatchRowStats" class="cj-batch-stats"></span>
          </div>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn ghost" data-bc-close>取消</button>
            <button type="button" class="btn primary" id="cjBatchSubmit">开始批量创建</button>
          </div>
        </footer>
      </div>
      <div id="cjBatchResult" hidden></div>
    </section>`;
    document.body.append(mask);

    let mode = "table";
    let createdAny = false;
    const errBox = mask.querySelector("#cjBatchErr");
    const rowsBody = mask.querySelector("#cjBatchRows");
    const rowStats = mask.querySelector("#cjBatchRowStats");
    const pasteArea = mask.querySelector("#cjBatchPasteText");
    const pasteStats = mask.querySelector("#cjBatchPasteStats");
    const defaultPwdInput = mask.querySelector("#cjBatchDefaultPwd");
    const autoPwdCheck = mask.querySelector("#cjBatchAutoPwd");
    const allowSharedCheck = mask.querySelector("#cjBatchAllowShared");
    const sharedContactInput = mask.querySelector("#cjBatchSharedContact");
    const sharedOrderInput = mask.querySelector("#cjBatchSharedOrder");
    const sharedCompaniesArea = mask.querySelector("#cjBatchSharedCompanies");
    const sharedStats = mask.querySelector("#cjBatchSharedStats");
    const submitBtn = mask.querySelector("#cjBatchSubmit");
    const editorWrap = mask.querySelector("#cjBatchEditor");
    const resultWrap = mask.querySelector("#cjBatchResult");
    const tableFoot = mask.querySelector("#cjBatchTableFoot");

    const showErr = msg => {
      if (!msg) { errBox.hidden = true; errBox.textContent = ""; }
      else { errBox.textContent = msg; errBox.hidden = false; }
    };
    const isValidContact = val => {
      const raw = String(val || "").trim();
      const phone = raw.replace(/[\s-]+/g, "").replace(/^\+?86/, "");
      return /^1[3-9]\d{9}$/.test(phone) || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw);
    };
    const reindexRows = () => {
      const trs = [...rowsBody.querySelectorAll("tr")];
      let filled = 0;
      trs.forEach((tr, i) => {
        tr.querySelector(".cj-batch-idx").textContent = String(i + 1);
        const c = tr.querySelector('[data-col="companyName"]').value.trim();
        const u = tr.querySelector('[data-col="username"]').value.trim();
        if (c || u) filled += 1;
      });
      rowStats.textContent = `已填 ${filled} / ${trs.length} 行`;
    };
    const addRow = (item = {}) => {
      if (rowsBody.children.length >= 100) return toast("单次最多批量创建 100 个客户账号", "error");
      const tr = document.createElement("tr");
      tr.innerHTML = `<td class="cj-batch-idx"></td><td><input data-col="companyName" maxlength="160" placeholder="输入企业全称" value="${escape(item.companyName || "")}"></td><td><input data-col="username" maxlength="160" placeholder="11位手机号或邮箱" value="${escape(item.username || "")}"></td><td><input data-col="password" maxlength="64" placeholder="留空自动生成" value="${escape(item.password || "")}"></td><td><input data-col="orderLabel" maxlength="160" placeholder="项目备注" value="${escape(item.orderLabel || "")}"></td><td><button type="button" class="cj-batch-del" title="删除此行" aria-label="删除此行">×</button></td>`;
      tr.querySelectorAll("input").forEach(inp => inp.addEventListener("input", reindexRows));
      tr.querySelector(".cj-batch-del").onclick = () => {
        if (rowsBody.children.length <= 1) {
          tr.querySelectorAll("input").forEach(inp => { inp.value = ""; });
        } else {
          tr.remove();
        }
        reindexRows();
      };
      rowsBody.append(tr);
      reindexRows();
    };
    const collectTableItems = () => [...rowsBody.querySelectorAll("tr")].map(tr => ({
      companyName: tr.querySelector('[data-col="companyName"]').value.trim(),
      username: tr.querySelector('[data-col="username"]').value.trim(),
      password: tr.querySelector('[data-col="password"]').value.trim(),
      orderLabel: tr.querySelector('[data-col="orderLabel"]').value.trim(),
    })).filter(row => row.companyName || row.username || row.password || row.orderLabel);

    const updatePastePreview = () => {
      const parsed = parseBatchClientLines(pasteArea.value);
      if (!parsed.length) {
        pasteStats.textContent = "等待粘贴或导入文件…";
        return parsed;
      }
      const valid = parsed.filter(r => r.companyName.length >= 2 && isValidContact(r.username)).length;
      const invalid = parsed.length - valid;
      pasteStats.textContent = `已解析 ${parsed.length} 家（格式通过 ${valid} 家${invalid > 0 ? `，待修正 ${invalid} 家` : ""}）`;
      return parsed;
    };

    const parseSharedCompanies = () => String(sharedCompaniesArea?.value || "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map(s => s.trim())
      .filter(Boolean);
    const updateSharedPreview = () => {
      const contact = String(sharedContactInput?.value || "").trim();
      const list = parseSharedCompanies();
      if (!contact && !list.length) {
        sharedStats.textContent = "请输入共用手机号/邮箱及企业名称清单…";
        return;
      }
      const contactOk = isValidContact(contact);
      sharedStats.textContent = `${contactOk ? `共用账号：${contact}` : "请填写有效的 11 位手机号或邮箱"} · 已输入 ${list.length} 家企业（上限 100 家）`;
    };

    const switchTab = next => {
      mode = next;
      showErr("");
      mask.querySelectorAll("[data-batch-tab]").forEach(btn => btn.classList.toggle("is-active", btn.dataset.batchTab === next));
      mask.querySelector("#cjBatchTablePanel").hidden = next !== "table";
      mask.querySelector("#cjBatchPastePanel").hidden = next !== "paste";
      mask.querySelector("#cjBatchSharedPanel").hidden = next !== "shared";
      if (tableFoot) tableFoot.style.visibility = next === "table" ? "visible" : "hidden";
      if (next === "paste") updatePastePreview();
      if (next === "shared") updateSharedPreview();
    };

    for (let i = 0; i < 3; i += 1) addRow();

    const close = async () => {
      mask.remove();
      if (createdAny && onCreated) await onCreated();
    };
    mask.querySelector(".cj-modal-close-btn").onclick = close;
    mask.querySelector("[data-bc-close]").onclick = close;
    mask.onclick = event => { if (event.target === mask) close(); };
    mask.querySelectorAll("[data-batch-tab]").forEach(btn => btn.onclick = () => switchTab(btn.dataset.batchTab));
    mask.querySelector("#cjBatchAdd1").onclick = () => addRow();
    mask.querySelector("#cjBatchAdd5").onclick = () => { for (let i = 0; i < 5; i += 1) addRow(); };
    pasteArea.addEventListener("input", updatePastePreview);
    sharedContactInput?.addEventListener("input", updateSharedPreview);
    sharedCompaniesArea?.addEventListener("input", updateSharedPreview);
    mask.querySelector("#cjBatchSyncToTable").onclick = () => {
      const parsed = parseBatchClientLines(pasteArea.value);
      if (!parsed.length) return showErr("请先在文本框中粘贴企业清单或导入 CSV 文件");
      rowsBody.innerHTML = "";
      parsed.slice(0, 100).forEach(addRow);
      switchTab("table");
      toast(`已载入 ${Math.min(parsed.length, 100)} 行到表格，可核对后创建`, "success");
    };
    mask.querySelector("#cjBatchDownloadTpl").onclick = () => {
      const csv = "\uFEFF企业名称,登录账号(手机号或邮箱),初始密码(留空自动生成),项目备注\n示例绿色科技有限公司,13800138001,,2026年度ESG报告\n示例新材料股份有限公司,esg@example.com,EsG202688,2026年度ESG报告\n";
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "批量新建客户账号模板.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    mask.querySelector("#cjBatchCsvFile").onchange = async event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      const content = await file.text();
      const parsed = parseBatchClientLines(content);
      if (!parsed.length) return showErr("未从文件中解析到有效企业行，请参考 CSV 模板格式");
      pasteArea.value = content;
      rowsBody.innerHTML = "";
      parsed.slice(0, 100).forEach(addRow);
      switchTab("table");
      toast(`已从「${file.name}」导入 ${Math.min(parsed.length, 100)} 行`, "success");
    };

    const renderResult = summary => {
      editorWrap.hidden = true;
      resultWrap.hidden = false;
      const results = Array.isArray(summary.results) ? summary.results : [];
      const createdRows = results.filter(r => r.ok);
      resultWrap.innerHTML = `
        <div class="cj-modal-body">
          <div class="cj-batch-result-summary">
            <div class="cj-batch-stat is-ok"><span>成功创建</span><b>${summary.createdCount}</b></div>
            <div class="cj-batch-stat ${summary.failedCount > 0 ? "is-err" : ""}"><span>跳过 / 失败</span><b>${summary.failedCount}</b></div>
            <div class="cj-batch-stat"><span>总处理条数</span><b>${summary.total}</b></div>
          </div>
          <p class="cj-modal-desc" style="margin-bottom:12px">新创建的公司账号已同步至共享客户池，<strong>所有员工账号均可直接查看与进入填报</strong>。初始密码仅本次展示，请及时复制或导出保存。</p>
          <div class="cj-batch-grid-wrap">
            <table class="cj-batch-grid">
              <thead><tr><th style="width:40px">#</th><th>企业名称</th><th>登录账号</th><th>初始密码</th><th>结果</th></tr></thead>
              <tbody>${results.map(r => `<tr><td class="cj-batch-idx">${r.index}</td><td><b>${escape(r.companyName || "—")}</b></td><td>${escape(r.username || "—")}</td><td>${r.ok ? `<code class="cj-pwd-code">${escape(r.initialPassword)}</code>` : "—"}</td><td>${r.ok ? '<span class="cj-batch-status-ok">已创建</span>' : `<span class="cj-batch-status-err">${escape(r.error || "失败")}</span>`}</td></tr>`).join("")}</tbody>
            </table>
          </div>
        </div>
        <footer class="cj-modal-footer">
          <div class="cj-batch-foot-left">
            ${createdRows.length ? `<button type="button" class="btn secondary" id="cjBatchCopyRes">一键复制账号密码</button><button type="button" class="btn secondary" id="cjBatchExportRes">${uiIcon("download")}<span>导出 CSV 凭据表</span></button>` : '<button type="button" class="btn secondary" id="cjBatchBackEdit">返回修改</button>'}
          </div>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn primary" id="cjBatchDone">${createdRows.length ? "完成并刷新列表" : "关闭"}</button>
          </div>
        </footer>`;

      resultWrap.querySelector("#cjBatchDone").onclick = close;
      resultWrap.querySelector("#cjBatchBackEdit")?.addEventListener("click", () => {
        resultWrap.hidden = true;
        editorWrap.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "开始批量创建";
      });
      resultWrap.querySelector("#cjBatchCopyRes")?.addEventListener("click", async () => {
        const tsv = ["企业名称\t登录账号\t初始密码\t项目备注", ...createdRows.map(r => `${r.companyName}\t${r.username}\t${r.initialPassword}\t${r.orderLabel || ""}`)].join("\n");
        try {
          await navigator.clipboard.writeText(tsv);
          toast(`已复制 ${createdRows.length} 个客户账号凭据（可直接粘贴到 Excel）`, "success");
        } catch {
          toast("浏览器限制自动复制，请使用「导出 CSV 凭据表」保存", "error");
        }
      });
      resultWrap.querySelector("#cjBatchExportRes")?.addEventListener("click", () => {
        const csvCell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const csv = "\uFEFF" + [
          "企业名称,登录账号,初始密码,项目备注",
          ...createdRows.map(r => [r.companyName, r.username, r.initialPassword, r.orderLabel || ""].map(csvCell).join(",")),
        ].join("\n") + "\n";
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = `客户账号凭据_${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        toast("CSV 凭据表已下载", "success");
      });
    };

    submitBtn.onclick = async () => {
      showErr("");
      const defaultPassword = defaultPwdInput.value.trim();
      if (defaultPassword && defaultPassword.length < 8) return showErr("统一初始密码至少 8 位");
      let reqBody;
      let count = 0;
      if (mode === "shared") {
        const sharedContact = String(sharedContactInput?.value || "").trim();
        const companyNames = parseSharedCompanies();
        if (!isValidContact(sharedContact)) return showErr("请填写有效的 11 位手机号或邮箱地址");
        if (!companyNames.length) return showErr("请至少输入一家企业名称（每行一家）");
        if (companyNames.length > 100) return showErr("单次最多批量创建 100 个客户账号，请分批提交");
        count = companyNames.length;
        reqBody = {
          sharedContact,
          companyNames,
          orderLabel: String(sharedOrderInput?.value || "").trim(),
          allowSharedContact: true,
          defaultPassword,
          autoGeneratePassword: autoPwdCheck.checked,
        };
      } else {
        const items = mode === "paste" ? parseBatchClientLines(pasteArea.value) : collectTableItems();
        if (!items.length) return showErr("请至少填写一条企业名称与登录账号");
        if (items.length > 100) return showErr("单次最多批量创建 100 个客户账号，请分批提交");
        count = items.length;
        reqBody = {
          items,
          allowSharedContact: Boolean(allowSharedCheck?.checked),
          defaultPassword,
          autoGeneratePassword: autoPwdCheck.checked,
        };
      }
      submitBtn.disabled = true;
      submitBtn.textContent = `正在创建 ${count} 家企业…`;
      try {
        const summary = await staffApi("/api/staff/clients/batch", {
          method: "POST",
          body: JSON.stringify(reqBody),
        });
        if (summary.createdCount > 0) {
          createdAny = true;
          toast(`批量创建完成：成功 ${summary.createdCount} 家${summary.failedCount ? `，跳过 ${summary.failedCount} 家` : ""}`, "success");
        }
        renderResult(summary);
      } catch (error) {
        showErr(error.message || "批量创建客户失败");
        submitBtn.disabled = false;
        submitBtn.textContent = "开始批量创建";
      }
    };
  }
  function openEditClientProfileModal(profile, { saveUrl, isStaffRole }, onSaved) {
    document.querySelector(".cj-edit-profile-mask")?.remove();
    const p = profile || {};
    const casesText = (Array.isArray(p.case_summary) ? p.case_summary : [])
      .map(c => `${c.title || "实践案例"}｜${c.module || "企业实践"}｜${c.summary || ""}`).join("\n");
    const awardsText = (Array.isArray(p.awards) ? p.awards : [])
      .map(a => `${a.year || ""}｜${a.name || ""}｜${a.issuer || ""}`).join("\n");
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-edit-profile-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-modal-refined cj-edit-profile-card" role="dialog" aria-modal="true" aria-labelledby="cjEditProfileTitle">
      <header class="cj-modal-head">
        <div class="cj-modal-title-group">
          <span class="cj-modal-icon-badge">${uiIcon("building")}</span>
          <div>
            <h2 id="cjEditProfileTitle">编辑企业全息档案</h2>
            <p class="cj-modal-subtitle">此处保存的企业信息将与 ESG 填报工作台实时同步，供 AI 生成直接引用</p>
          </div>
        </div>
        <button type="button" class="cj-modal-close-btn" aria-label="关闭">×</button>
      </header>
      <form id="cjEditProfileForm" class="cj-modal-form-refined">
        <div class="cj-modal-body">
          <div id="cjEditProfileErr" class="cj-inline-error" hidden></div>
          <div class="cj-form-section">
            <div class="cj-form-grid-2">
              <label class="cj-field"><span>企业名称</span><input name="company_name" maxlength="200" value="${escape(p.company_name || "")}" placeholder="企业工商注册全称"></label>
              <label class="cj-field"><span>所属行业</span><input name="industry_name" maxlength="160" value="${escape(p.industry_name || "")}" placeholder="例如：智能制造 / 汽车服务 / 环保科技"></label>
            </div>
            <label class="cj-field"><span>企业地址</span><input name="company_address" maxlength="300" value="${escape(p.company_address || "")}" placeholder="总部或主要办公/生产基地地址"></label>
            <div class="cj-form-grid-2">
              <label class="cj-field"><span>企业类型</span><input name="company_type" maxlength="120" value="${escape(p.company_type || "")}" placeholder="例如：民营 / 国有及国有控股 / 外商投资"></label>
              <label class="cj-field"><span>企业规模</span><input name="company_scale" maxlength="160" value="${escape(p.company_scale || "")}" placeholder="例如：大型企业 / 中型企业 / 小微企业"></label>
            </div>
            <div class="cj-form-grid-2">
              <label class="cj-field"><span>成立年限</span><input name="established_years" maxlength="60" value="${escape(p.established_years || "")}" placeholder="例如：10-20年"></label>
              <label class="cj-field"><span>是否上市</span><input name="is_listed" maxlength="20" value="${escape(p.is_listed || "")}" placeholder="是 / 否"></label>
            </div>
            <label class="cj-field"><span>企业资质（用顿号或逗号分隔）</span><input name="qualifications_text" maxlength="300" value="${escape((Array.isArray(p.qualifications) ? p.qualifications : []).join("、"))}" placeholder="例如：国高新、专精特新、国家小巨人"></label>
            <label class="cj-field"><span>主营业务简介</span><textarea name="business_summary" rows="2" maxlength="800" placeholder="核心产品、主营服务及业务布局">${escape(p.business_summary || "")}</textarea></label>
            <label class="cj-field"><span>案例简介（每行一条，格式：标题｜ESG维度｜简介内容）</span><textarea name="case_summary_text" rows="4" placeholder="绿色产线改造｜环境维度｜2025年完成车间光伏铺设与余热回收改造，年减碳1200吨">${escape(casesText)}</textarea></label>
            <label class="cj-field"><span>获得奖项与荣誉（每行一条，格式：年份｜奖项名称｜颁发机构）</span><textarea name="awards_text" rows="4" placeholder="2025｜国家级专精特新“小巨人”企业｜工信部">${escape(awardsText)}</textarea></label>
          </div>
        </div>
        <footer class="cj-modal-footer">
          <span class="cj-modal-foot-note">手动修改后不会再被后续自动提取覆盖</span>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn ghost" data-ep-close>取消</button>
            <button type="submit" class="btn primary">保存企业档案</button>
          </div>
        </footer>
      </form>
    </section>`;
    document.body.append(mask);
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close-btn").onclick = close;
    mask.querySelector("[data-ep-close]").onclick = close;
    mask.onclick = e => { if (e.target === mask) close(); };
    mask.querySelector("#cjEditProfileForm").onsubmit = async e => {
      e.preventDefault();
      const errBox = mask.querySelector("#cjEditProfileErr");
      errBox.hidden = true;
      const fd = new FormData(e.currentTarget);
      const parseLines = raw => String(raw || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const case_summary = parseLines(fd.get("case_summary_text")).map(line => {
        const parts = line.split(/[｜|]/).map(s => s.trim());
        if (parts.length >= 3) return { title: parts[0] || "企业实践案例", module: parts[1] || "企业实践", summary: parts.slice(2).join("｜"), source_file: "人工维护" };
        if (parts.length === 2) return { title: parts[0] || "企业实践案例", module: "企业实践", summary: parts[1], source_file: "人工维护" };
        return { title: "企业实践案例", module: "企业实践", summary: parts[0], source_file: "人工维护" };
      }).filter(c => c.summary);
      const awards = parseLines(fd.get("awards_text")).map(line => {
        const parts = line.split(/[｜|]/).map(s => s.trim());
        if (parts.length >= 3) return { year: parts[0], name: parts[1], issuer: parts.slice(2).join("｜"), source_file: "人工维护" };
        if (parts.length === 2) return /^\d{4}$/.test(parts[0]) ? { year: parts[0], name: parts[1], issuer: "", source_file: "人工维护" } : { year: "", name: parts[0], issuer: parts[1], source_file: "人工维护" };
        return { year: "", name: parts[0], issuer: "", source_file: "人工维护" };
      }).filter(a => a.name);
      const qualifications = String(fd.get("qualifications_text") || "")
        .split(/[、,，;；]+/u).map(s => s.trim()).filter(Boolean).slice(0, 20);
      const payload = {
        company_name: String(fd.get("company_name") || "").trim(),
        industry_name: String(fd.get("industry_name") || "").trim(),
        company_address: String(fd.get("company_address") || "").trim(),
        company_type: String(fd.get("company_type") || "").trim(),
        company_scale: String(fd.get("company_scale") || "").trim(),
        established_years: String(fd.get("established_years") || "").trim(),
        is_listed: String(fd.get("is_listed") || "").trim(),
        qualifications,
        business_summary: String(fd.get("business_summary") || "").trim(),
        case_summary,
        awards,
      };
      const btn = e.currentTarget.querySelector("button[type=submit]");
      btn.disabled = true;
      btn.textContent = "正在保存…";
      try {
        const saved = isStaffRole
          ? await staffApi(saveUrl, { method: "PUT", body: JSON.stringify(payload) })
          : await accountApi(saveUrl, { method: "PUT", body: JSON.stringify(payload) });
        toast("企业全息档案已保存，ESG 填报将自动引用", "success");
        close();
        if (onSaved) await onSaved(saved);
      } catch (err) {
        errBox.textContent = err.message || "保存失败";
        errBox.hidden = false;
        btn.disabled = false;
        btn.textContent = "保存企业档案";
      }
    };
  }
  function openDeleteClientModal(client, actorRole, onDeleted) {
    document.querySelector(".cj-del-client-mask")?.remove();
    const isUnlocked = client.export_unlocked !== false;
    const blockedForStaff = isUnlocked && actorRole !== "owner";
    const expectedConfirm = String(client.username || client.company_name || "").trim();
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-del-client-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-modal-refined cj-del-client-card" role="dialog" aria-modal="true" aria-labelledby="cjDelClientTitle">
      <header class="cj-modal-head">
        <div class="cj-modal-title-group">
          <span class="cj-modal-icon-badge is-danger">${uiIcon("trash")}</span>
          <div>
            <h2 id="cjDelClientTitle">删除客户账号</h2>
            <p class="cj-modal-subtitle">${escape(client.company_name || client.username)}（账号：${escape(client.username)}）</p>
          </div>
        </div>
        <button type="button" class="cj-modal-close-btn" aria-label="关闭">×</button>
      </header>
      <form id="cjDelClientForm" class="cj-modal-form-refined">
        <div class="cj-modal-body">
          <div id="cjDelClientErr" class="cj-inline-error" hidden></div>
          <div class="cj-del-warning">
            <b>不可逆操作提醒</b>
            <p>删除后将永久清空该客户账号、全部 ESG 报告（${(client.reports || []).length} 份）、已提取企业画像以及资料库文件（${Number(client.file_count || 0)} 份），无法恢复。</p>
          </div>
          ${blockedForStaff
            ? `<div class="cj-inline-error">该客户已解锁为正式客户，员工账号无法直接删除。如需清理，请联系总管理员账号处理。</div>`
            : `${isUnlocked ? `<label class="cj-del-force-check"><input type="checkbox" id="cjDelForceCheck"><span>我确认该账号为已解锁正式客户，仍要以管理员权限强制永久删除</span></label>` : ""}
              <label class="cj-field">
                <span>请输入登录账号 <code>${escape(expectedConfirm)}</code> 确认删除<em>*</em></span>
                <input id="cjDelConfirmInput" autocomplete="off" placeholder="请输入：${escape(expectedConfirm)}">
              </label>`}
        </div>
        <footer class="cj-modal-footer">
          <span class="cj-modal-foot-note">${isUnlocked ? "已解锁正式客户保护" : "未解锁测试/试用账号"}</span>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn ghost" data-dc-close>取消</button>
            ${blockedForStaff ? "" : `<button type="submit" class="btn danger" id="cjDelSubmitBtn" disabled>确认永久删除</button>`}
          </div>
        </footer>
      </form>
    </section>`;
    document.body.append(mask);
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close-btn").onclick = close;
    mask.querySelector("[data-dc-close]").onclick = close;
    mask.onclick = e => { if (e.target === mask) close(); };
    if (blockedForStaff) return;
    const input = mask.querySelector("#cjDelConfirmInput");
    const forceCheck = mask.querySelector("#cjDelForceCheck");
    const submitBtn = mask.querySelector("#cjDelSubmitBtn");
    const syncBtn = () => {
      const val = String(input.value || "").trim();
      const matched = val === expectedConfirm || (client.company_name && val === String(client.company_name).trim());
      const forceOk = !isUnlocked || Boolean(forceCheck?.checked);
      submitBtn.disabled = !(matched && forceOk);
    };
    input.oninput = syncBtn;
    if (forceCheck) forceCheck.onchange = syncBtn;
    mask.querySelector("#cjDelClientForm").onsubmit = async e => {
      e.preventDefault();
      if (submitBtn.disabled) return;
      const errBox = mask.querySelector("#cjDelClientErr");
      errBox.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = "正在删除…";
      try {
        const forceQuery = isUnlocked && forceCheck?.checked ? "?force=1" : "";
        await staffApi(`/api/staff/clients/${encodeURIComponent(client.id)}${forceQuery}`, {
          method: "DELETE",
          body: JSON.stringify({ force: Boolean(isUnlocked && forceCheck?.checked) }),
        });
        toast(`客户「${client.company_name || client.username}」已永久删除`, "success");
        close();
        if (onDeleted) await onDeleted();
      } catch (err) {
        errBox.textContent = err.message || "删除失败";
        errBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "确认永久删除";
      }
    };
  }
  async function renderClientFilesPage(host, { role, clients = [], initialClientId = null } = {}) {
    const isStaffRole = role === "staff" || role === "owner";
    let selectedClientId = isStaffRole
      ? String(initialClientId || clients[0]?.id || "")
      : "self";
    let activeModule = "all";
    let uploading = false;
    let pollTimer = null;
    const stopPoll = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };

    const renderShell = () => {
      if (isStaffRole) {
        host.innerHTML = `<section class="home-card cf-vault-card">
          <div class="cf-vault-head">
            <div class="cj-modal-title-group">
              <span class="cj-modal-icon-badge">${uiIcon("folder")}</span>
              <div>
                <h2>客户资料库 · 企业全息档案</h2>
                <p>上传 .doc / .docx / .pdf 后自动归类至 ESG 模块并抽取企业基础信息、案例与奖项；ESG 报告填报时直连引用，无需重复上传</p>
              </div>
            </div>
          </div>
          <div class="cf-vault-layout">
            <aside class="cf-sidebar">
              <div class="cf-search-box">${uiIcon("search")}<input id="cfClientSearch" placeholder="搜索企业或账号…" aria-label="搜索企业"></div>
              <div id="cfClientList" class="cf-client-list">${clients.map(c => `<button type="button" class="cf-client-item ${String(c.id) === selectedClientId ? "is-active" : ""}" data-cf-client="${escape(c.id)}"><div><b>${escape(c.company_name || c.username)}</b><small>${escape(c.username)}</small></div><span class="cf-count-pill" data-cf-count="${escape(c.id)}">${Number(c.file_count || 0)} 份</span></button>`).join("") || '<p class="home-no-data">暂无客户账号</p>'}</div>
            </aside>
            <div id="cfVaultMain" class="cf-main"><p class="home-no-data">请选择左侧企业查看资料</p></div>
          </div>
        </section>`;
        host.querySelector("#cfClientSearch")?.addEventListener("input", e => {
          const q = e.target.value.trim().toLowerCase();
          host.querySelectorAll("[data-cf-client]").forEach(btn => {
            btn.hidden = Boolean(q) && !btn.textContent.toLowerCase().includes(q);
          });
        });
        host.querySelectorAll("[data-cf-client]").forEach(btn => btn.onclick = () => {
          stopPoll();
          selectedClientId = btn.dataset.cfClient;
          activeModule = "all";
          host.querySelectorAll("[data-cf-client]").forEach(b => b.classList.toggle("is-active", b === btn));
          loadDossier();
        });
      } else {
        host.innerHTML = `<section class="home-card cf-vault-card">
          <div class="cf-vault-head">
            <div class="cj-modal-title-group">
              <span class="cj-modal-icon-badge">${uiIcon("folder")}</span>
              <div>
                <h2>企业资料与全息档案</h2>
                <p>上传 .doc / .docx / .pdf 文档后自动抽取企业信息、案例与奖项并智能归类；ESG 填报工作台自动调用</p>
              </div>
            </div>
          </div>
          <div id="cfVaultMain" class="cf-main cf-main-single"><p class="home-no-data">正在加载企业资料…</p></div>
        </section>`;
      }
    };

    const loadDossier = async ({ silent = false } = {}) => {
      stopPoll();
      const main = host.querySelector("#cfVaultMain");
      if (!main || !main.isConnected) return;
      if (isStaffRole && !selectedClientId) {
        main.innerHTML = '<p class="home-no-data">请先在首页新建客户账号，再上传对应企业资料。</p>';
        return;
      }
      const currentClient = isStaffRole ? clients.find(c => String(c.id) === selectedClientId) : null;
      const dossierUrl = isStaffRole ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/dossier` : "/api/account/dossier";
      const uploadUrl = isStaffRole ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/files` : "/api/account/files";
      const profileSaveUrl = isStaffRole ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/profile` : "/api/account/profile/dossier";
      const token = isStaffRole ? state.staffToken : (state.token || state.staffToken);
      if (!silent) main.innerHTML = '<p class="home-no-data">正在读取企业档案与资料列表…</p>';
      let dossier;
      try {
        dossier = isStaffRole ? await staffApi(dossierUrl) : await accountApi(dossierUrl);
      } catch (err) {
        if (!silent) main.innerHTML = `<div class="cj-inline-error">${escape(err.message || "资料读取失败")}</div>`;
        return;
      }
      if (!main.isConnected) return;
      const profile = dossier?.profile || {};
      const files = Array.isArray(dossier?.files) ? dossier.files : [];
      const modules = Array.isArray(dossier?.modules) ? dossier.modules : [];
      if (isStaffRole && currentClient) {
        currentClient.file_count = files.length;
        const badge = host.querySelector(`[data-cf-count="${CSS.escape(selectedClientId)}"]`);
        if (badge) badge.textContent = `${files.length} 份`;
      }
      const totalSize = files.reduce((s, f) => s + Number(f.file_size || 0), 0);
      const parsedCount = files.filter(f => f.parse_status === "parsed").length;
      const parsingCount = files.filter(f => f.parse_status === "queued" || f.parse_status === "parsing").length;
      const extClass = ext => ext === ".pdf" ? "is-pdf" : ext === ".docx" ? "is-docx" : "is-doc";
      const extText = ext => String(ext || "").replace(/^\./, "").toUpperCase() || "DOC";
      const engineLabel = eng => {
        if (!eng) return "本地提取";
        if (eng.includes("mineru")) return "MinerU 高精度";
        if (eng.includes("antiword") || eng.includes("catdoc")) return "Word 提取";
        return "本地提取";
      };
      const statusBadge = f => {
        if (f.parse_status === "queued" || f.parse_status === "parsing") return `<span class="cf-status-pill is-parsing">解析归类中…</span>`;
        if (f.parse_status === "parsed") return `<span class="cf-status-pill is-parsed">${escape(engineLabel(f.parse_engine))} · ${Number(f.extracted_chars || 0).toLocaleString()} 字</span>`;
        if (f.parse_status === "failed") return `<span class="cf-status-pill is-failed" title="${escape(f.parse_error || "解析失败")}">解析失败</span>`;
        return `<span class="cf-status-pill is-pending">待解析</span>`;
      };
      const moduleCounts = files.reduce((acc, f) => {
        const key = f.esg_module || "general";
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});
      const visibleFiles = activeModule === "all" ? files : files.filter(f => (f.esg_module || "general") === activeModule);
      const srcTip = field => profile.source_map?.[field] ? `<em class="cf-src-tip" title="来源：${escape(profile.source_map[field])}">来源：${escape(profile.source_map[field].slice(0, 18))}${profile.source_map[field].length > 18 ? "…" : ""}</em>` : "";
      const cases = Array.isArray(profile.case_summary) ? profile.case_summary : [];
      const awards = Array.isArray(profile.awards) ? profile.awards : [];
      const qualifications = Array.isArray(profile.qualifications) ? profile.qualifications : [];
      const metrics = Array.isArray(profile.performance_metrics) ? profile.performance_metrics : [];
      const highlights = Array.isArray(profile.esg_highlights) ? profile.esg_highlights : [];
      const metaBadges = [
        profile.established_years ? `成立 ${profile.established_years}` : "",
        profile.is_listed ? `上市：${profile.is_listed}` : "",
        ...qualifications,
      ].filter(Boolean);

      const metricsBlockHtml = metrics.length ? `<details class="cf-metrics-details" open>
        <summary><span>${uiIcon("table")}<b>主要经济指标及社会责任绩效表</b></span><em>已提取 ${metrics.length} 项双年度指标（ESG 填报直连引用）</em></summary>
        <div class="cf-metrics-wrap">
          <table class="cf-metrics-table">
            <thead><tr><th>维度</th><th>指标名称</th><th>单位</th><th>2024 年</th><th>2023 年</th><th>备注</th></tr></thead>
            <tbody>${metrics.map(m => `<tr><td><span class="cf-dim-tag">${escape(m.dimension || "综合")}</span></td><td><b>${escape(m.name)}</b></td><td>${escape(m.unit || "—")}</td><td class="num">${escape(m.year_2024 || "—")}</td><td class="num">${escape(m.year_2023 || "—")}</td><td>${escape(m.note || "")}</td></tr>`).join("")}</tbody>
          </table>
        </div>
      </details>` : "";

      const dossierCardHtml = `<section class="cf-dossier-card">
        <div class="cf-dossier-head">
          <div class="cf-dossier-title">
            <span class="cf-dossier-icon">${uiIcon("building")}</span>
            <div>
              <h3>${escape(profile.company_name || currentClient?.company_name || currentClient?.username || "企业全息信息卡")}</h3>
              <small>${parsedCount > 0 ? `已从 ${parsedCount} 份文档自动汇总 · ESG 填报工作台直连同步` : "上传企业介绍、申报书、荣誉或年报文档后，AI 将自动抽取并填充此处信息"}${parsingCount > 0 ? ` · ${parsingCount} 份解析中…` : ""}</small>
            </div>
          </div>
          <button type="button" class="btn sm secondary" id="cfEditProfileBtn">${uiIcon("edit")}<span>编辑企业档案</span></button>
        </div>
        ${metaBadges.length ? `<div class="cf-qual-row">${metaBadges.map(tag => `<span class="cf-qual-pill">${escape(tag)}</span>`).join("")}</div>` : ""}
        <div class="cf-info-grid">
          <div class="cf-info-item"><span>企业名称 ${srcTip("company_name")}</span><b>${escape(profile.company_name || "待补充")}</b></div>
          <div class="cf-info-item"><span>企业地址 ${srcTip("company_address")}</span><b>${escape(profile.company_address || "待补充")}</b></div>
          <div class="cf-info-item"><span>企业类型 ${srcTip("company_type")}</span><b>${escape(profile.company_type || "待补充")}</b></div>
          <div class="cf-info-item"><span>企业规模 ${srcTip("company_scale")}</span><b>${escape(profile.company_scale || "待补充")}</b></div>
          <div class="cf-info-item"><span>所属行业 ${srcTip("industry_name")}</span><b>${escape(profile.industry_name || "待补充")}</b></div>
          <div class="cf-info-item"><span>主营业务 ${srcTip("business_summary")}</span><b>${escape(profile.business_summary || "待补充")}</b></div>
        </div>
        <div class="cf-dossier-blocks">
          <div class="cf-dossier-block">
            <div class="cf-block-head">${uiIcon("spark")}<b>案例简介</b><span>${cases.length} 项</span></div>
            ${cases.length
              ? `<div class="cf-case-list">${cases.map(c => `<article class="cf-case-card"><div class="cf-case-top"><strong>${escape(c.title || "企业实践案例")}</strong>${c.module ? `<span class="cf-mod-chip">${escape(c.module)}</span>` : ""}</div><p>${escape(c.summary || "")}</p>${c.source_file ? `<small>来源：${escape(c.source_file)}</small>` : ""}</article>`).join("")}</div>`
              : `<p class="cf-block-empty">暂无抽取到的代表案例，上传企业介绍或 ESG 案例申报书后将自动汇总。</p>`}
          </div>
          <div class="cf-dossier-block">
            <div class="cf-block-head">${uiIcon("award")}<b>获得奖项与荣誉</b><span>${awards.length} 项</span></div>
            ${awards.length
              ? `<div class="cf-award-list">${awards.map(a => `<span class="cf-award-pill" title="${escape([a.year && `${a.year}年`, a.name, a.issuer && `颁发：${a.issuer}`, a.source_file && `来源：${a.source_file}`].filter(Boolean).join(" · "))}">${a.year ? `<em>${escape(a.year)}</em>` : ""}<b>${escape(a.name)}</b>${a.issuer ? `<small>${escape(a.issuer)}</small>` : ""}</span>`).join("")}</div>`
              : `<p class="cf-block-empty">暂无获奖与资质记录，上传企业荣誉/资质文件后自动识别。</p>`}
          </div>
        </div>
        ${metricsBlockHtml}
        ${highlights.length && !metrics.length ? `<div class="cf-highlights"><small>AI 识别的关键 ESG 事实：</small>${highlights.slice(0, 6).map(h => `<span class="cf-hl-chip">${escape(h)}</span>`).join("")}</div>` : ""}
        <div class="cf-ai-disclaimer" role="note"><b>注意事项：</b>以上企业基础信息、案例简介、获得奖项及文档 ESG 模块归类由人工智能（含 OCR 解析）自动抽取汇总，可能存在识别偏差或遗漏，仅供参考；正式披露前请核对原件，如有误差请点击「编辑企业档案」手动修正。</div>
      </section>`;

      const moduleTabsHtml = `<div class="cf-module-tabs" role="tablist">
        <button type="button" class="cf-mod-tab ${activeModule === "all" ? "is-active" : ""}" data-cf-mod="all">全部 (${files.length})</button>
        ${modules.map(m => {
          const cnt = moduleCounts[m.id] || 0;
          if (!cnt && activeModule !== m.id) return "";
          return `<button type="button" class="cf-mod-tab ${activeModule === m.id ? "is-active" : ""}" data-cf-mod="${escape(m.id)}">${escape(m.label)} (${cnt})</button>`;
        }).join("")}
      </div>`;

      main.innerHTML = `
        ${dossierCardHtml}
        <div class="cf-main-head">
          <div>
            <h3>企业文档库</h3>
            <small>共 ${files.length} 份文件 · 已解析 ${parsedCount} 份 · 占用 ${formatFileSize(totalSize)}</small>
          </div>
          <div class="cf-main-head-acts">
            <button type="button" class="btn sm ghost" id="cfRefreshBtn" title="刷新解析进度">${uiIcon("refresh")}<span>刷新状态</span></button>
            <label class="btn primary cf-upload-trigger">
              <input type="file" id="cfFilePicker" accept=".doc,.docx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple hidden>
              ${uiIcon("upload")}<span>上传并自动分析</span>
            </label>
          </div>
        </div>
        <div class="cf-dropzone" id="cfDropzone">
          <span class="cf-drop-icon">${uiIcon("upload")}</span>
          <div><b>拖拽 .doc / .docx / .pdf 文件到此处上传</b><small>原生流式直传不卡顿（单文件 ≤ 30 MB）· 上传后后台自动提取文字、判断 ESG 所属模块并回填企业全息档案</small></div>
        </div>
        <div id="cfProgressList" class="cf-progress-list"></div>
        ${moduleTabsHtml}
        <div class="cf-file-list">${visibleFiles.map(f => `<article class="cf-file-card">
          <span class="cf-ext-badge ${extClass(f.file_ext)}">${escape(extText(f.file_ext))}</span>
          <div class="cf-file-meta">
            <div class="cf-file-title-row">
              <b title="${escape(f.file_name)}">${escape(f.file_name)}</b>
              <span class="cf-mod-chip">${escape(f.esg_module_label || "待归类")}</span>
              ${statusBadge(f)}
            </div>
            <small>${formatFileSize(f.file_size)} · ${f.uploaded_by_name ? `上传人：${escape(f.uploaded_by_name)} · ` : ""}${f.created_at ? new Date(f.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}</small>
            ${f.ai_summary ? `<p class="cf-file-summary">${escape(f.ai_summary)}</p>` : ""}
            ${f.parse_status === "failed" && f.parse_error ? `<p class="cf-file-err">${escape(f.parse_error)}</p>` : ""}
          </div>
          <div class="cf-file-actions">
            ${f.file_ext === ".pdf" ? `<button type="button" class="btn sm secondary" data-cf-preview="${escape(f.id)}" data-cf-name="${escape(f.file_name)}">${uiIcon("eye")}<span>预览</span></button>` : ""}
            <button type="button" class="btn sm secondary" data-cf-download="${escape(f.id)}" data-cf-name="${escape(f.file_name)}">${uiIcon("download")}<span>下载</span></button>
            <button type="button" class="btn sm ghost" data-cf-reparse="${escape(f.id)}" data-force-ocr="${f.parse_status === "failed" ? "1" : "1"}" title="调用 MinerU 高精度 OCR 重新解析扫描件与表格">${uiIcon("spark")}<span>${f.parse_status === "failed" ? "重试/OCR" : "高精度重解"}</span></button>
            <button type="button" class="btn sm danger" data-cf-delete="${escape(f.id)}" data-cf-name="${escape(f.file_name)}">${uiIcon("trash")}<span>删除</span></button>
          </div>
        </article>`).join("") || '<div class="cf-empty">该分类下暂无文件。可将企业介绍、获奖证书、制度文件或年报（doc / docx / pdf）拖拽到上方上传，系统会自动解析并归类。</div>'}</div>`;

      main.querySelector("#cfEditProfileBtn").onclick = () => openEditClientProfileModal(profile, { saveUrl: profileSaveUrl, isStaffRole }, () => loadDossier());
      main.querySelector("#cfRefreshBtn").onclick = () => loadDossier();
      main.querySelectorAll("[data-cf-mod]").forEach(tab => tab.onclick = () => {
        activeModule = tab.dataset.cfMod;
        loadDossier({ silent: true });
      });

      const progressList = main.querySelector("#cfProgressList");
      const handleFiles = async fileList => {
        const queue = Array.from(fileList || []);
        if (!queue.length) return;
        if (uploading) return toast("当前有文件正在上传，请稍候完成后再传", "error");
        uploading = true;
        let okCount = 0;
        try {
          for (const file of queue) {
            const row = document.createElement("div");
            row.className = "cf-progress-item";
            row.innerHTML = `<div class="cf-progress-head"><b>${escape(file.name)}</b><span>0%</span></div><div class="cf-progress-bar"><i></i></div>`;
            progressList.append(row);
            const pctEl = row.querySelector("span");
            const barEl = row.querySelector("i");
            try {
              await uploadClientFileStream({
                url: uploadUrl,
                token,
                file,
                onProgress: pct => {
                  pctEl.textContent = `${pct}%`;
                  barEl.style.width = `${pct}%`;
                },
              });
              row.classList.add("is-done");
              pctEl.textContent = "已入库 · 解析中";
              okCount += 1;
            } catch (err) {
              row.classList.add("is-err");
              pctEl.textContent = err.message || "失败";
              toast(`「${file.name}」上传失败：${err.message}`, "error");
            }
          }
          if (okCount > 0) {
            toast(`已上传 ${okCount} 份文档，后台正在自动归类并抽取企业信息…`, "success");
            await loadDossier();
          }
        } finally {
          uploading = false;
        }
      };

      const picker = main.querySelector("#cfFilePicker");
      picker.onchange = e => { handleFiles(e.target.files); e.target.value = ""; };
      const dz = main.querySelector("#cfDropzone");
      dz.onclick = () => picker.click();
      dz.ondragover = e => { e.preventDefault(); dz.classList.add("is-dragover"); };
      dz.ondragleave = () => dz.classList.remove("is-dragover");
      dz.ondrop = e => { e.preventDefault(); dz.classList.remove("is-dragover"); handleFiles(e.dataTransfer?.files); };

      main.querySelectorAll("[data-cf-preview]").forEach(btn => btn.onclick = async () => {
        const dlUrl = isStaffRole
          ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/files/${encodeURIComponent(btn.dataset.cfPreview)}/download`
          : `/api/account/files/${encodeURIComponent(btn.dataset.cfPreview)}/download`;
        try { await downloadOrPreviewClientFile({ url: dlUrl, token, fileName: btn.dataset.cfName, inline: true }); }
        catch (err) { toast(err.message, "error"); }
      });
      main.querySelectorAll("[data-cf-download]").forEach(btn => btn.onclick = async () => {
        const dlUrl = isStaffRole
          ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/files/${encodeURIComponent(btn.dataset.cfDownload)}/download`
          : `/api/account/files/${encodeURIComponent(btn.dataset.cfDownload)}/download`;
        try { await downloadOrPreviewClientFile({ url: dlUrl, token, fileName: btn.dataset.cfName, inline: false }); }
        catch (err) { toast(err.message, "error"); }
      });
      main.querySelectorAll("[data-cf-reparse]").forEach(btn => btn.onclick = async () => {
        btn.disabled = true;
        const reparseUrl = isStaffRole
          ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/files/${encodeURIComponent(btn.dataset.cfReparse)}/reparse`
          : `/api/account/files/${encodeURIComponent(btn.dataset.cfReparse)}/reparse`;
        try {
          if (isStaffRole) await staffApi(reparseUrl, { method: "POST", body: JSON.stringify({ forceOcr: true }) });
          else await accountApi(reparseUrl, { method: "POST", body: JSON.stringify({ forceOcr: true }) });
          toast("已提交 MinerU 高精度解析任务，请稍候自动刷新", "info");
          await loadDossier({ silent: true });
        } catch (err) {
          toast(err.message || "重新解析失败", "error");
          btn.disabled = false;
        }
      });
      main.querySelectorAll("[data-cf-delete]").forEach(btn => btn.onclick = async () => {
        const fname = btn.dataset.cfName || "该文件";
        if (!(await confirmDialog({ kicker: "删除资料", title: `确认删除「${fname}」？`, desc: "删除后磁盘文件将同步移除且不可恢复。", confirmText: "确认删除", danger: true }))) return;
        const delUrl = isStaffRole
          ? `/api/staff/clients/${encodeURIComponent(selectedClientId)}/files/${encodeURIComponent(btn.dataset.cfDelete)}`
          : `/api/account/files/${encodeURIComponent(btn.dataset.cfDelete)}`;
        try {
          if (isStaffRole) await staffApi(delUrl, { method: "DELETE" });
          else await accountApi(delUrl, { method: "DELETE" });
          toast(`已删除「${fname}」`, "success");
          await loadDossier();
        } catch (err) { toast(err.message || "删除失败", "error"); }
      });

      if (parsingCount > 0) {
        pollTimer = setTimeout(() => loadDossier({ silent: true }), 2800);
      }
    };

    renderShell();
    await loadDossier();
  }
  function openResetClientPasswordModal(client, onSaved) {
    document.querySelector(".cj-reset-pwd-mask")?.remove();
    const mask = document.createElement("div");
    mask.className = "cj-modal-mask cj-reset-pwd-mask";
    mask.innerHTML = `<section class="cj-modal-card cj-modal-refined cj-reset-pwd-card" role="dialog" aria-modal="true" aria-labelledby="cjResetPwdTitle">
      <header class="cj-modal-head">
        <div class="cj-modal-title-group">
          <span class="cj-modal-icon-badge">${uiIcon("key")}</span>
          <div>
            <h2 id="cjResetPwdTitle">${client.client_password ? "重设客户登录密码" : "设置客户登录密码"}</h2>
            <p class="cj-modal-subtitle">${escape(client.company_name || client.username)}（账号：${escape(client.username)}）</p>
          </div>
        </div>
        <button type="button" class="cj-modal-close-btn" aria-label="关闭">×</button>
      </header>
      <form id="cjResetPwdForm" class="cj-modal-form-refined">
        <div class="cj-modal-body">
          <div id="cjResetPwdErr" class="cj-inline-error" hidden></div>
          <label class="cj-field">
            <span>新登录密码（至少 8 位）<em>*</em></span>
            <div class="cj-pwd-wrap">
              <input name="password" id="cjResetPwdInput" type="text" required minlength="8" maxlength="200" autocomplete="new-password" placeholder="请输入至少 8 位密码，或点击随机生成">
              <button type="button" class="cj-pwd-gen" id="cjResetPwdGen">${uiIcon("spark")}<span>随机生成</span></button>
            </div>
          </label>
          <p class="cj-modal-desc" style="margin:10px 0 0">保存后密码将加密存档，所有员工和管理员均可在客户列表中随时查看与复制，客户也可直接用新密码登录。</p>
        </div>
        <footer class="cj-modal-footer">
          <span class="cj-modal-foot-note">同步开启客户直接登录</span>
          <div class="cj-modal-foot-actions">
            <button type="button" class="btn ghost" data-rp-close>取消</button>
            <button type="submit" class="btn primary">保存新密码</button>
          </div>
        </footer>
      </form>
    </section>`;
    document.body.append(mask);
    const close = () => mask.remove();
    mask.querySelector(".cj-modal-close-btn").onclick = close;
    mask.querySelector("[data-rp-close]").onclick = close;
    mask.onclick = e => { if (e.target === mask) close(); };
    const input = mask.querySelector("#cjResetPwdInput");
    mask.querySelector("#cjResetPwdGen").onclick = () => { input.value = generateQuickPassword(10); };
    mask.querySelector("#cjResetPwdForm").onsubmit = async e => {
      e.preventDefault();
      const errBox = mask.querySelector("#cjResetPwdErr");
      errBox.hidden = true;
      const pwd = input.value.trim();
      if (pwd.length < 8) { errBox.textContent = "密码长度至少 8 位"; errBox.hidden = false; return; }
      const btn = e.currentTarget.querySelector("button[type=submit]");
      btn.disabled = true;
      try {
        await staffApi(`/api/staff/clients/${encodeURIComponent(client.id)}/password`, { method: "POST", body: JSON.stringify({ password: pwd }) });
        toast(`已更新「${client.company_name || client.username}」的登录密码`, "success");
        close();
        if (onSaved) await onSaved(pwd);
      } catch (err) {
        errBox.textContent = err.message || "保存失败";
        errBox.hidden = false;
        btn.disabled = false;
      }
    };
  }
  async function enterClient(clientId) {
    if (state.switchingClient) return;
    state.switchingClient = true;
    try {
      const [data, latestClients] = await Promise.all([
        staffApi(`/api/staff/clients/${encodeURIComponent(clientId)}/workspace`, { method: "POST" }),
        staffApi("/api/staff/clients").catch(() => null),
      ]);
      if (Array.isArray(latestClients)) state.staffClients = latestClients;
      state.token = data.token;
      state.clientId = String(data.client.id);
      tokenStorage.setItem("chengjian_token", state.token);
      tokenStorage.setItem("chengjian_active_client_id", state.clientId);
      await hydrate();
    } finally { state.switchingClient = false; }
  }
  async function enterStaffWorkspace() {
    state.staffClients = await staffApi("/api/staff/clients");
    const client = state.staffClients.find(item => String(item.id) === state.clientId && item.account_status === "active") || state.staffClients.find(item => item.account_status === "active");
    if (client) return enterClient(client.id);
    tokenStorage.removeItem("chengjian_token"); tokenStorage.removeItem("chengjian_active_client_id"); state.token = ""; state.clientId = "";
    $("#app").innerHTML = `<div class="staff-empty"><h1>客户工作区</h1><p>当前负责 ${state.staffClients.length} 个客户，暂无可进入的客户工作区。</p><a href="/account">查看客户列表</a><button id="staffLogout">退出</button></div>`;
    $("#staffLogout").onclick = logout;
  }
  async function renderStaffOpsCenter(host, initialTab = "qr") {
    host.innerHTML = `<section class="home-card ops-center-card"><div class="ops-center-head"><div><span class="cj-section-kicker">客户运营配置</span><h2>运营配置中心</h2><p>统一管理客户端解锁二维码、首页推广文章与全员站内通知</p></div><div class="ops-center-tabs" role="tablist"><button type="button" data-ops-tab="qr" class="${initialTab === "qr" ? "is-active" : ""}">客服解锁二维码</button><button type="button" data-ops-tab="announcements" class="${initialTab === "announcements" ? "is-active" : ""}">客户首页栏目</button><button type="button" data-ops-tab="notifications" class="${initialTab === "notifications" ? "is-active" : ""}">站内通知推送</button></div></div><div id="opsCenterBody" class="ops-center-body"><p class="home-no-data">正在加载配置…</p></div></section>`;
    let activeTab = initialTab;
    const body = host.querySelector("#opsCenterBody");

    const loadTab = async tab => {
      activeTab = tab;
      host.querySelectorAll("[data-ops-tab]").forEach(btn => btn.classList.toggle("is-active", btn.dataset.opsTab === tab));
      if (tab === "qr") {
        const qr = await staffApi("/api/staff/ops/service-qr").catch(() => ({ qrUrl: "/assets/service-qr-default.svg", isCustom: false, note: "" }));
        let pendingQr;
        body.innerHTML = `<div class="ops-split-grid"><form id="staffQrForm" class="ops-form-panel"><label class="ops-field-label">客服二维码图片（PNG / JPG / WebP，≤600KB）</label><label class="cj-dropzone" id="staffQrDropzone"><input type="file" id="staffQrFile" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden><span class="cj-dropzone-icon">↑</span><b>点击选择或拖拽新二维码图片</b><small>${qr.isCustom ? "当前使用自定义二维码，可随时替换" : "当前使用系统默认品牌二维码"}</small></label><label class="ops-field-label">客户端弹窗引导文案<textarea name="note" id="staffQrNote" rows="4" maxlength="500" placeholder="请输入客户扫码后的联系说明">${escape(qr.note || "")}</textarea></label><div class="ops-form-actions"><button type="submit" class="btn primary">保存二维码设置</button><button type="button" class="btn secondary" id="staffQrReset">恢复默认二维码</button></div></form><div class="ops-preview-panel"><span class="ops-preview-tag">客户端弹窗实时预览</span><div class="cj-qr-live-preview"><span class="cj-modal-kicker">专属客服解锁</span><h3>导出 Word 需要解锁正式版</h3><div class="cj-qr-box"><img id="staffQrPreviewImg" src="${escape(qr.qrUrl || "/assets/service-qr-default.svg")}" alt="客服二维码预览"></div><p id="staffQrPreviewNote" class="cj-qr-note">${escape(qr.note || "")}</p></div></div></div>`;
        const fileInput = body.querySelector("#staffQrFile");
        const previewImg = body.querySelector("#staffQrPreviewImg");
        const noteInput = body.querySelector("#staffQrNote");
        const previewNote = body.querySelector("#staffQrPreviewNote");
        noteInput.oninput = () => { previewNote.textContent = noteInput.value.trim(); };
        const readFile = file => {
          if (!file) return;
          if (file.size > 600 * 1024) return toast("二维码图片请控制在 600KB 以内", "error");
          const reader = new FileReader();
          reader.onload = () => { pendingQr = String(reader.result || ""); previewImg.src = pendingQr; };
          reader.readAsDataURL(file);
        };
        fileInput.onchange = e => readFile(e.target.files?.[0]);
        const dz = body.querySelector("#staffQrDropzone");
        dz.ondragover = e => { e.preventDefault(); dz.classList.add("is-dragover"); };
        dz.ondragleave = () => dz.classList.remove("is-dragover");
        dz.ondrop = e => { e.preventDefault(); dz.classList.remove("is-dragover"); readFile(e.dataTransfer?.files?.[0]); };
        body.querySelector("#staffQrForm").onsubmit = async e => {
          e.preventDefault();
          const btn = e.currentTarget.querySelector("button[type=submit]");
          btn.disabled = true;
          try {
            await staffApi("/api/staff/ops/service-qr", { method: "PUT", body: JSON.stringify({ ...(pendingQr !== undefined ? { qrData: pendingQr } : {}), note: noteInput.value }) });
            toast("客服二维码设置已保存", "success");
            await loadTab("qr");
          } catch (err) { toast(err.message, "error"); btn.disabled = false; }
        };
        body.querySelector("#staffQrReset").onclick = async () => {
          if (!(await confirmDialog({ kicker: "恢复默认", title: "恢复默认客服二维码？", desc: "将清除已上传的自定义二维码，恢复为系统默认品牌二维码。", confirmText: "恢复默认" }))) return;
          try {
            await staffApi("/api/staff/ops/service-qr", { method: "PUT", body: JSON.stringify({ qrData: "" }) });
            toast("已恢复默认客服二维码", "success");
            await loadTab("qr");
          } catch (err) { toast(err.message, "error"); }
        };
        return;
      }

      if (tab === "announcements") {
        const items = await staffApi("/api/staff/ops/announcements").catch(() => []);
        const kindLabels = { promo: "推广/广告", notice: "通知公告", article: "精选文章" };
        body.innerHTML = `<div class="ops-split-grid"><form id="staffAnnForm" class="ops-form-panel"><div class="ops-two-col"><label class="ops-field-label">栏目类型<select name="kind" id="annKind"><option value="promo">推广 / 广告</option><option value="notice">通知公告</option><option value="article" selected>精选文章</option></select></label><label class="ops-field-label">角标标签<input name="badge" id="annBadge" maxlength="40" placeholder="如：推荐 / 政策动态"></label></div><label class="ops-field-label">栏目标题<input name="title" id="annTitle" required maxlength="200" placeholder="请输入展示在客户首页的标题"></label><label class="ops-field-label">一句话摘要<input name="summary" id="annSummary" maxlength="500" placeholder="展示在卡片标题下方的精简导语"></label><label class="ops-field-label">外部跳转链接（选填）<input name="linkUrl" maxlength="500" placeholder="https://..."></label><label class="ops-field-label">文章正文（选填，点击卡片弹出阅读）<textarea name="content" rows="3" placeholder="留空时弹窗直接展示摘要"></textarea></label><div class="ops-toggle-row"><label class="cj-switch"><input type="checkbox" name="pinned" value="1"><i></i><span>置顶为客户首页头条横幅</span></label><button type="submit" class="btn primary">发布到客户首页</button></div></form><div class="ops-preview-panel"><span class="ops-preview-tag">客户首页卡片实时预览</span><article class="home-feed-hero ops-ann-preview"><div class="home-feed-meta"><span id="annPrevBadge" class="home-feed-badge is-article">精选文章</span><small>刚刚</small></div><h3 id="annPrevTitle">请输入栏目标题</h3><p id="annPrevSummary">这里实时预览客户首页卡片的一句话导语效果。</p><span class="home-feed-more">查看详情 →</span></article></div></div><div class="ops-table-section"><h4>已发布栏目（${items.length}）</h4><div class="home-table"><table><thead><tr><th>类型</th><th>标题与摘要</th><th>状态</th><th style="text-align:right">操作</th></tr></thead><tbody>${items.map(item => `<tr><td><span class="home-feed-badge is-${escape(item.kind)}">${escape(kindLabels[item.kind] || item.kind)}</span>${item.pinned ? '<span class="ops-pin-tag">置顶</span>' : ""}</td><td><b>${escape(item.title)}</b><div class="ops-cell-sub">${escape(item.summary || "")}</div></td><td><span class="home-unlock-badge ${item.published ? "is-unlocked" : "is-muted"}">${item.published ? "已发布" : "已下架"}</span></td><td style="text-align:right"><div class="ops-row-actions"><button type="button" class="btn sm secondary" data-ann-toggle="${escape(item.id)}" data-next-pub="${item.published ? "0" : "1"}">${item.published ? "下架" : "发布"}</button><button type="button" class="btn sm danger" data-ann-del="${escape(item.id)}">删除</button></div></td></tr>`).join("") || '<tr><td colspan="4" class="home-no-data">暂无栏目内容</td></tr>'}</tbody></table></div></div>`;
        const syncPreview = () => {
          const k = body.querySelector("#annKind").value;
          const b = body.querySelector("#annBadge").value.trim() || kindLabels[k] || "精选文章";
          const t = body.querySelector("#annTitle").value.trim() || "请输入栏目标题";
          const s = body.querySelector("#annSummary").value.trim() || "这里实时预览客户首页卡片的一句话导语效果。";
          const badgeEl = body.querySelector("#annPrevBadge");
          badgeEl.className = `home-feed-badge is-${k}`;
          badgeEl.textContent = b;
          body.querySelector("#annPrevTitle").textContent = t;
          body.querySelector("#annPrevSummary").textContent = s;
        };
        ["#annKind", "#annBadge", "#annTitle", "#annSummary"].forEach(sel => body.querySelector(sel).addEventListener("input", syncPreview));
        body.querySelector("#staffAnnForm").onsubmit = async e => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const btn = e.currentTarget.querySelector("button[type=submit]");
          btn.disabled = true;
          try {
            await staffApi("/api/staff/ops/announcements", { method: "POST", body: JSON.stringify({ kind: fd.get("kind"), badge: fd.get("badge"), title: fd.get("title"), summary: fd.get("summary"), content: fd.get("content"), linkUrl: fd.get("linkUrl"), pinned: fd.get("pinned") === "1", published: true }) });
            toast("已发布到客户首页", "success");
            await loadTab("announcements");
          } catch (err) { toast(err.message, "error"); btn.disabled = false; }
        };
        body.querySelectorAll("[data-ann-toggle]").forEach(btn => btn.onclick = async () => {
          try {
            await staffApi(`/api/staff/ops/announcements/${encodeURIComponent(btn.dataset.annToggle)}`, { method: "PATCH", body: JSON.stringify({ published: btn.dataset.nextPub === "1" }) });
            toast("栏目状态已更新", "success");
            await loadTab("announcements");
          } catch (err) { toast(err.message, "error"); }
        });
        body.querySelectorAll("[data-ann-del]").forEach(btn => btn.onclick = async () => {
          if (!(await confirmDialog({ kicker: "删除栏目", title: "确认删除该条首页内容？", desc: "删除后客户首页将不再展示该内容，且不可恢复。", confirmText: "确认删除", danger: true }))) return;
          try {
            await staffApi(`/api/staff/ops/announcements/${encodeURIComponent(btn.dataset.annDel)}`, { method: "DELETE" });
            toast("已删除", "success");
            await loadTab("announcements");
          } catch (err) { toast(err.message, "error"); }
        });
        return;
      }

      if (tab === "notifications") {
        const recent = await staffApi("/api/staff/ops/notifications/recent").catch(() => []);
        const roleLabels = { all: "全部账号", client: "仅客户", staff: "仅员工与管理员" };
        body.innerHTML = `<div class="ops-split-grid"><form id="staffNotifyForm" class="ops-form-panel"><label class="ops-field-label">发送对象<select name="targetRole"><option value="all">全部账号</option><option value="client">仅客户账号</option><option value="staff">仅员工与管理员</option></select></label><label class="ops-field-label">通知标题<input name="title" required maxlength="180" placeholder="例如：2026 ESG 填报模板更新通知"></label><label class="ops-field-label">通知正文<textarea name="body" rows="4" maxlength="1000" placeholder="请输入详细通知说明，将推送至接收方顶部通知铃铛"></textarea></label><div class="ops-form-actions"><button type="submit" class="btn primary">立即推送通知</button></div></form><div class="ops-preview-panel"><span class="ops-preview-tag">最近推送记录</span><div class="ops-recent-list">${recent.map(r => `<div class="ops-recent-item"><div class="ops-recent-head"><b>${escape(r.title)}</b><small>${r.created_at ? new Date(r.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}</small></div>${r.body ? `<p>${escape(r.body)}</p>` : ""}<span>对象：${escape(roleLabels[r.target_role] || r.target_role)} · 送达 ${r.recipient_count} 人</span></div>`).join("") || '<p class="home-no-data">暂无历史推送记录</p>'}</div></div></div>`;
        body.querySelector("#staffNotifyForm").onsubmit = async e => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const btn = e.currentTarget.querySelector("button[type=submit]");
          btn.disabled = true;
          try {
            const res = await staffApi("/api/staff/ops/notifications/broadcast", { method: "POST", body: JSON.stringify({ targetRole: fd.get("targetRole"), title: fd.get("title"), body: fd.get("body") }) });
            toast(`已推送给 ${res.sent} 个账号`, "success");
            await loadTab("notifications");
          } catch (err) { toast(err.message, "error"); btn.disabled = false; }
        };
      }
    };

    host.querySelectorAll("[data-ops-tab]").forEach(btn => btn.onclick = () => loadTab(btn.dataset.opsTab));
    await loadTab(activeTab);
  }

  async function showRoleHome(inputUser, initialSection = "home") {
    const user = (await refreshHomeUserProfile()) || inputUser;
    const role = user.role, hour = Number(new Intl.DateTimeFormat('zh-CN', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Shanghai' }).format(new Date()));
    const greeting = hour < 6 ? '夜深了' : hour < 9 ? '早上好' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
    let clients = [];
    let announcements = [];
    let notifyData = { items: [], unreadCount: 0 };
    const tasks = [accountApi('/api/account/notifications').then(d => { notifyData = d || notifyData; }).catch(() => {})];
    if (role === 'staff' || role === 'owner') tasks.push(staffApi('/api/staff/shared-overview').then(d => { clients = d || []; }));
    if (role === 'client' || role === 'employee') tasks.push(accountApi('/api/account/announcements').then(d => { announcements = d || []; }).catch(() => {}));
    await Promise.all(tasks);
    state.staffClients = clients;
    const renderUnlockCell = client => {
      const unlocked = client.export_unlocked !== false;
      if (unlocked) return `<span class="home-unlock-badge is-unlocked"><i></i>已解锁</span>`;
      const used = Number(client.trial_generate_used || 0);
      return `<div class="home-unlock-cell"><span class="home-unlock-badge is-locked"><i></i>未解锁${used > 0 ? " · 已试用" : ""}</span><button class="btn sm primary" type="button" data-client-unlock="${escape(client.id)}" data-client-name="${escape(client.company_name || client.username)}">解锁</button></div>`;
    };
    const renderProgressCell = p => `<div class="home-progress-cell"><div class="home-mini-bar"><i style="width:${Math.min(100, Number(p.percent || 0))}%"></i></div><span>${p.filled}/${p.total} (${p.percent}%)</span></div>`;
    const rows = clients.flatMap(client => {
      const unlockHtml = renderUnlockCell(client);
      const credHtml = client.client_password
        ? `<div class="home-cred-row"><span class="home-cred-acc">${escape(client.username)}</span><span class="home-cred-sep">·</span><code class="home-cred-pwd" data-pwd-mask="1" data-pwd-val="${escape(client.client_password)}">••••••••</code><button type="button" class="home-cred-btn" data-toggle-pwd title="显示或隐藏密码" aria-label="显示或隐藏密码">${uiIcon("eye")}</button><button type="button" class="home-cred-btn" data-copy-cred="${escape(client.id)}" title="复制账号密码" aria-label="复制账号密码">${uiIcon("copy")}</button><button type="button" class="home-cred-link" data-reset-pwd="${escape(client.id)}">改密</button></div>`
        : `<div class="home-cred-row"><span class="home-cred-acc">${escape(client.username)}</span><span class="home-cred-sep">·</span><span class="home-cred-none">历史账号未存档密码</span><button type="button" class="home-cred-link" data-reset-pwd="${escape(client.id)}">设置密码</button></div>`;
      const clientLabel = `<b>${escape(client.company_name || client.username)}</b>${credHtml}`;
      const fileBtn = `<button class="btn sm ghost" type="button" data-client-files="${escape(client.id)}">${uiIcon("folder")}<span>资料${Number(client.file_count || 0) > 0 ? ` (${client.file_count})` : ""}</span></button>`;
      const delBtn = `<button class="btn sm danger-ghost" type="button" data-client-delete="${escape(client.id)}" title="删除该客户账号">${uiIcon("trash")}</button>`;
      return client.reports.length
        ? client.reports.map((report, idx) => `<tr><td>${idx === 0 ? clientLabel : escape(report.company_name || client.company_name || client.username)}</td><td>${escape(report.name)}</td><td class="num">${escape(report.report_year || '—')}</td><td>${renderProgressCell(report.progress)}</td><td class="num">${client.ai_call_count}</td><td>${idx === 0 ? unlockHtml : '<span class="home-unlock-same">同客户权限</span>'}</td><td style="text-align:right"><div class="home-row-actions">${idx === 0 ? fileBtn : ''}<button class="btn sm secondary" data-client="${client.id}">进入填报</button>${idx === 0 ? delBtn : ''}</div></td></tr>`)
        : [`<tr><td>${clientLabel}</td><td colspan="3" class="home-muted-cell">暂无报告</td><td class="num">${client.ai_call_count}</td><td>${unlockHtml}</td><td style="text-align:right"><div class="home-row-actions">${fileBtn}<button class="btn sm secondary" data-client="${client.id}">进入填报</button>${delBtn}</div></td></tr>`];
    }).join('');
    const totalReports = clients.reduce((sum, c) => sum + (c.reports?.length || 0), 0);
    const lockedCount = clients.filter(c => c.export_unlocked === false).length;
    const totalAiCalls = clients.reduce((sum, c) => sum + Number(c.ai_call_count || 0), 0);
    const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    const homeIcon = icon('<path d="M3 11.2 12 4l9 7.2"/><path d="M5.5 10v9h13v-9M9.5 19v-6h5v6"/>');
    const reportIcon = icon('<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 8h7M8.5 12h7M8.5 16h4"/>');
    const opsIcon = icon('<path d="M4 6h16M4 12h16M4 18h10"/><circle cx="17" cy="18" r="2.5"/>');
    const bellIcon = icon('<path d="M18 8a6 6 0 0 0-12 0c0 7-2 7-2 9h16c0-2-2-2-2-9ZM10 20h4"/>');
    const profileIcon = icon('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-4 3-6 7-6s7 2 7 6"/>');
    const displayName = user.display_name || user.username;
    const roleLabel = role === 'owner' ? '总管理员' : role === 'staff' ? '企业顾问' : (user.export_unlocked === false ? '试用版' : '正式版');
    const avatarInner = user.avatar_data ? `<img src="${escape(user.avatar_data)}" alt="${escape(displayName)}">` : profileIcon;
    const avatar = `<span class="home-avatar" aria-hidden="true">${avatarInner}</span>`;
    const kindLabels = { promo: '推荐推广', notice: '通知公告', article: 'ESG 资讯' };
    const pinnedItem = announcements.find(a => a.pinned) || announcements[0] || null;
    const feedItems = announcements.filter(a => !pinnedItem || a.id !== pinnedItem.id);
    const clientFeedHtml = `<section class="home-card home-feed" id="clientFeedSection"><div class="home-feed-head"><div><span class="cj-section-kicker">资讯与公告</span><h2>公告与精选资讯</h2><p>政策动态、ESG 填报指南与平台服务推荐</p></div><div class="home-feed-tabs" role="tablist"><button type="button" class="is-active" data-feed-filter="all">全部</button><button type="button" data-feed-filter="promo">推荐</button><button type="button" data-feed-filter="notice">通知</button><button type="button" data-feed-filter="article">文章</button></div></div>${pinnedItem ? `<article class="home-feed-hero" data-ann-id="${escape(pinnedItem.id)}" data-ann-kind="${escape(pinnedItem.kind)}"><div class="home-feed-meta"><span class="home-feed-badge is-${escape(pinnedItem.kind)}">${escape(pinnedItem.badge || kindLabels[pinnedItem.kind] || '推荐')}</span><small>${pinnedItem.created_at ? new Date(pinnedItem.created_at).toLocaleDateString('zh-CN') : ''}</small></div><h3>${escape(pinnedItem.title)}</h3><p>${escape(pinnedItem.summary || pinnedItem.content || '')}</p><span class="home-feed-more">展开阅读 →</span></article>` : ''}<div class="home-feed-grid">${feedItems.map(item => `<article class="home-feed-item" data-ann-id="${escape(item.id)}" data-ann-kind="${escape(item.kind)}"><div class="home-feed-meta"><span class="home-feed-badge is-${escape(item.kind)}">${escape(item.badge || kindLabels[item.kind] || '资讯')}</span><small>${item.created_at ? new Date(item.created_at).toLocaleDateString('zh-CN') : ''}</small></div><h3>${escape(item.title)}</h3><p>${escape(item.summary || item.content || '')}</p></article>`).join('') || (!pinnedItem ? '<p class="home-no-data">暂无公告或文章，敬请期待。</p>' : '')}</div></section>`;
    const renderNotifyList = () => {
      const itemsHtml = (notifyData.items || []).map(item => `<button type="button" class="home-notify-item ${item.is_read ? '' : 'is-unread'}" data-notify-id="${escape(item.id)}"><div class="home-notify-item-head"><b>${escape(item.title)}</b><small>${item.created_at ? new Date(item.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small></div>${item.body ? `<p>${escape(item.body)}</p>` : ''}</button>`).join('');
      return itemsHtml || '<div class="home-notify-empty">暂无新通知</div>';
    };
    const kpiStrip = `<section class="home-kpi-strip"><article class="home-kpi-card"><span>服务客户</span><b>${clients.length}</b><small>全部客户工作区</small></article><article class="home-kpi-card ${lockedCount > 0 ? "is-highlight" : ""}"><span>待解锁试用</span><b>${lockedCount}</b><small>确认后一键放开导出</small></article><article class="home-kpi-card"><span>进行中报告</span><b>${totalReports}</b><small>未归档 ESG 报告</small></article><article class="home-kpi-card"><span>累计 AI 调用</span><b>${totalAiCalls}</b><small>全客户累计生成次数</small></article></section>`;
    const staffOrOwnerCard = `${kpiStrip}<section class="home-card"><div class="home-card-title"><div><span class="cj-section-kicker">客户工作区 · 全员共享</span><h2>${role === 'owner' ? '客户与管理' : '客户填报状态'}</h2><p>${role === 'owner' ? '查看全部客户进度、批量开通客户账号并管理解锁权限' : '所有员工共享全部客户工作区，支持单个或批量新建客户并一键解锁'}</p></div><div class="home-card-tools"><input id="clientSearch" placeholder="搜索企业、账号或报告" aria-label="搜索企业、账号或报告">${role === 'staff' || role === 'owner' ? '<button id="staffBatchCreateBtn" class="btn secondary" type="button">批量新建</button><button id="staffCreateClientBtn" class="btn primary" type="button">+ 新建客户</button>' : ''}</div></div><p class="home-table-note">AI 调用次数为客户账号累计次数。所有已创建的公司账号均对全部员工可见并可协作填报；新客户默认处于试用态，点击「解锁」后开放 Word 导出、打印及不限次生成。</p><div class="home-table"><table><thead><tr><th>企业 / 账号</th><th>报告</th><th>年度</th><th>填报进度</th><th>AI 调用</th><th>权限状态</th><th style="text-align:right">操作</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="home-no-data">暂无客户或报告</td></tr>'}</tbody></table></div>${role === 'owner' ? '<p class="home-ops-link"><a href="/ops">进入员工与额度管理 →</a></p>' : ''}</section>`;
    const folderIcon = icon('<path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/>');
    $('#app').innerHTML = `<div class="role-home"><header class="role-header"><div class="home-brand"><img src="/brand-logo.png" alt="金言玉策 ESG"><span>金言玉策 <small>ESG</small></span></div><div class="home-header-actions"><div class="home-notify-wrap"><button id="homeNotifyBtn" class="home-icon-button" type="button" title="站内通知" aria-label="站内通知">${bellIcon}<span id="homeNotifyBadge" class="home-notify-badge" ${notifyData.unreadCount > 0 ? '' : 'hidden'}>${notifyData.unreadCount > 99 ? '99+' : notifyData.unreadCount}</span></button><div id="homeNotifyPopover" class="home-notify-popover" hidden><div class="home-notify-head"><strong>站内通知</strong><button id="homeNotifyReadAll" type="button">全部已读</button></div><div id="homeNotifyList" class="home-notify-list">${renderNotifyList()}</div></div></div><details class="home-profile"><summary class="home-profile-trigger" aria-label="打开个人菜单">${avatar}<span class="home-profile-pill"><b>${escape(displayName)}</b><small>${escape(roleLabel)}</small></span></summary><div class="home-profile-menu"><div class="home-profile-head">${avatar}<div><strong>${escape(displayName)}</strong><small>${escape(roleLabel)}</small></div></div><dl><div><dt>所属单位</dt><dd>${escape(user.company_name || '未填写')}</dd></div><div><dt>登录账号</dt><dd>${escape(user.username)}</dd></div>${user.phone ? `<div><dt>联系电话</dt><dd>${escape(user.phone)}</dd></div>` : ''}${user.email ? `<div><dt>联系邮箱</dt><dd>${escape(user.email)}</dd></div>` : ''}</dl><button id="profileEditBtn" type="button">${profileIcon}<span>编辑个人资料与头像</span><b>›</b></button>${role !== 'client' ? `<a href="/account">${reportIcon}<span>${role === 'staff' ? '全部客户' : '账号与用量'}</span><b>›</b></a>` : ''}<button id="profileHome" type="button">${homeIcon}<span>回到首页</span><b>›</b></button><button id="homeLogout" class="profile-logout" type="button"><span>安全退出</span></button></div></details></div></header><aside><button id="homeTab" class="${initialSection === 'home' ? 'home-nav-active' : ''}">${homeIcon}<span>首页</span></button><button id="homeFiling">${reportIcon}<span>ESG 报告填写</span></button><button id="homeClientFiles" class="${initialSection === 'files' ? 'home-nav-active' : ''}">${folderIcon}<span>${role === 'staff' || role === 'owner' ? '客户资料库' : '企业资料'}</span></button>${role === 'staff' || role === 'owner' ? `<button id="homeOps" class="${initialSection === 'ops' ? 'home-nav-active' : ''}">${opsIcon}<span>运营配置</span></button>` : ''}${role === 'owner' ? `<a href="/ops">${reportIcon}<span>员工与额度</span></a>` : ''}</aside><main id="roleHomeMain"><section class="home-welcome"><div class="home-welcome-copy"><h1>${greeting}，${escape(displayName)}</h1><p>${escape(user.company_name || '金言玉策 ESG 智能报告工作台')}</p></div><div class="home-season-label"><strong>时令风景</strong><span>四时有序，万物生长</span></div><button id="seasonChange" class="season-change" type="button" aria-label="切换时令背景" title="切换时令背景">${icon('<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 8A7 7 0 0 1 18 6l2 1M18.5 16A7 7 0 0 1 6 18l-2-1"/>')}</button></section><div id="roleHomeContent">${role === 'client' || role === 'employee' ? clientFeedHtml : staffOrOwnerCard}</div></main></div>`;
    $('#profileHome').onclick = () => { document.querySelector('.home-profile').open = false; showRoleHome(user, 'home'); };
    $('#profileEditBtn').onclick = () => { document.querySelector('.home-profile').open = false; openProfileModal(user, updated => showRoleHome(updated, initialSection)); };
    const notifyBtn = $('#homeNotifyBtn'), notifyPop = $('#homeNotifyPopover'), notifyBadge = $('#homeNotifyBadge'), notifyListEl = $('#homeNotifyList');
    const syncNotifyUi = () => {
      notifyBadge.textContent = notifyData.unreadCount > 99 ? '99+' : String(notifyData.unreadCount);
      notifyBadge.hidden = notifyData.unreadCount <= 0;
      notifyListEl.innerHTML = renderNotifyList();
      notifyListEl.querySelectorAll('[data-notify-id]').forEach(btn => btn.onclick = async () => {
        const item = (notifyData.items || []).find(n => String(n.id) === btn.dataset.notifyId);
        if (item && !item.is_read) {
          item.is_read = true;
          notifyData.unreadCount = Math.max(0, notifyData.unreadCount - 1);
          syncNotifyUi();
          accountApi(`/api/account/notifications/${encodeURIComponent(item.id)}/read`, { method: 'POST' }).catch(() => {});
        }
      });
    };
    syncNotifyUi();
    notifyBtn.onclick = async event => {
      event.stopPropagation();
      const opening = notifyPop.hidden;
      notifyPop.hidden = !opening;
      if (opening) {
        try { notifyData = await accountApi('/api/account/notifications'); syncNotifyUi(); } catch { /* keep cached */ }
      }
    };
    $('#homeNotifyReadAll').onclick = async () => {
      try {
        await accountApi('/api/account/notifications/read-all', { method: 'POST' });
        (notifyData.items || []).forEach(n => { n.is_read = true; });
        notifyData.unreadCount = 0;
        syncNotifyUi();
      } catch (error) { toast(error.message, 'error'); }
    };
    document.addEventListener('pointerdown', event => {
      const profile = document.querySelector('.home-profile');
      if (profile?.open && !profile.contains(event.target)) profile.open = false;
      if (!notifyPop.hidden && !event.target.closest('.home-notify-wrap')) notifyPop.hidden = true;
    }, { signal: (() => { window.cjHomeProfileController?.abort(); window.cjHomeProfileController = new AbortController(); return window.cjHomeProfileController.signal; })() });
    const verses = {xiaohan:'寒林凝素色，暖意待春来',dahan:'疏梅迎瑞雪，寒尽盼春归',lichun:'冰消溪水暖，新绿向阳生',yushui:'细雨润新柳，春溪映远山',jingzhe:'春雷催万物，翠笋破新泥',chunfen:'昼夜平分处，桃花映燕飞',qingming:'山青梨雪白，春雨润芳菲',guyu:'谷雨滋新绿，牡丹向日开',lixia:'初荷舒碧叶，清风入夏来',xiaoman:'青麦渐盈穗，微风起绿波',mangzhong:'麦浪翻金色，晴云照远川',xiazhi:'荷风摇碧水，长日照芳华',xiaoshu:'竹影摇清浅，溪声送晚凉',dashu:'荷塘莲蓬满，夏云映碧空',liqiu:'梧叶知秋意，清风送晚凉',chushu:'暑退云天阔，荻花映晚霞',bailu:'白露凝芳草，晨光映苇花',qiufen:'稻浪铺金野，秋水映晴空',hanlu:'寒露滋秋菊，晴山入画来',shuangjiang:'霜染层林色，枫红映远山',lidong:'松青迎初雪，暖日照冬山',xiaoxue:'轻雪落寒林，清光映苇汀',daxue:'松枝披瑞雪，山色映晴空',dongzhi:'冬阳临雪岭，静水映晴光'};
    const scenes = window.CJSolarTerms?.terms?.map(([name, id]) => ({ name, id, verse: verses[id], image: `/assets/solar-terms/${id}.jpg?v=20261102-04` })) || [];
    const initialTerm = window.CJSolarTerms?.current();
    let sceneIndex = Math.max(0, scenes.findIndex(scene => scene.id === initialTerm?.id));
    const renderScene = () => { const scene = scenes[sceneIndex]; const banner = document.querySelector('.home-welcome'); if (!scene || !banner) return; banner.style.backgroundImage = `linear-gradient(90deg, rgba(250,248,243,.84), rgba(250,248,243,.22) 55%, rgba(250,248,243,.16)), url("${scene.image}")`; banner.querySelector('.home-season-label strong').textContent = scene.name; banner.querySelector('.home-season-label span').textContent = scene.verse; };
    $('#seasonChange').onclick = () => { if (!scenes.length) return; sceneIndex = (sceneIndex + 1 + Math.floor(Math.random() * (scenes.length-1))) % scenes.length; renderScene(); };
    renderScene();
    const activateSideNav = activeId => {
      ['#homeTab', '#homeClientFiles', '#homeOps'].forEach(sel => $(sel)?.classList.toggle('home-nav-active', sel === activeId));
    };
    const openFilesTab = (targetClientId = null) => {
      activateSideNav('#homeClientFiles');
      renderClientFilesPage($('#roleHomeContent'), { role, clients, initialClientId: targetClientId });
    };
    $('#homeLogout').onclick = () => logout();
    $('#homeTab').onclick = () => showRoleHome(user, 'home');
    $('#homeClientFiles')?.addEventListener('click', () => openFilesTab());
    $('#homeOps')?.addEventListener('click', () => {
      activateSideNav('#homeOps');
      renderStaffOpsCenter($('#roleHomeContent'));
    });
    $('#homeFiling').onclick = async () => { if (role === 'staff' || role === 'owner') { const first = clients.find(c => c.account_status === 'active'); if (first) await enterClient(first.id); else toast('暂无可进入的客户工作区'); } else await hydrate(); };
    $('#clientSearch')?.addEventListener('input', event => document.querySelectorAll('.home-table tbody tr').forEach(row => row.hidden = !row.textContent.toLowerCase().includes(event.target.value.toLowerCase())));
    $('#staffCreateClientBtn')?.addEventListener('click', () => openCreateClientModal(() => showRoleHome(user, 'home')));
    $('#staffBatchCreateBtn')?.addEventListener('click', () => openBatchCreateClientsModal(() => showRoleHome(user, 'home')));
    document.querySelectorAll('[data-client-files]').forEach(button => button.onclick = () => openFilesTab(button.dataset.clientFiles));
    document.querySelectorAll('[data-toggle-pwd]').forEach(button => button.onclick = () => {
      const code = button.closest('.home-cred-row')?.querySelector('[data-pwd-val]');
      if (!code) return;
      const masked = code.dataset.pwdMask === '1';
      code.textContent = masked ? code.dataset.pwdVal : '••••••••';
      code.dataset.pwdMask = masked ? '0' : '1';
      code.classList.toggle('is-visible', masked);
    });
    document.querySelectorAll('[data-copy-cred]').forEach(button => button.onclick = async () => {
      const c = clients.find(item => String(item.id) === button.dataset.copyCred);
      if (!c) return;
      const text = `企业：${c.company_name || c.username}\n账号：${c.username}\n密码：${c.client_password || ''}`;
      try {
        await navigator.clipboard.writeText(text);
        toast(`已复制「${c.company_name || c.username}」的账号和密码`, 'success');
      } catch {
        toast('浏览器限制剪贴板访问，请点击眼睛图标查看后手动复制', 'error');
      }
    });
    document.querySelectorAll('[data-reset-pwd]').forEach(button => button.onclick = () => {
      const c = clients.find(item => String(item.id) === button.dataset.resetPwd);
      if (c) openResetClientPasswordModal(c, () => showRoleHome(user, 'home'));
    });
    document.querySelectorAll('[data-client-delete]').forEach(button => button.onclick = () => {
      const c = clients.find(item => String(item.id) === button.dataset.clientDelete);
      if (c) openDeleteClientModal(c, role, () => showRoleHome(user, 'home'));
    });
    document.querySelectorAll('[data-client]').forEach(button => button.onclick = () => enterClient(button.dataset.client).catch(error => toast(error.message, 'error')));
    document.querySelectorAll('[data-client-unlock]').forEach(button => button.onclick = async () => {
      const name = button.dataset.clientName || '该客户';
      if (!(await confirmDialog({ kicker: '权限解锁', title: `确认解锁「${name}」？`, desc: '解锁后该客户将开放 Word 导出、预览打印与不限次 AI 生成功能。', confirmText: '确认解锁' }))) return;
      button.disabled = true;
      try {
        await staffApi(`/api/staff/clients/${encodeURIComponent(button.dataset.clientUnlock)}/unlock`, { method: 'POST', body: JSON.stringify({ unlocked: true }) });
        toast(`客户「${name}」已解锁`, 'success');
        await showRoleHome(user, 'home');
      } catch (error) { toast(error.message || '解锁失败', 'error'); button.disabled = false; }
    });
    document.querySelectorAll('[data-feed-filter]').forEach(tab => tab.onclick = () => {
      const kind = tab.dataset.feedFilter;
      document.querySelectorAll('[data-feed-filter]').forEach(t => t.classList.toggle('is-active', t === tab));
      document.querySelectorAll('[data-ann-kind]').forEach(card => { card.hidden = kind !== 'all' && card.dataset.annKind !== kind; });
    });
    document.querySelectorAll('[data-ann-id]').forEach(card => card.onclick = () => {
      const item = announcements.find(a => String(a.id) === card.dataset.annId);
      if (!item) return;
      if (item.link_url && !item.content) { window.open(item.link_url, '_blank', 'noopener'); return; }
      document.querySelector('.cj-article-mask')?.remove();
      const mask = document.createElement('div');
      mask.className = 'cj-modal-mask cj-article-mask';
      mask.innerHTML = `<section class="cj-modal-card cj-article-card" role="dialog" aria-modal="true"><button type="button" class="cj-modal-close" aria-label="关闭">×</button><span class="cj-modal-kicker">${escape(item.badge || kindLabels[item.kind] || '资讯')}</span><h2>${escape(item.title)}</h2><div class="cj-article-body">${escape(item.content || item.summary || '').replace(/\n/g, '<br>')}</div><div class="cj-modal-actions">${item.link_url ? `<a class="btn secondary" href="${escape(item.link_url)}" target="_blank" rel="noopener">查看原文链接 ↗</a>` : ''}<button type="button" class="btn primary" data-art-close>关闭</button></div></section>`;
      document.body.append(mask);
      const close = () => mask.remove();
      mask.querySelector('.cj-modal-close').onclick = close;
      mask.querySelector('[data-art-close]').onclick = close;
      mask.onclick = event => { if (event.target === mask) close(); };
    });
    if (initialSection === 'ops' && (role === 'staff' || role === 'owner')) {
      await renderStaffOpsCenter($('#roleHomeContent'));
    } else if (initialSection === 'files') {
      await renderClientFilesPage($('#roleHomeContent'), { role, clients });
    }
  }
  async function logout(force = false) {
    if (force !== true && !(await ensureSaved())) return;
    clearTimeout(state.autosave);
    ["chengjian_token", "chengjian_staff_token", "chengjian_active_client_id", "cj_home_user", "ops_token", "ops_secret"].forEach(key => tokenStorage.removeItem(key));
    state.token = ""; state.staffToken = ""; state.clientId = ""; state.staffClients = []; state.report = null; state.dirty = false; state.saving = false; filledRows.clear(); showLogin();
  }
  const trainingContext = () => {
    const report = state.report || {};
    const familyId = String(report.report_family_id || report.reportFamilyId || "").trim();
    const styleCodes = [...new Set(state.reports
      .filter(item => String(item.report_family_id || item.reportFamilyId || "").trim() === familyId && familyId)
      .map(item => String(item.variant_code || item.variantCode || item.style_code || item.styleCode || "").trim().toLowerCase())
      .filter(Boolean))];
    return {
      reportId: String(report.id || report.report_id || "").trim(),
      reportFamilyId: familyId,
      companyId: String(report.company_id || report.companyId || "").trim(),
      companyName: String(report.company_name || report.companyName || "").trim(),
      styleCode: String(report.variant_code || report.variantCode || report.style_code || report.styleCode || "").trim().toLowerCase(),
      styleCodes,
    };
  };
  const notifyTrainingContext = () => window.dispatchEvent(new CustomEvent("chengjian:report-training-context", { detail: trainingContext() }));
  const requestTrainingIndex = () => window.dispatchEvent(new CustomEvent("chengjian:report-training-index-request", { detail: trainingContext() }));
  const toast = (text, type = "info") => { const node = document.createElement("div"); node.className = `toast ${type}`; node.textContent = text; document.body.append(node); const timer = setTimeout(() => node.remove(), type === "error" ? 6000 : type === "success" ? 3000 : 2600); node.onclick = () => { clearTimeout(timer); node.remove(); }; };
  let metricImportEventsBound = false;
  const openMetricImportPicker = () => {
    const input = $("#metricImportFile");
    if (!input) return toast("导入控件暂不可用，请刷新页面后重试", "error");
    toast("选择要导入的 CSV 文件");
    if (typeof input.showPicker === "function") {
      try { input.showPicker(); return; } catch { /* 浏览器不支持时回退到普通点击 */ }
    }
    input.click();
  };
  const bindMetricImportEvents = () => {
    if (metricImportEventsBound) return;
    metricImportEventsBound = true;
    document.addEventListener("click", event => {
      const button = event.target.closest("#metricImportTrigger, #metricImportShortcut");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      openMetricImportPicker();
    });
  };
  const isDemoMode = () => false;
  const activeItems = () => items;
  const current = () => activeItems()[state.index];
  const questionsFor = item => [{ key: "fact", label: "实际情况", placeholder: `请说明企业在“${item.item}”方面的真实情况、范围和时间。` }, { key: "data", label: "数据与口径", placeholder: "如有数据，请填写数值、单位、统计期间及计算口径；没有则说明原因。" }, { key: "action", label: "制度与措施", placeholder: "请填写制度、措施、项目或成果的名称、时间及执行情况。" }];
  const activeGrouped = () => activeItems().reduce((all, item) => { ((all[item.l1] ||= {})[item.l2] ||= []).push(item); return all; }, {});
  window.chengjianGetActiveItems = activeItems;
  window.chengjianIsDemoMode = isDemoMode;
  const statusLabel = status => status === "not_applicable" ? "不适用" : "已保存";
  const defaultColumns = () => [{ key: "metric", label: "指标 / 披露项" }, { key: "value", label: "报告期数值 / 描述" }, { key: "unit", label: "单位" }, { key: "series", label: "统计期间 / 系列" }, { key: "note", label: "数据口径 / 备注" }];
  const parseTableRowsFromText = rawSource => {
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
  };
  const tableModel = (value, fallback = []) => {
    const savedRows = Array.isArray(value) ? value : Array.isArray(value?.rows) ? value.rows : [];
    const legacyMetric = savedRows.some(row => /请点击|填报绩效|数据口径|表格名称/u.test(String(row.metric || "")) || String(row.metric || "").length > 40);
    const hasUserData = savedRows.some(row => [row?.value, row?.series, row?.note].some(cell => String(cell || "").trim()));
    const repair = fallback.length && savedRows.length && legacyMetric && !hasUserData;
    const columns = repair ? defaultColumns() : (Array.isArray(value?.columns) && value.columns.length ? value.columns.map((column, index) => ({ key: String(column.key || `column_${index + 1}`).replace(/[^a-zA-Z0-9_]/g, "") || `column_${index + 1}`, label: String(column.label || `字段 ${index + 1}`) })) : defaultColumns());
    const rows = repair ? fallback : (savedRows.length ? savedRows : fallback);
    return { columns: columns.slice(0, 8), rows: rows.slice(0, 80) };
  };
  const tableCollection = (value, fallback = []) => {
    const source = Array.isArray(value?.tables) && value.tables.length ? value.tables : [value];
    return source.slice(0, 8).map((entry, index) => {
      const model = tableModel(entry, index === 0 ? fallback : []);
      return {
        id: String(entry?.id || `table_${index + 1}_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "") || `table_${index + 1}`,
        name: String(entry?.name || `数据表 ${index + 1}`).slice(0, 200),
        columns: model.columns,
        rows: model.rows,
      };
    });
  };
  const tableRowsFromItem = item => {
    const direct = Array.isArray(item?.tableTemplate) ? item.tableTemplate.filter(row => Object.values(row || {}).some(value => String(value || "").trim())) : [];
    if (direct.length) return direct;
    const template = (item?.templates || []).find(row => row.source === "咨询顾问推荐表格模板");
    if (!template || /(?:暂无|无预设).*表格/u.test(`${template.text || ""}${template.note || ""}`)) return [];
    const structured = (template.tables || []).flatMap(table => (table.rows || []).map(row => ({
      metric: row.metric || row.indicator || row.name || row["指标"] || row["指标名称"] || "",
      value: row.value || row["数值"] || "",
      unit: row.unit || row["单位"] || "",
      series: row.series || row["系列"] || "",
      note: row.note || row["备注"] || row["口径"] || "",
    }))).filter(row => Object.values(row).some(value => String(value || "").trim()));
    if (structured.length) return structured;
    const parsed = parseTableRowsFromText(/表格名称\s*\d+\s*\/\s*\d+/u.test(item.guidance || "") ? item.guidance : template.text || "");
    if (parsed.length) return parsed;
    const source = /表格名称\s*\d+\s*\/\s*\d+/u.test(item.guidance || "") ? item.guidance : template.text || "";
    const normalized = source.replace(/表格名称\s*\d+\s*\/\s*\d+/gu, "").replace(/定量披露项\s*单位\s*年份/gu, "").trim();
    const units = "吨二氧化碳当量|兆瓦时|立方米|吨标煤|万元|人次|小时|千克|吨|人|次|项|%";
    const rows = []; const matcher = new RegExp(`(.{2,}?)\\s+(${units})(?=\\s|$)`, "gu"); let match;
    while ((match = matcher.exec(normalized)) && rows.length < 40) {
      const metric = match[1].replace(/(其中：按[^\s]+分类|披露项)$/gu, "").trim();
      if (metric && !/^(单位|年份|定量|定量披露项)$/u.test(metric)) rows.push({ metric, value: "", unit: match[2], series: "" });
    }
    if (rows.length) return rows;
    return (template.text || "").replace(/表格名称\s*\d+\s*\/\s*\d+/gu, "").split(/\s+/u).map(value => value.trim()).filter(value => value.length >= 2 && value.length <= 80 && !/^(单位|年份|定量披露项)$/u.test(value)).slice(0, 40).map(metric => ({ metric, value: "", unit: "", series: "" }));
  };
  const tableRow = (row = {}, index, columns = defaultColumns()) => `<tr>${columns.map(column => `<td><input data-column="${escape(column.key)}" value="${escape(row[column.key])}" placeholder="填写${escape(column.label)}"></td>`).join("")}<td><button class="icon-button" data-remove="${index}" title="删除行">×</button></td></tr>`;
  const tableHead = (columns, index) => `<tr class="table-head" ${index === 0 ? 'id="tableHead"' : ""}>${columns.map(column => `<th data-column-key="${escape(column.key)}"><input class="table-header-input" data-column-label="${escape(column.key)}" value="${escape(column.label)}" aria-label="${escape(column.label)} 列名"><button class="icon-button table-column-remove" data-remove-column="${escape(column.key)}" title="删除此列">×</button></th>`).join("")}<th></th></tr>`;
  const tableBlock = (table, index, total) => `<article class="data-table-block" data-table-id="${escape(table.id)}"><div class="data-table-title"><label><span>表格名称</span><input class="table-name-input" maxlength="200" value="${escape(table.name)}" aria-label="表格名称"></label><span class="table-name-count">${table.name.length} / 200</span>${total > 1 ? '<button type="button" class="icon-button remove-data-table" title="删除此数据表">×</button>' : ""}</div><div class="table-tools"><span>可直接编辑表名和表头，并继续增删行列。</span><button class="btn add-column" ${index === 0 ? 'id="addColumn"' : ""}>＋ 添加列</button></div><div class="table-scroll"><table class="data-table"><thead>${tableHead(table.columns, index)}</thead><tbody class="table-rows" ${index === 0 ? 'id="tableRows"' : ""}>${table.rows.map((row, rowIndex) => tableRow(row, rowIndex, table.columns)).join("")}</tbody></table></div><button class="btn table-add add-row" ${index === 0 ? 'id="addRow"' : ""}>＋ 添加一行</button></article>`;
  const metricImportHeaders = ["item_id", "metric_code", "value", "unit", "period_start", "period_end", "boundary", "evidence_ids", "evidence_status", "confidence", "zero_confirmed"];
  const metricImportEndpoint = () => `/api/filing/reports/${encodeURIComponent(state.report.id)}/facts/import`;
  const metricImportTemplate = () => `${metricImportHeaders.join(",")}\n`;
  const downloadMetricImportTemplate = () => {
    const blob = new Blob([`\uFEFF${metricImportTemplate()}`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "ESG指标事实导入模板.csv"; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000); toast("CSV 导入模板已下载");
  };
  const metricImportSummaryMarkup = summary => [
    ["读取行数", Number(summary.input_rows || 0), ""],
    ["通过校验", Number(summary.valid_rows || 0), "ready"],
    ["错误项", Number(summary.error_count || 0), Number(summary.error_count || 0) ? "error" : "ready"],
    ["待回链证据", Number(summary.pending_evidence_rows || 0), Number(summary.pending_evidence_rows || 0) ? "warning" : "ready"],
  ].map(([label, value, tone]) => `<div class="metric-import-kpi ${tone}"><b>${value}</b><span>${label}</span></div>`).join("");
  const metricImportIssuesMarkup = (errors = [], warnings = []) => {
    const issues = [...errors.map(issue => ({ ...issue, tone: "error", label: "错误" })), ...warnings.map(issue => ({ ...issue, tone: "warning", label: "提醒" }))].slice(0, 16);
    if (!issues.length) return `<div class="metric-import-empty"><b>本批数据通过结构校验</b><span>可以继续写入企业事实台账。</span></div>`;
    return `<div class="metric-import-issues">${issues.map(issue => `<div class="metric-import-issue ${issue.tone}"><b>${escape(issue.label)} · ${issue.row_number ? `第 ${issue.row_number} 行` : "批次"}</b><span>${escape(issue.message)}</span><small>${escape(issue.field || issue.code || "")}</small></div>`).join("")}${errors.length + warnings.length > issues.length ? `<p class="metric-import-more">还有 ${errors.length + warnings.length - issues.length} 项未展开，请先按行号修正后重新导入。</p>` : ""}</div>`;
  };
  const metricImportRowsMarkup = rows => {
    if (!rows?.length) return "";
    const visible = rows.slice(0, 8).map(row => `<tr><td>${escape(row.source_row_number || "—")}</td><td><b>${escape(row.metric_code)}</b><small>${escape(row.metric_name)}</small></td><td>${escape(row.value_numeric ?? row.value_text ?? "待补充")}</td><td>${escape(row.unit || "—")}</td><td>${row.evidence_ids?.length ? `已回链 ${row.evidence_ids.length} 条` : "待回链"}</td></tr>`).join("");
    return `<div class="metric-import-preview-table"><h3>待处理数据预览</h3><div class="metric-import-table-scroll"><table><thead><tr><th>原行</th><th>指标</th><th>数值</th><th>单位</th><th>证据</th></tr></thead><tbody>${visible}</tbody></table></div>${rows.length > 8 ? `<p>仅展示前 8 条，实际将处理 ${rows.length} 条。</p>` : ""}</div>`;
  };
  function showMetricImportPreview(data, sourceCsv, fileName) {
    document.querySelector(".metric-import-mask")?.remove();
    const summary = data?.summary || {};
    const errors = Array.isArray(data?.errors) ? data.errors : [];
    const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
    const validRows = Number(summary.valid_rows || 0);
    const pendingEvidence = Number(summary.pending_evidence_rows || 0);
    const canCommit = !errors.length && validRows > 0;
    const modal = document.createElement("div");
    modal.className = "modal-mask metric-import-mask";
    modal.innerHTML = `<section class="metric-import-dialog" role="dialog" aria-modal="true" aria-label="CSV 导入校验结果"><header><div><span class="metric-import-eyebrow">指标事实台账</span><h2>CSV 导入校验结果</h2><p>${escape(fileName || "当前文件")} · ${escape(data?.input_format === "csv" ? "CSV" : "结构化数据")} · 当前报告</p></div><button type="button" class="icon-button metric-import-close" aria-label="关闭">×</button></header><div class="metric-import-body"><div class="metric-import-rule"><b>按规则处理</b><span>不自动换算单位；数值、期间、组织边界和证据按指标字典校验。</span></div><div class="metric-import-kpis">${metricImportSummaryMarkup(summary)}</div>${metricImportIssuesMarkup(errors, warnings)}${metricImportRowsMarkup(data?.rows || [])}</div><footer><span>${errors.length ? "存在错误，未写入任何事实。" : pendingEvidence ? "部分数值尚未回链证据，可在台账补充来源。" : "校验通过，可确认写入。"}</span><div><button type="button" class="btn metric-import-cancel">取消</button><button type="button" class="btn primary metric-import-confirm" ${canCommit ? "" : "disabled"}>${canCommit ? `确认写入 ${validRows} 条` : "修正后重新导入"}</button></div></footer></section>`;
    document.body.append(modal);
    const close = () => { modal.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = event => { if (event.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    $(".metric-import-close", modal).onclick = close; $(".metric-import-cancel", modal).onclick = close;
    modal.onclick = event => { if (event.target === modal) close(); };
    $(".metric-import-confirm", modal).onclick = async event => {
      if (!canCommit) return;
      const button = event.currentTarget; button.disabled = true; button.textContent = "写入中…";
      try {
        const result = await api(metricImportEndpoint(), { method: "POST", body: JSON.stringify({ csv: sourceCsv, commit: true }) });
        const imported = Number(result.data?.imported_count || result.data?.rows?.length || 0);
        close(); toast(`已写入 ${imported} 条企业事实${pendingEvidence ? "；其中部分待回链证据" : ""}`, "success");
      } catch (error) { button.disabled = false; button.textContent = `确认写入 ${validRows} 条`; if (error.data) showMetricImportPreview(error.data, sourceCsv, fileName); else toast(error.message, "error"); }
    };
  }
  const readImportFile = file => typeof file.text === "function" ? file.text() : new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || "")); reader.onerror = () => reject(new Error("无法读取 CSV 文件")); reader.readAsText(file); });
  async function previewMetricImportFile(file) {
    if (!state.report?.id) return toast("请先打开一份报告");
    if (file.size > 2 * 1024 * 1024) return toast("单个 CSV 文件不能超过 2 MB", "error");
    if (!(await ensureSaved())) return;
    try {
      const csv = await readImportFile(file);
      const result = await api(metricImportEndpoint(), { method: "POST", body: JSON.stringify({ csv, dryRun: true }) });
      showMetricImportPreview(result.data, csv, file.name);
    } catch (error) { if (error.data) showMetricImportPreview(error.data, "", file.name); else toast(error.message, "error"); }
  }

  function shell() {
    bindMetricImportEvents();
    const demoBar = "";
    $("#app").innerHTML = `<div class="app ${isDemoMode() ? "demo-workspace" : ""}"><header class="top"><div class="brand"><i class="mark"></i><span>金言玉策 ESG <small>ESG REPORTING</small></span></div><button class="header-icon menu-toggle" id="navToggle" aria-label="打开报告导航">☰<span>目录</span></button><div class="report-switch"><label>当前报告</label><select id="reportSelect"></select><button class="btn ${isDemoMode() ? "demo-only-hidden" : ""}" id="createReport">新建报告</button></div><div class="top-actions"><span class="chip" id="saveState">所有修改已保存</span><button class="btn secondary top-save-btn" id="manualSaveBtn" type="button" title="保存当前披露项（Ctrl/Cmd + S）">${uiIcon("save")}<span>保存</span></button><button class="btn ghost" id="onboardingLaunch" type="button" title="查看新手操作教程">新手教程</button><button class="btn ghost" id="preview">预览与打印</button><button class="btn ghost" id="exportWord">导出 Word</button><button class="btn ghost" id="logout">退出</button></div><button class="header-icon ai-toggle" id="aiToggle" aria-label="打开 AI 填报助手">AI</button></header>${demoBar}<button class="panel-mask" id="panelMask" aria-label="关闭侧栏"></button><div class="workspace"><aside class="side"><div class="side-title"><span>${isDemoMode() ? "演示披露项" : "报告导航"}</span><span id="count">0 / ${activeItems().length}</span></div><section class="report-card"><label class="drawer-report-switch">切换报告<select id="drawerReportSelect"></select></label><label>报告名称</label><input id="reportName" placeholder="例如：2026 年 ESG 报告"><label>企业名称</label><input id="companyName" placeholder="填写企业名称"><label>行业（用于匹配披露场景）</label><input id="industryName" placeholder="例如：制造业、科技、金融、能源、医药"><div class="compact-fields"><label>年度<input id="reportYear" placeholder="2026"></label><label>期间<select id="reportPeriod"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select></label></div><p class="template-tag">${isDemoMode() ? "快速演示 · 6 项代表性披露" : `金言玉策 ESG ${escape(state.report?.report_year || new Date().getFullYear())} 通用填报模板 ${escape(state.report?.template_version || "v0.2")}`}</p><div id="identityGate" class="identity-gate" role="status"></div><div class="progress"><i id="progress"></i></div><button class="btn archive-report" id="archiveReport">归档本报告</button></section><nav id="tree"></nav></aside><main class="main" id="main"></main><aside class="copilot"><div class="copilot-title"><div><h2>AI 填报助手</h2><span>基于当前资料与模板生成</span></div><span class="state online">受控生成</span></div><div class="assistant-note">AI 免责声明：AI 辅助生成内容仅供参考，不构成专业 ESG 鉴证或法律意见；资料不足时请核实并补充本企业真实事实与口径。</div><div class="chat" id="chat"></div><div class="quick"><button data-q="请根据当前资料生成候选正文。">生成候选正文</button><button data-q="请列出本项仍需补充或确认的事实。">检查待补充项</button><button data-q="请将候选内容改写为正式、审慎的报告表述。">正式改写</button></div><div class="prompt"><textarea id="prompt" placeholder="补充说明或告诉 AI 如何处理…"></textarea><div class="prompt-actions"><span class="chip">候选稿生成后进入人工审批</span><button class="btn primary" id="send">生成候选稿</button></div></div></aside></div></div>`;
    $("#reportPeriod").outerHTML = `<select id="reportPeriod"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select>`;
    if ($(".prompt-actions .chip")) $(".prompt-actions .chip").textContent = "生成后自动写入本项正文";
    if ($("#send")) $("#send").textContent = "生成正文";
    $("#tree").innerHTML = Object.entries(activeGrouped()).map(([l1, topics], groupIndex) => `<details class="tree-group" ${groupIndex < 2 ? "open" : ""}><summary>${escape(l1)}</summary>${Object.entries(topics).map(([l2, list]) => `<div class="tree-topic">${escape(l2)} · ${list.length}</div>${list.map(item => `<button class="tree-item" data-id="${item.id}"><b>P${item.pageIndex}</b>${escape(item.item)}</button>`).join("")}`).join("")}</details>`).join("");
    $("#tree").onclick = event => { const button = event.target.closest(".tree-item"); if (button) { closePanels(); select(activeItems().findIndex(item => String(item.id) === button.dataset.id)); } };
    $("#reportSelect").onchange = event => switchReport(event.target.value); $("#drawerReportSelect").onchange = event => switchReport(event.target.value); $("#createReport").onclick = createReport; $("#archiveReport").onclick = archiveReport;
    ["reportName", "companyName", "reportYear", "reportPeriod"].forEach(id => $("#" + id).addEventListener("change", saveReport)); $("#industryName").addEventListener("change", saveIndustry);
    const accountButton = document.createElement("button"); accountButton.className = "btn ghost"; accountButton.type = "button"; accountButton.textContent = "账号与用量"; accountButton.id = "accountCenter"; if (isPureClient()) accountButton.hidden = true;
    const homeButton = document.createElement('button'); homeButton.className='btn top-home-btn'; homeButton.type='button'; homeButton.id='backToHomeBtn'; homeButton.innerHTML = `<svg class="cj-svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11.2 12 4l9 7.2"/><path d="M5.5 10v9h13v-9M9.5 19v-6h5v6"/></svg><span>返回首页</span>`;
    homeButton.onclick = async () => { if (!(await ensureSaved())) return; const user=JSON.parse(sessionStorage.getItem('cj_home_user') || 'null'); if (user) await showRoleHome(user); };
    if (sessionStorage.getItem('cj_home_user')) {
      const brand = $(".top .brand");
      if (brand) {
        brand.style.cursor = "pointer";
        brand.title = "点击返回首页";
        brand.onclick = () => homeButton.click();
        brand.after(homeButton);
      }
    }
    if (state.staffToken) {
      accountButton.textContent = `我的客户 · ${state.staffClients.length}`;
      const chooser = document.createElement("label");
      chooser.className = "staff-client-switch";
      chooser.innerHTML = `<span>当前客户</span><select id="staffClientSelect" aria-label="切换负责的客户">${state.staffClients.map(client => `<option value="${escape(client.id)}" ${String(client.id) === state.clientId ? "selected" : ""} ${client.account_status !== "active" ? "disabled" : ""}>${escape(client.company_name || client.username)}</option>`).join("")}</select>`;
      $(".report-switch").before(chooser);
      chooser.querySelector("select").onchange = async event => {
        const selected = event.target.value;
        if (selected === state.clientId) return;
        if (state.switchingClient) { event.target.value = state.clientId; return; }
        const previous = state.clientId;
        event.target.disabled = true;
        try { if (!(await ensureSaved())) { event.target.value = previous; return; } await enterClient(selected); }
        catch (error) { toast(error.message, "error"); if (state.clientId !== previous) logout(); else event.target.value = previous; }
        finally { if (event.target.isConnected) event.target.disabled = false; }
      };
    }
    // 顶栏瘦身：返回首页直出顶栏，保留高频核心按钮，将低频操作（账号中心、新手教程、退出）收纳进「更多」下拉菜单
    const moreWrap = document.createElement("details");
    moreWrap.className = "top-more-menu";
    moreWrap.id = "topMoreMenu";
    moreWrap.innerHTML = `<summary class="btn top-more-trigger" aria-label="更多操作"><span>更多</span><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.6" fill="currentColor" stroke="none"/></svg></summary><div class="top-more-dropdown"></div>`;
    const moreBody = moreWrap.querySelector(".top-more-dropdown");
    if (!isPureClient()) moreBody.append(accountButton);
    else $(".top-actions").append(accountButton);
    moreBody.append($("#onboardingLaunch"), $("#logout"));
    $(".top-actions").append(moreWrap);
    document.addEventListener("pointerdown", event => { if (moreWrap.open && !moreWrap.contains(event.target)) moreWrap.open = false; });
    const exportBtn = $("#exportWord");
    if (exportBtn) { exportBtn.classList.remove("ghost"); exportBtn.classList.add("primary"); }
    const previewBtn = $("#preview");
    if (previewBtn) { previewBtn.classList.remove("ghost"); }
    const createBtn = $("#createReport");
    if (createBtn) createBtn.textContent = "+ 新建";
    const actionIcons = {
      accountCenter: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c.8-3.4 3-5.1 6.5-5.1s5.7 1.7 6.5 5.1"/></svg>',
      onboardingLaunch: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h10.5L19 8v11.5H5z"/><path d="M15.5 4.5V8H19M8 12h8M8 15.5h6"/></svg>',
      preview: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.8 12s3.2-5.5 9.2-5.5 9.2 5.5 9.2 5.5-3.2 5.5-9.2 5.5S2.8 12 2.8 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>',
      exportWord: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7l3 3V20.5H7Z"/><path d="M14 3.5v3.4h3"/><path d="m9.2 11 1.5 5 1.3-3.2L13.3 16l1.5-5"/></svg>',
      logout: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5.5v16H10"/><path d="M13 8l4 4-4 4M8.5 12H17"/></svg>'
    };
    ["accountCenter", "onboardingLaunch", "preview", "exportWord", "logout"].forEach(id => {
      const button = $("#" + id); if (!button || button.dataset.iconReady) return;
      const label = button.textContent.trim(); button.dataset.iconReady = "1"; button.classList.add("top-action-button");
      button.innerHTML = `${actionIcons[id]}<span>${label}</span>`;
    });
    accountButton.onclick = async () => { if (await ensureSaved()) window.location.href = "/account"; }; $("#onboardingLaunch").onclick = () => { moreWrap.open = false; openOnboarding(); }; $("#logout").onclick = () => logout(); $("#preview").onclick = previewReport; $("#exportWord").onclick = exportWord; $("#send").onclick = generate;
    const triggerManualSave = async () => {
      const btn = $("#manualSaveBtn"), edBtn = $("#editorSaveBtn");
      [btn, edBtn].forEach(b => { if (b) b.disabled = true; });
      try { await persistCurrent(false, true); }
      finally { [btn, edBtn].forEach(b => { if (b) b.disabled = false; }); }
    };
    window.chengjianManualSave = triggerManualSave;
    $("#manualSaveBtn").onclick = triggerManualSave;
    if (!window.__cjSaveShortcutBound) {
      window.__cjSaveShortcutBound = true;
      document.addEventListener("keydown", e => {
        if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "s" && $("#editor")) {
          e.preventDefault();
          window.chengjianManualSave?.();
        }
      });
    }
    $("#prompt").onkeydown = event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") generate(); }; document.querySelectorAll("[data-q]").forEach(button => button.onclick = () => { $("#prompt").value = button.dataset.q; generate(); }); bindPanels();
  }
  function bindPanels() { const side = $(".side"), copilot = $(".copilot"), mask = $("#panelMask"); const toggle = panel => { const opening = !panel.classList.contains("open"); closePanels(); if (opening) { panel.classList.add("open"); mask.classList.add("visible"); } }; $("#navToggle").onclick = () => toggle(side); $("#aiToggle").onclick = () => toggle(copilot); mask.onclick = closePanels; }
  function isReportIdentityConfirmed() {
    const report = state.report || {};
    return String(report.company_identity_status || "").toLowerCase() === "confirmed" && Boolean(String(report.company_name || "").trim()) && Boolean(String(report.company_id || report.company_key || "").trim());
  }
  function renderIdentityGate() {
    const host = $("#identityGate"); if (!host) return;
    host.className = `identity-gate ${isReportIdentityConfirmed() ? "is-confirmed" : "is-pending"}`;
    host.innerHTML = isReportIdentityConfirmed()
      ? `<b>主体已确认</b><span>${escape(state.report.company_name)} · 生成只读取本企业资料</span>`
      : `<b>先确认企业资料</b><span>请在页面顶部“企业资料分析”上传本企业文件；主体确认后才能生成。</span>`;
  }
  function closePanels() { $(".side")?.classList.remove("open"); $(".copilot")?.classList.remove("open"); $("#panelMask")?.classList.remove("visible"); }
  function getReportIndustry() { return state.report?.id ? String(state.report.industry_name || localStorage.getItem(`chengjian_industry_${state.report.id}`) || "").trim() : ""; }
  async function saveIndustry() { if (!state.report?.id) return; const value = $("#industryName").value.trim().slice(0, 120); try { const result = await api(`/api/filing/reports/${state.report.id}`, { method: "PATCH", body: JSON.stringify({ industryName: value }) }); state.report = result.data; state.reports = state.reports.map(report => report.id === state.report.id ? state.report : report); localStorage.removeItem(`chengjian_industry_${state.report.id}`); renderReportSelect(); toast(value ? "行业已保存，将用于资料匹配和专业表达" : "行业已清空"); } catch (error) { toast(error.message, "error"); } }
  function renderReportSelect() { const options = state.reports.map(report => `<option value="${report.id}" ${report.id === state.report.id ? "selected" : ""}>${escape(report.name)}</option>`).join(""); $("#reportSelect").innerHTML = options; $("#drawerReportSelect").innerHTML = options; $("#reportName").value = state.report.name || ""; $("#companyName").value = state.report.company_name || ""; $("#industryName").value = getReportIndustry(); $("#reportYear").value = state.report.report_year || "2026"; $("#reportPeriod").value = state.report.report_period || "年度"; renderIdentityGate(); window.ChengjianHarnessTrace?.syncSession?.({ token: state.token, reportId: state.report?.id || "" }); }
  function renderMain() {
    const item = current(); if (!item) return;
    const content = cleanReaderDraftContent(state.contents.get(item.id) || "");
    const status = state.statuses.get(item.id) || "draft";
    const answers = Object.fromEntries((state.context?.inputs || []).map(input => [input.question_key, input.answer]));
    const tables = tableCollection(state.context?.table, tableRowsFromItem(item).map(row => ({ ...row })));
    const isCompanyInfoItem = String(item.id) === "0";
    $("#main").innerHTML = `<div class="breadcrumb">${escape(item.l1)}　/　${escape(item.l2)}　/　P${item.pageIndex}</div><div class="title-row"><div><h1>${escape(item.item)}</h1><p>金言玉策 ESG ${escape(state.report?.report_year || new Date().getFullYear())} 通用填报模板 · 当前披露项</p></div><span class="pill ${status === "pending_review" ? "review" : ""}" id="reviewStatus">${status === "draft" && content ? "已保存" : statusLabel(status)}</span></div><section class="card"><div class="card-head">模板指引 <span class="chip">当前项</span></div><div class="card-body"><div class="guidance">${escape(item.guidance)}</div></div></section><section class="card"><div class="card-head">本项资料 <span class="chip">仅用于本报告本项，不建立企业知识库</span></div><div class="card-body input-grid">${questionsFor(item).map(question => `<label class="input-field"><b>${question.label}</b><textarea class="contextInput" data-key="${question.key}" placeholder="${escape(question.placeholder)}">${escape(answers[question.key] || "")}</textarea></label>`).join("")}</div></section><section class="card" id="tableSection"><div class="card-head"><span>数据表</span><span class="chip">支持多个命名表格</span>${isCompanyInfoItem ? `<button type="button" class="btn sm secondary" id="fillFromVaultBtn">${uiIcon("building")}<span>从资料库带入</span></button>` : ""}<button type="button" class="btn metric-import-shortcut" id="metricImportShortcut">导入指标</button></div><div class="card-body data-tables-host">${tables.map((table, index) => tableBlock(table, index, tables.length)).join("")}<p class="table-note">可在“管理模板”中继续添加独立数据表；每个表格都会随当前披露项保存。</p></div><div class="metric-import-bar"><div><b>指标事实台账</b><span>把已核对的数值按指标字典导入，供后续生成和质量检查使用。</span><small>字段：item_id、metric_code、value、unit、期间、组织边界、evidence_ids；缺少证据会保留为待核实。</small></div><div class="metric-import-actions"><button type="button" class="btn" id="metricImportTemplate">下载 CSV 模板</button><button type="button" class="btn primary" id="metricImportTrigger">选择 CSV 导入</button><input type="file" id="metricImportFile" accept=".csv,.tsv,text/csv,text/tab-separated-values" hidden></div></div></section><section class="card"><div class="card-head"><span>填报正文</span><div class="editor-head-actions"><span id="wordCount" class="chip">${content.length} 字</span><button type="button" class="btn sm primary editor-save-btn" id="editorSaveBtn">${uiIcon("save")}<span>保存本项</span></button></div></div><div class="card-body"><textarea class="editor" id="editor" placeholder="可手动撰写，或在右侧生成候选稿后确认写入。">${escape(content)}</textarea><p class="editor-ai-disclaimer" role="note">AI 辅助填报免责声明：由 AI 生成、改写或精修的文本及表格建议仅供参考，不代表平台鉴证背书；正式导出、打印或对外披露前，请务必由企业完成事实、数据及合规性人工核验。</p></div></section>`;
    $("#editorSaveBtn").onclick = () => window.chengjianManualSave?.();
    if ($("#fillFromVaultBtn")) {
      $("#fillFromVaultBtn").onclick = async () => {
        const btn = $("#fillFromVaultBtn");
        btn.disabled = true;
        try {
          const res = await api(`/api/filing/reports/${encodeURIComponent(state.report.id)}/vault-profile`);
          const p = res.data || {};
          if (!p.company_name && !p.company_address && !p.company_type && !p.company_scale && !p.business_summary) {
            return toast("客户资料库中暂无可带入的企业档案，请先在侧边栏「客户资料库」上传文档或编辑企业档案", "info");
          }
          const matchValue = metric => {
            const m = String(metric || "");
            if (/公司名称|企业名称|组织名称|法定名称/u.test(m)) return p.company_name || "";
            if (/地址|总部|所在地|注册地/u.test(m)) return p.company_address || "";
            if (/性质|法律形式|所有权|企业类型|类型/u.test(m)) return p.company_type || "";
            if (/规模|员工|人数|营收/u.test(m)) return p.company_scale || "";
            if (/行业|业务|主营|产品|服务/u.test(m)) return p.business_summary || p.industry_name || "";
            return "";
          };
          let filledCells = 0;
          document.querySelectorAll(".data-table-block .table-rows tr").forEach(tr => {
            const metricInput = tr.querySelector('input[data-column="metric"]') || tr.querySelector("input");
            const valInput = tr.querySelector('input[data-column="value"]') || tr.querySelectorAll("input")[1];
            if (!metricInput || !valInput || valInput.value.trim()) return;
            const v = matchValue(metricInput.value);
            if (v) { valInput.value = v; filledCells += 1; }
          });
          const firstCtx = document.querySelector(".contextInput");
          if (firstCtx && !firstCtx.value.trim()) {
            const summaryLines = [
              p.company_name && `企业名称：${p.company_name}`,
              p.company_address && `企业地址：${p.company_address}`,
              p.company_type && `企业类型：${p.company_type}`,
              p.company_scale && `企业规模：${p.company_scale}`,
              p.industry_name && `所属行业：${p.industry_name}`,
              p.business_summary && `主营业务：${p.business_summary}`,
              (p.awards || []).length ? `主要荣誉：${p.awards.slice(0, 6).map(a => a.name).join("、")}` : "",
            ].filter(Boolean);
            if (summaryLines.length) { firstCtx.value = summaryLines.join("\n"); filledCells += 1; }
          }
          if (filledCells > 0) {
            scheduleSave();
            toast(`已从资料库自动带入 ${filledCells} 处企业基础信息（未覆盖已有内容）`, "success");
          } else {
            toast("当前表格和资料栏已有内容，未覆盖原有填写", "info");
          }
        } catch (err) {
          toast(err.message || "从资料库带入失败", "error");
        } finally {
          btn.disabled = false;
        }
      };
    }
    $("#editor").oninput = event => { state.contents.set(item.id, event.target.value); state.statuses.set(item.id, "draft"); $("#wordCount").textContent = `${event.target.value.length} 字`; $("#reviewStatus").textContent = "填写中"; scheduleSave(); updateProgress(); };
    $("#editor").placeholder = "可手动撰写，或使用右侧 AI 生成后直接修改。";
    $("#reviewStatus")?.classList.remove("review");
    if ($("#reviewStatus")) $("#reviewStatus").textContent = content || Object.values(answers).some(value => String(value || "").trim()) ? "已保存" : "未填写";
    document.querySelectorAll(".contextInput").forEach(input => input.oninput = scheduleSave);
    const tableHost = $(".data-tables-host");
    tableHost.onclick = event => {
      const block = event.target.closest(".data-table-block"); if (!block) return;
      const head = $(".table-head", block), body = $(".table-rows", block);
      if (event.target.closest(".add-row")) { body.insertAdjacentHTML("beforeend", tableRow({}, Date.now(), tableColumnsFromEditor(block))); scheduleSave(); return; }
      if (event.target.closest(".add-column")) {
        const columns = tableColumnsFromEditor(block); if (columns.length >= 8) return toast("单个数据表最多支持 8 列");
        const key = `column_${Date.now()}`;
        head.lastElementChild.insertAdjacentHTML("beforebegin", `<th data-column-key="${key}"><input class="table-header-input" data-column-label="${key}" value="新增字段" aria-label="新增字段 列名"><button class="icon-button table-column-remove" data-remove-column="${key}" title="删除此列">×</button></th>`);
        body.querySelectorAll("tr").forEach(row => row.insertCell(-1).innerHTML = `<input data-column="${key}" placeholder="填写新增字段">`); scheduleSave(); return;
      }
      const removeColumn = event.target.closest("[data-remove-column]");
      if (removeColumn) {
        const headers = [...head.querySelectorAll("[data-column-key]")]; if (headers.length <= 1) return toast("数据表至少保留一列");
        const columnIndex = headers.findIndex(node => node.dataset.columnKey === removeColumn.dataset.removeColumn);
        headers[columnIndex]?.remove(); body.querySelectorAll("tr").forEach(row => row.cells[columnIndex]?.remove()); scheduleSave(); return;
      }
      const removeRow = event.target.closest("[data-remove]");
      if (removeRow) { removeRow.closest("tr")?.remove(); scheduleSave(); return; }
      if (event.target.closest(".remove-data-table")) {
        if (!window.confirm("确定删除这个数据表吗？该表当前填写的内容也会一并移除。")) return;
        block.remove(); scheduleSave();
      }
    };
    tableHost.oninput = event => {
      if (event.target.matches(".table-name-input")) event.target.closest(".data-table-title")?.querySelector(".table-name-count")?.replaceChildren(`${event.target.value.length} / 200`);
      scheduleSave();
    };
    $("#metricImportTemplate").onclick = downloadMetricImportTemplate;
    $("#metricImportFile").onchange = async event => { const [file] = event.target.files || []; event.target.value = ""; if (file) await previewMetricImportFile(file); };
    window.chengjianApplyTable = rows => {
      const currentTables = collectTablesFromEditor();
      currentTables[0] = { id: currentTables[0]?.id || `table_1_${Date.now()}`, name: currentTables[0]?.name || "数据表 1", columns: defaultColumns(), rows };
      state.context = { ...state.context, table: tablePayload(currentTables) }; renderMain(); scheduleSave();
    };
    window.chengjianAddDataTable = ({ name = "数据表", headers = [], rowCount = 4 } = {}) => {
      const currentTables = collectTablesFromEditor(); if (currentTables.length >= 8) return toast("当前披露项最多支持 8 个数据表");
      const stamp = Date.now();
      const columns = headers.slice(0, 8).map((label, index) => ({ key: `custom_${stamp}_${index}`, label: String(label || `字段 ${index + 1}`) }));
      const safeColumns = columns.length ? columns : defaultColumns();
      const rows = Array.from({ length: Math.max(1, Math.min(30, Number(rowCount) || 4)) }, () => Object.fromEntries(safeColumns.map(column => [column.key, ""])));
      currentTables.push({ id: `table_${stamp}`, name: String(name || `数据表 ${currentTables.length + 1}`).slice(0, 200), columns: safeColumns, rows });
      state.context = { ...state.context, table: tablePayload(currentTables) }; renderMain(); scheduleSave();
      requestAnimationFrame(() => $(".data-table-block:last-of-type")?.scrollIntoView({ behavior: "smooth", block: "center" }));
    };
    window.chengjianApplyTableTemplate = () => {
      const templateRows = tableRowsFromItem(current()).map(row => ({ metric: row.metric || "", value: row.value || "", unit: row.unit || "", series: row.series || "", note: row.note || "" })).filter(row => Object.values(row).some(Boolean));
      if (!templateRows.length) return { ok: false, reason: "当前披露项没有可用的表格模板" };
      const currentTables = collectTablesFromEditor(); const savedRows = currentTables.flatMap(table => table.rows);
      const hasData = savedRows.some(row => [row?.value, row?.series, row?.note].some(cell => String(cell || "").trim()));
      if (hasData) return { ok: false, reason: "当前数据表已有内容，未覆盖原有数据" };
      currentTables[0] = { id: currentTables[0]?.id || `table_1_${Date.now()}`, name: currentTables[0]?.name || "数据表 1", columns: defaultColumns(), rows: templateRows };
      state.context = { ...state.context, table: tablePayload(currentTables) }; renderMain(); scheduleSave(); return { ok: true, count: templateRows.length };
    };
    updateProgress(); updateTree(); renderAssistant(); offerRecovery();
    window.dispatchEvent(new Event("chengjian:ready"));
  }
  function updateTree() { const activeId = String(current()?.id || ""); document.querySelectorAll(".tree-item").forEach(button => button.classList.toggle("active", button.dataset.id === activeId)); }
  function updateProgress() {
    const visible = activeItems();
    const filled = visible.filter(item => { const row = filledRows.get(String(item.id)); return Boolean(String(state.contents.get(item.id) || "").trim()) || row?.has_user_input || row?.has_table_value; }).length;
    if ($("#count")) $("#count").textContent = `已填写 ${filled} / ${visible.length}`;
    if ($("#progress")) $("#progress").style.width = `${Math.round(filled / Math.max(visible.length, 1) * 100)}%`;
    if ($("#saveState")) $("#saveState").textContent = state.saving === "error" ? "保存失败，请点击保存重试" : state.saving ? "正在保存…" : state.dirty ? "有未保存修改" : (state.lastSavedAt ? `已保存 ${state.lastSavedAt}` : "所有修改已保存");
    ["#manualSaveBtn", "#editorSaveBtn"].forEach(sel => {
      const b = $(sel);
      if (b) b.classList.toggle("is-dirty", Boolean(state.dirty || state.saving === "error"));
    });
  }
  async function ensureSaved() { const saved = await persistCurrent(true); if (!saved.ok) { toast(`保存失败，未执行后续操作：${saved.error}`); return false; } return true; }
  async function select(index) { if (index === state.index) return; const saved = await persistCurrent(true); if (!saved.ok) { toast(`保存失败，未切换当前项：${saved.error}`); return; } state.index = index; await loadContext(); renderMain(); $("#main")?.scrollTo({ top: 0, behavior: "smooth" }); requestAnimationFrame(() => document.querySelector(`.tree-item[data-id="${current().id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })); }
  function tableColumnsFromEditor(root = document) { return [...root.querySelectorAll(".table-head [data-column-key]")].map((cell, index) => ({ key: cell.dataset.columnKey, label: cell.querySelector("[data-column-label]")?.value.trim() || `字段 ${index + 1}` })); }
  function collectTablesFromEditor() {
    const blocks = [...document.querySelectorAll(".data-table-block")];
    if (!blocks.length) return tableCollection(state.context?.table || [], []);
    return blocks.map((block, index) => {
      const columns = tableColumnsFromEditor(block);
      const rows = [...block.querySelectorAll(".table-rows tr")].map(row => Object.fromEntries([...row.querySelectorAll("input[data-column]")].map(input => [input.dataset.column, input.value.trim()])));
      return { id: block.dataset.tableId || `table_${index + 1}`, name: $(".table-name-input", block)?.value.trim() || `数据表 ${index + 1}`, columns, rows };
    });
  }
  function tablePayload(tables) { const safe = tables.length ? tables : tableCollection([], []); return { tables: safe, columns: safe[0].columns, rows: safe[0].rows }; }
  function collectContext() { const inputs = questionsFor(current()).map(question => ({ questionKey: question.key, questionLabel: question.label, answer: $(`.contextInput[data-key="${question.key}"]`)?.value.trim() || "" })); return { inputs, table: tablePayload(collectTablesFromEditor()) }; }
  function scheduleSave() { clearTimeout(state.autosave); state.changeVersion += 1; state.dirty = true; state.saving = true; backUpEditor(); updateProgress(); state.autosave = setTimeout(() => persistCurrent(true), 900); }
  async function persistCurrent(quiet = false, force = false) {
    if (!state.report || !current()) return { ok: true };
    if (!force && !state.dirty && !state.saving) return { ok: true };
    if (state.savePromise) {
      const previous = await state.savePromise;
      if (!force && (!previous.ok || !state.dirty)) return previous;
    }
    clearTimeout(state.autosave);
    state.autosave = null;
    const item = current();
    const content = cleanReaderDraftContent($("#editor")?.value ?? state.contents.get(item.id) ?? "");
    const versionAtStart = state.changeVersion;
    state.saving = "request";
    updateProgress();
    let task;
    task = (async () => {
      try {
        const status = "draft";
        const detail = collectContext();
        await api(`/api/filing/reports/${state.report.id}/items/${encodeURIComponent(item.id)}/context`, { method: "PUT", body: JSON.stringify({ ...detail, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance }) });
        await api("/api/filing/", { method: "POST", body: JSON.stringify({ reportId: state.report.id, items: [{ itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, content, reviewStatus: status }] }) });
        state.contents.set(item.id, content);
        state.statuses.set(item.id, status);
        const baseline = tableRowsFromItem(item);
        const hasTableValue = (detail.table.tables || []).some((table, tableIndex) => table.rows.some((row, index) => Object.entries(row).some(([key, value]) => !/^(metric|indicator|item|name|unit|label)$/i.test(key) && String(value || "").trim() && String(value) !== String((tableIndex === 0 ? baseline[index]?.[key] : "") || ""))));
        filledRows.set(String(item.id), { item_id: item.id, content, has_user_input: detail.inputs.some(input => input.answer.trim()), has_table_value: hasTableValue });
        state.dirty = state.changeVersion !== versionAtStart;
        state.saving = false;
        state.lastSavedAt = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        if (!state.dirty) { try { localStorage.removeItem(recoveryKey()); } catch { /* storage may be unavailable */ } }
        updateProgress();
        window.dispatchEvent(new Event("chengjian:filing-saved"));
        if (!state.dirty && $("#reviewStatus")) $("#reviewStatus").textContent = content ? "已保存" : "未填写";
        if (!quiet) toast(`当前项已保存（${state.lastSavedAt}）`, "success");
        return { ok: true };
      } catch (error) {
        state.saving = "error";
        state.dirty = true;
        updateProgress();
        toast(`保存失败：${error.message}`, "error");
        return { ok: false, error: error.message };
      } finally {
        if (state.savePromise === task) state.savePromise = null;
      }
    })();
    state.savePromise = task;
    return task;
  }
  window.chengjianRestoreItemContent = async (itemId, previousContent) => {
    if (!state.report) return false;
    const item = activeItems().find(row => String(row.id) === String(itemId));
    if (!item) return false;
    await api("/api/filing/", {
      method: "POST",
      body: JSON.stringify({
        reportId: state.report.id,
        items: [{ itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, content: previousContent, reviewStatus: "draft" }],
      }),
    });
    state.contents.set(item.id, previousContent);
    if (String(current()?.id) === String(item.id) && $("#editor")) {
      $("#editor").value = previousContent;
      if ($("#wordCount")) $("#wordCount").textContent = `${previousContent.length} 字`;
    }
    window.dispatchEvent(new Event("chengjian:filing-saved"));
    return true;
  };
  function validMeta(year, period) { if (!/^(19|20)\d{2}$/.test(year)) return toast("年度需为 4 位数字，例如 2026"), false; if (!["年度", "半年度", "第一季度", "第二季度", "第三季度", "第四季度"].includes(period)) return toast("请选择规范的报告期间"), false; return true; }
  async function saveReport() { const year = $("#reportYear").value.trim(), period = $("#reportPeriod").value; if (!validMeta(year, period)) return; try { const result = await api(`/api/filing/reports/${state.report.id}`, { method: "PATCH", body: JSON.stringify({ name: $("#reportName").value.trim(), companyName: $("#companyName").value.trim(), industryName: $("#industryName").value.trim(), reportYear: year, reportPeriod: period }) }); state.report = result.data; state.reports = state.reports.map(report => report.id === state.report.id ? state.report : report); renderReportSelect(); toast("报告信息已保存"); } catch (error) { toast(error.message, "error"); } }
  async function createReport() { if (!(await ensureSaved())) return; const modal = document.createElement("div"); modal.className = "modal-mask"; modal.innerHTML = `<form class="report-modal"><h2>新建报告</h2><p>先确定报告主体，创建后上传该企业资料，系统会按披露项逐条生成。</p><label>报告名称<input name="name" required maxlength="200" placeholder="例如：2026 年 ESG 报告"></label><label>企业名称<input name="companyName" required maxlength="200" placeholder="填写报告主体全称"></label><label>所属行业<input name="industryName" required maxlength="120" placeholder="例如：软件与信息服务、制造业、金融业"></label><div class="modal-fields"><label>年度<input name="year" required inputmode="numeric" maxlength="4" pattern="(19|20)\\d{2}" value="${new Date().getFullYear()}"></label><label>期间<select name="period"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select></label></div><div class="modal-actions"><button class="btn" type="button">取消</button><button class="btn primary" type="submit">创建并上传资料</button></div></form>`; document.body.append(modal); const form = $("form", modal); $("button[type=button]", modal).onclick = () => modal.remove(); modal.onclick = event => { if (event.target === modal) modal.remove(); }; form.onsubmit = async event => { event.preventDefault(); const fields = new FormData(form), name = String(fields.get("name") || "").trim(), companyName = String(fields.get("companyName") || "").trim(), industryName = String(fields.get("industryName") || "").trim(), year = String(fields.get("year") || "").trim(), period = String(fields.get("period") || ""); if (!name || !companyName || !industryName) return toast("请完整填写报告名称、企业名称和所属行业"); if (!validMeta(year, period)) return; try { const submit = form.querySelector("[type=submit]"); if (submit.disabled) return; submit.disabled = true; const candidate = state.reports.length === 1 && !state.report.company_name && /^20\d{2} ESG 报告$/.test(state.report.name) ? state.report : null; const snapshot = candidate ? (await api(`/api/filing/reports/${candidate.id}/preview`)).data : null; const reusable = snapshot && !snapshot.rows.length && !snapshot.compilation.length && !snapshot.report_sources.length; const result = await api(reusable ? `/api/filing/reports/${candidate.id}` : "/api/filing/reports", { method: reusable ? "PATCH" : "POST", body: JSON.stringify({ name, companyName, industryName, reportYear: year, reportPeriod: period }) }); if (reusable) state.reports = [result.data]; else state.reports.unshift(result.data); state.report = result.data; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); filledRows.clear(); state.index = 0; await loadContext(); renderReportSelect(); renderMain(); modal.remove(); window.dispatchEvent(new Event("chengjian:open-upload")); toast("报告已创建，请上传该企业资料后开始逐项生成"); } catch (error) { form.querySelector("[type=submit]").disabled = false; toast(error.message, "error"); } }; $("input[name=name]", modal).focus(); }
  async function archiveReport() { if (!(await ensureSaved())) return; const button = $("#archiveReport"); if (button.dataset.confirm !== "1") { button.dataset.confirm = "1"; button.textContent = "再次点击确认归档"; setTimeout(() => { if (button.dataset.confirm === "1") { button.dataset.confirm = ""; button.textContent = "归档本报告"; } }, 5000); return; } try { button.disabled = true; await api(`/api/filing/reports/${state.report.id}/archive`, { method: "POST" }); state.reports = state.reports.filter(report => report.id !== state.report.id); if (!state.reports.length) { const result = await api("/api/filing/reports"); state.reports = result.data; } state.report = state.reports[0]; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); state.index = 0; await hydrateReport(); renderReportSelect(); renderMain(); closePanels(); toast("报告已归档，可在新报告中继续填报"); } catch (error) { button.disabled = false; button.dataset.confirm = ""; button.textContent = "归档本报告"; toast(error.message); } }
  async function switchReport(id) { const next = state.reports.find(report => report.id === id); if (!next) return toast("未找到目标报告"); if (!(await ensureSaved())) return; state.report = next; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); state.index = 0; await hydrateReport(); renderReportSelect(); renderMain(); }
  async function loadContext() { const item = current(); const context = await api(`/api/filing/reports/${state.report.id}/items/${encodeURIComponent(item.id)}/context`); state.context = { inputs: context.inputs || [], table: context.table || [] }; state.drafts = []; state.chat = []; }
  function chatWithoutPendingDraftDuplicates() {
    const pendingCounts = new Map();
    state.drafts.filter(draft => draft.status === "pending_review").forEach(draft => { const content = String(draft.content || "").trim(); if (content) pendingCounts.set(content, (pendingCounts.get(content) || 0) + 1); });
    const visible = [...state.chat];
    for (let index = visible.length - 1; index >= 0; index -= 1) {
      const entry = visible[index], content = String(entry.content || "").trim(), count = pendingCounts.get(content) || 0;
      if (entry.role === "assistant" && content && count > 0) { visible.splice(index, 1); pendingCounts.set(content, count - 1); }
    }
    return visible;
  }
  const qualityList = value => Array.isArray(value) ? value.map(entry => String(entry ?? "").trim()).filter(Boolean) : [];
  const qualityBool = value => value === true || value === "true" ? true : value === false || value === "false" ? false : null;
  const qualityStatus = value => String(value ?? "").trim().toLowerCase();
  const qualityObject = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  function parseQualityOutput(value) {
    if (!value) return {};
    if (typeof value !== "string") return qualityObject(value);
    try { return qualityObject(JSON.parse(value)); } catch { return {}; }
  }
  function qualityEvidenceIds(...values) {
    const ids = [];
    const add = value => {
      if (Array.isArray(value)) return value.forEach(add);
      if (value && typeof value === "object") return add(value.evidence_ids ?? value.evidenceIds);
      const raw = String(value ?? "").trim();
      if ((raw.startsWith("[") || raw.startsWith("{")) && raw.endsWith(raw.startsWith("[") ? "]" : "}")) {
        try { return add(JSON.parse(raw)); } catch { return; }
      }
      const id = raw;
      if (id && id !== "0") ids.push(id);
    };
    values.forEach(add);
    return [...new Set(ids)];
  }
  function qualityChecks(value) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== "object") return [];
    return Object.entries(value).map(([code, result]) => result && typeof result === "object" ? { code, ...result } : { code, passed: result });
  }
  function draftQuality(draft) {
    const output = parseQualityOutput(draft.outputJson ?? draft.output_json);
    const inputContext = qualityObject(draft.inputContext ?? draft.input_context);
    const validationStatus = qualityStatus(draft.validationStatus ?? draft.validation_status);
    const missing = [...qualityList(draft.missingFields ?? draft.missing_fields), ...qualityList(output.missing_fields)];
    const placeholders = String(draft.content || "").match(/【(?:待补充|待确认|待核验|请填写)[^】]*】/gu) || [];
    const missingItems = [...new Set([...missing, ...placeholders])].slice(0, 3);
    const evidenceIds = qualityEvidenceIds(
      draft.evidenceIds ?? draft.evidence_ids,
      output.evidence_ids,
      Array.isArray(output.paragraphs) ? output.paragraphs.map(paragraph => paragraph?.evidence_ids ?? paragraph?.evidenceIds) : [],
      Array.isArray(output.metrics) ? output.metrics.map(metric => metric?.evidence_ids ?? metric?.evidenceIds) : [],
      draft.retrievedEvidenceIds ?? draft.retrieved_evidence_ids,
      inputContext.retrieved_evidence_ids ?? inputContext.retrievedEvidenceIds
    );
    const rawEvidenceCount = draft.evidenceCount ?? draft.evidence_count ?? output.evidence_count;
    const evidenceCount = Number.isFinite(Number(rawEvidenceCount)) ? Math.max(0, Number(rawEvidenceCount)) : new Set(evidenceIds).size;
    const retrievalStrategy = String(draft.retrievalStrategy ?? draft.retrieval_strategy ?? inputContext.retrieval_strategy ?? inputContext.retrievalStrategy ?? "").trim();
    const checks = qualityChecks(draft.validationChecks ?? draft.validation_checks ?? draft.validationResults ?? draft.validation_results ?? output.validation_checks ?? output.validationChecks)
      .map(check => ({
        code: String(check?.code ?? check?.check_code ?? check?.checkCode ?? check?.name ?? "").trim(),
        passed: qualityBool(check?.passed ?? check?.ok ?? check?.valid),
        severity: qualityStatus(check?.severity ?? (check?.passed === false ? "error" : "info")),
        message: String(check?.message ?? check?.detail ?? check?.reason ?? "").trim(),
        evidenceCount: qualityEvidenceIds(check?.evidence_ids ?? check?.evidenceIds).length
      }))
      .filter(check => check.code || check.message);
    const errorChecks = checks.filter(check => check.passed === false && check.severity !== "warning" && check.severity !== "warn");
    const warningChecks = checks.filter(check => check.passed === false && (check.severity === "warning" || check.severity === "warn"));
    const reportedErrors = Number(draft.validationErrorCount ?? draft.validation_error_count);
    const validationErrorCount = Number.isFinite(reportedErrors) ? Math.max(0, reportedErrors) : errorChecks.length;
    const validationFailed = validationStatus === "failed" || validationErrorCount > 0 || errorChecks.length > 0;
    const validationPassed = validationStatus === "passed" && !validationFailed;
    const reviewStatus = qualityStatus(draft.reviewStatus ?? draft.review_status ?? draft.status);
    const reviewApproved = ["approved", "reviewed", "quality_approved"].includes(reviewStatus);
    const validation = validationFailed
      ? { label: `校验未通过${validationErrorCount ? ` · ${validationErrorCount} 项错误` : ""}`, tone: "failed" }
      : validationPassed
        ? { label: "校验通过", tone: "passed" }
        : { label: "待校验 / 待核对", tone: "pending" };
    const retrieval = retrievalStrategy ? { label: `生产检索 · ${retrievalStrategy}`, tone: "passed" } : { label: "检索策略待回传", tone: "pending" };
    const evidence = evidenceCount ? { label: `已回链 ${evidenceCount} 条`, tone: "passed" } : { label: "证据链待回链", tone: "pending" };
    const review = reviewApproved ? { label: "人工复核通过", tone: "passed" } : reviewStatus === "rejected" ? { label: "复核未通过", tone: "failed" } : { label: "待人工复核", tone: "pending" };
    const detail = missingItems.length
      ? `待补充或核验：${missingItems.join("；")}`
      : validationFailed
        ? "请先处理校验失败项；如确需采用，必须填写强制采用理由。"
        : !retrievalStrategy || !evidenceCount
          ? `证据质量提示：${!retrievalStrategy ? "检索策略未回传" : "尚未发现可展示的证据回链"}。`
          : "";
    return { validation, retrieval, evidence, review, detail, checks, warningChecks };
  }
  function qualityChecksMarkup(quality) {
    if (!quality.checks.length) return "";
    const rows = quality.checks.slice(0, 12).map(check => {
      const tone = check.passed === false ? (check.severity === "warning" || check.severity === "warn" ? "warning" : "failed") : "passed";
      const label = check.passed === false ? (tone === "warning" ? "提醒" : "失败") : "通过";
      const title = [check.code, check.message].filter(Boolean).join("：") || "未命名校验";
      return `<li class="draft-check ${tone}"><span>${label}</span><em>${escape(title)}</em>${check.evidenceCount ? `<small>证据 ${check.evidenceCount} 条</small>` : ""}</li>`;
    }).join("");
    return `<details class="draft-quality-details"><summary>查看校验明细（${quality.checks.length}）</summary><ul>${rows}</ul></details>`;
  }
  function renderAssistant() {
    const chat = $("#chat");
    const visibleChat = chatWithoutPendingDraftDuplicates();
    chat.innerHTML = visibleChat.map(entry => `<div class="message ${entry.role === "user" ? "user" : "ai"}">${entry.role !== "user" ? "<small>金言玉策助手</small>" : ""}${escape(entry.content)}</div>`).join("") || `<div class="message ai"><small>金言玉策助手</small>请先填写本项资料，生成的正文会直接写入编辑区。</div>`;
    chat.scrollTop = chat.scrollHeight;
  }
  async function generate() { if (!isReportIdentityConfirmed()) return toast("请先上传并确认本企业资料，确认主体后才能生成", "info"); if (isLockedClient() && hasUsedTrialGenerate()) return showServiceQrModal("generate_limit"); if (isLockedClient() && !hasUsedTrialGenerate() && !(await confirmSingleTrialVsBatch())) return; const item = current(); const instruction = $("#prompt").value.trim() || "请根据当前资料撰写正文。"; const mode = $("#textMode")?.value === "quick" ? "quick" : "deep"; $("#prompt").value = ""; const clientRequestId = window.ChengjianHarnessTrace?.nextClientRequestId("single") || `single-${Date.now()}`; try { if (!(await ensureSaved())) return; $("#send").disabled = true; $("#send").textContent = "生成中…"; const result = await api("/api/filing/generate", { method: "POST", body: JSON.stringify({ reportId: state.report.id, itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, templates: item.templates, instruction, mode, batchMode: true, clientRequestId, industry: getReportIndustry(), industryName: getReportIndustry(), referenceMode: "reference" }) }); if (isLockedClient()) window.ChengjianClientGate?.markTrialUsedLocal?.(); if (window.ChengjianHarnessTrace?.isStopped({ clientRequestId })) return toast("本次生成已停止，未覆盖原正文", "info"); if (result.skipped) return toast(result.skip?.message || "当前披露项缺少必须的企业数据，已跳过且不会写入报告。", "info"); if (result.outcome === "conflict_preserved" || result.autoAdoptAllowed === false) { await loadContext(); renderMain(); renderAssistant(); return toast(result.unresolvedReason?.summary || "存在未解决的数据冲突或校验问题，已保留原正文，请核实后重试。", "warning"); } if (window.ChengjianHarnessTrace && !window.ChengjianHarnessTrace.canAutoAdoptGeneratedResult(result, { clientRequestId })) return toast("本次生成已停止，未覆盖原正文", "info"); const adopted = await api(`/api/filing/${encodeURIComponent(item.id)}/drafts/${encodeURIComponent(result.draft.id)}/adopt`, { method: "POST", body: JSON.stringify({ reportId: state.report.id, applyMode: "overwrite", writeMode: "overwrite" }) }); if (current()?.id === item.id) { state.contents.set(item.id, adopted.content || result.content || result.draft?.content || ""); await loadContext(); renderMain(); renderAssistant(); } toast("正文已写入，可直接修改", "success"); } catch (error) { if (error.code === "CLIENT_UNLOCK_REQUIRED") { window.ChengjianClientGate?.markTrialUsedLocal?.(); showServiceQrModal(error.reason || "generate_limit"); return; } toast(`生成失败：${error.message}`, "error"); } finally { $("#send").disabled = false; $("#send").textContent = "生成正文"; } }
  async function reportHtml() {
    const result = await api(`/api/filing/reports/${encodeURIComponent(state.report.id)}/preview`);
    const builder = window.ChengjianProfessionalReportTemplate;
    if (!builder?.build) throw new Error("报告模板尚未加载，请刷新页面后重试");
    return builder.build(result.data || {});
  }
  function showReportPreview(html) {
    document.querySelector(".report-preview-mask")?.remove();
    const modal = document.createElement("div");
    modal.className = "report-preview-mask";
    modal.innerHTML = `<section class="report-preview" role="dialog" aria-modal="true" aria-label="报告预览"><header class="report-preview-header"><div class="report-preview-heading"><div><b>报告预览</b><span>A4 纵向 · 当前报告</span></div><div class="report-preview-actions"><button class="btn primary" type="button" data-print>打印 / 保存 PDF</button><button class="btn" type="button" data-close>关闭</button></div></div><p class="report-preview-ai-disclaimer" role="note">AI 辅助生成免责声明：若本报告包含 AI 辅助撰写、汇总或精修内容，仅作编制参考，不构成第三方鉴证或法律意见；对外披露前请务必由填报企业人工核实全部数据与陈述（本提示仅在预览窗显示，不印入报告正文）。</p></header><iframe title="报告预览" sandbox="allow-modals allow-same-origin"></iframe></section>`;
    document.body.append(modal);
    const frame = $("iframe", modal);
    const printButton = $("[data-print]", modal);
    let ready = false;
    frame.onload = () => { ready = true; };
    frame.srcdoc = html;
    $("[data-close]", modal).onclick = () => modal.remove();
    modal.onclick = event => { if (event.target === modal) modal.remove(); };
    printButton.onclick = async () => {
      if (printButton.disabled) return;
      printButton.disabled = true;
      try {
        if (!ready) await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("报告页面尚未加载完成")), 10000);
          frame.addEventListener("load", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        const document = frame.contentDocument;
        if (!document) throw new Error("报告页面尚未准备好");
        await document.fonts?.ready;
        await Promise.all([...document.images].map(image => image.complete ? Promise.resolve() : new Promise(resolve => { image.onload = resolve; image.onerror = resolve; })));
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch (error) { toast(`打印/PDF 失败：${error.message}`, "error"); }
      finally { printButton.disabled = false; }
    };
  }
  window.chengjianShowReportPreview = showReportPreview;
  async function previewReport() { if (isLockedClient()) return showServiceQrModal("print"); try { if (!(await ensureSaved())) return; showReportPreview(await reportHtml()); } catch (error) { if (error.code === "CLIENT_UNLOCK_REQUIRED") return showServiceQrModal("print"); toast(`预览生成失败：${error.message}`); } }
  async function exportWord() { if (isLockedClient()) return showServiceQrModal("export"); try { if (!(await ensureSaved())) return; const response = await fetch(`/api/filing/reports/${encodeURIComponent(state.report.id)}/export`, { headers: state.token ? { Authorization: `Bearer ${state.token}` } : {} }); if (!response.ok) { const body = await response.json().catch(() => ({})); if (body.code === "CLIENT_UNLOCK_REQUIRED") return showServiceQrModal("export"); throw new Error(body.error || "Word 导出失败"); } const blob = await response.blob(); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${state.report.name || "金言玉策ESG报告"}.docx`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000); toast("Word 报告已下载"); } catch (error) { toast(error.message, "error"); } }
  async function hydrateReport() { const filing = await api(`/api/filing/?reportId=${state.report.id}`); filledRows.clear(); filing.data.forEach(row => { filledRows.set(String(row.item_id), row); state.contents.set(row.item_id, cleanReaderDraftContent(row.content || "")); state.statuses.set(row.item_id, row.review_status); }); await loadContext(); }
  window.chengjianRefreshCurrent = async () => { if (!state.report || !current()) return; await hydrateReport(); renderReportSelect(); renderMain(); };
  window.chengjianNavigateToItem = async itemId => {
    const nextIndex = activeItems().findIndex(item => String(item.id) === String(itemId));
    if (nextIndex < 0 || !state.report) return;
    if (nextIndex !== state.index) { if (!(await ensureSaved())) return; state.index = nextIndex; await loadContext(); renderMain(); }
    $("#main")?.scrollTo({ top: 0, behavior: "smooth" });
    requestAnimationFrame(() => document.querySelector(`.tree-item[data-id="${current().id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };
  function renderWorkspaceLoading(label = "工作台加载中") {
    const main = $("#main");
    if (!main) return;
    main.innerHTML = `<div class="workspace-loading" role="status"><span class="workspace-loading-mark"></span><h2>${escape(label)}</h2><p>正在读取报告内容，请稍候。</p></div>`;
  }
  async function hydrate() {
    state.dirty = false; state.saving = false; filledRows.clear();
    state.workspaceMode = "filing";
    shell();
    renderWorkspaceLoading("工作台加载中");
    const reports = await api("/api/filing/reports");
    state.reports = Array.isArray(reports.data) ? reports.data : [];
    state.report = state.reports[0] || null;
    state.contents.clear();
    state.statuses.clear();
    state.index = 0;
    notifyTrainingContext();
    api("/api/filing/metric-dictionary").then(dictionary => { state.metricDictionary = dictionary.data; }).catch(() => { state.metricDictionary = null; });
    if (!state.report) {
      $("#main").innerHTML = `<div class="workspace-loading empty"><h2>还没有报告</h2><p>点击“新建报告”，填写主体信息并上传该企业资料。</p></div>`;
      scheduleFirstLoginTutorial();
      return;
    }
    renderReportSelect();
    await hydrateReport();
    renderReportSelect();
    renderMain();
    scheduleFirstLoginTutorial();
  }
  function showLogin() {
    $("#app").innerHTML = `<div class="login"><header class="landing-header"><div class="landing-brand"><img src="/brand-logo.png" alt="金言玉策"><span>金言玉策 <small>ESG</small></span></div><button type="button" class="landing-login" data-open-login>登录</button></header><section class="login-hero"><div class="login-hero-content"><span>SUSTAINABILITY IN ACTION</span><h2>记录责任实践<br><em>共赴可持续未来</em></h2><p>汇聚企业实践与真实数据，让每一步成长清晰可见。</p><button type="button" class="landing-cta" data-open-login>进入填报工作台 <span aria-hidden="true">↗</span></button></div></section><div class="login-overlay" hidden><div class="login-box"><button type="button" class="login-close" aria-label="关闭登录窗口">×</button><div class="login-mark"><i class="mark"></i>金言玉策 ESG</div><h1>进入正式填报</h1><p>使用手机号、邮箱或分配账号登录，按披露项智能生成专属 ESG 报告。</p><div class="login-mode-tabs" role="tablist"><button type="button" class="is-active" data-login-mode="password">密码登录</button><button type="button" data-login-mode="sms">手机验证码登录</button></div><div id="authInlineErr" class="cj-inline-error" hidden></div><form id="auth"><label class="field">手机号 / 邮箱 / 账号</label><input class="input" name="username" autocomplete="username" required minlength="2" placeholder="请输入手机号、邮箱或账号"><label class="field">密码</label><input class="input" name="password" type="password" autocomplete="current-password" required minlength="6" placeholder="请输入登录密码"><button class="btn primary full" id="authButton" type="submit">登录工作台</button></form><form id="authSms" hidden><label class="field">11 位手机号</label><input class="input" name="phone" type="tel" autocomplete="tel" required maxlength="20" placeholder="请输入绑定的中国大陆手机号"><label class="field">短信验证码</label><div class="sms-code-row"><input class="input" name="code" inputmode="numeric" maxlength="6" required placeholder="6 位数字验证码"><button type="button" class="btn secondary sms-send-btn" id="smsSendBtn">获取验证码</button></div><button class="btn primary full" id="authSmsButton" type="submit">验证码登录</button></form><div class="auth-switch">账号由顾问或管理员创建，请使用分配的手机号/邮箱登录。</div></div></div></div>`;
    const overlay = document.querySelector(".login-overlay");
    const errBox = $("#authInlineErr");
    const pwdForm = $("#auth");
    const smsForm = $("#authSms");
    const smsSendBtn = $("#smsSendBtn");
    let closeTimer, loginTrigger, countdownTimer;
    const showErr = msg => { if (!msg) { errBox.hidden = true; errBox.textContent = ""; } else { errBox.textContent = msg; errBox.hidden = false; } };
    const openLogin = event => { clearTimeout(closeTimer); showErr(""); loginTrigger = event.currentTarget; overlay.hidden = false; overlay.classList.remove("is-closing"); overlay.querySelector("form:not([hidden]) input")?.focus(); };
    const closeLogin = () => { if (overlay.hidden || overlay.classList.contains("is-closing")) return; overlay.classList.add("is-closing"); closeTimer = setTimeout(() => { overlay.hidden = true; overlay.classList.remove("is-closing"); loginTrigger?.focus(); }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 250); };
    const finishLogin = async data => {
      updateOnboardingLogin(data.user);
      if (["staff", "owner"].includes(data.user?.role)) {
        sessionStorage.setItem("cj_home_user", JSON.stringify(data.user));
        if (data.user.role === "owner") sessionStorage.setItem("ops_token", data.token);
        tokenStorage.removeItem("chengjian_token"); state.token = ""; state.staffToken = data.token;
        tokenStorage.setItem("chengjian_staff_token", data.token);
        await showRoleHome(data.user);
      } else {
        tokenStorage.removeItem("chengjian_staff_token"); tokenStorage.removeItem("chengjian_active_client_id");
        state.staffToken = ""; state.staffClients = []; state.clientId = ""; state.token = data.token;
        tokenStorage.setItem("chengjian_token", state.token);
        sessionStorage.setItem("cj_home_user", JSON.stringify(data.user));
        await showRoleHome(data.user);
      }
    };
    document.querySelectorAll("[data-open-login]").forEach(button => button.addEventListener("click", openLogin));
    overlay.querySelector(".login-close").onclick = closeLogin;
    overlay.onclick = event => { if (event.target === overlay) closeLogin(); };
    overlay.onkeydown = event => { if (event.key === "Escape") closeLogin(); };
    document.querySelectorAll("[data-login-mode]").forEach(tab => tab.onclick = () => {
      showErr("");
      const mode = tab.dataset.loginMode;
      document.querySelectorAll("[data-login-mode]").forEach(t => t.classList.toggle("is-active", t === tab));
      pwdForm.hidden = mode !== "password";
      smsForm.hidden = mode !== "sms";
      overlay.querySelector("form:not([hidden]) input")?.focus();
    });
    pwdForm.onsubmit = async event => {
      event.preventDefault(); showErr("");
      const form = new FormData(event.currentTarget);
      const submitLogin = async (selectedUserId = null) => {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: form.get("username"), password: form.get("password"), ...(selectedUserId ? { selectedUserId } : {}) }),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "登录失败");
        if (data.selectAccount && Array.isArray(data.accounts) && data.accounts.length) {
          let picker = overlay.querySelector("#cjLoginAccountPicker");
          if (!picker) {
            picker = document.createElement("div");
            picker.id = "cjLoginAccountPicker";
            picker.className = "cj-login-account-picker";
            pwdForm.after(picker);
          }
          picker.innerHTML = `<div class="cj-lap-head"><b>该账号关联了 ${data.accounts.length} 家企业，请选择要进入的企业：</b></div><div class="cj-lap-list">${data.accounts.map(acc => `<button type="button" class="cj-lap-item" data-pick-uid="${escape(acc.id)}"><b>${escape(acc.company_name || acc.username)}</b><small>${escape(acc.username)}</small></button>`).join("")}</div>`;
          picker.querySelectorAll("[data-pick-uid]").forEach(btn => btn.onclick = async () => {
            btn.disabled = true;
            try { await submitLogin(Number(btn.dataset.pickUid)); }
            catch (err) { showErr(err.message); btn.disabled = false; }
          });
          return;
        }
        overlay.querySelector("#cjLoginAccountPicker")?.remove();
        await finishLogin(data);
      };
      try {
        await submitLogin();
      } catch (error) { showErr(error.message); if (state.staffToken) logout(true); }
    };
    smsSendBtn.onclick = async () => {
      showErr("");
      const phone = String(smsForm.querySelector("[name=phone]").value || "").trim();
      if (!/^1[3-9]\d{9}$/.test(phone.replace(/[\s-]+/g, "").replace(/^\+?86/, ""))) return showErr("请输入有效的 11 位中国大陆手机号");
      smsSendBtn.disabled = true;
      try {
        const res = await fetch("/api/auth/verification/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "验证码发送失败");
        toast("验证码已发送，5 分钟内有效", "success");
        let left = Number(data.data?.cooldownSeconds || 60);
        clearInterval(countdownTimer);
        smsSendBtn.textContent = `${left}s 后重发`;
        countdownTimer = setInterval(() => {
          left -= 1;
          if (left <= 0) { clearInterval(countdownTimer); smsSendBtn.disabled = false; smsSendBtn.textContent = "获取验证码"; }
          else smsSendBtn.textContent = `${left}s 后重发`;
        }, 1000);
      } catch (error) { showErr(error.message); smsSendBtn.disabled = false; }
    };
    smsForm.onsubmit = async event => {
      event.preventDefault(); showErr("");
      const form = new FormData(event.currentTarget);
      try {
        const res = await fetch("/api/auth/verification/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: form.get("phone"), code: form.get("code") }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "验证码登录失败");
        clearInterval(countdownTimer);
        await finishLogin(data);
      } catch (error) { showErr(error.message); }
    };
  }
  ((state.staffToken || state.token) && sessionStorage.getItem("cj_home_user") ? showRoleHome(JSON.parse(sessionStorage.getItem("cj_home_user"))) : state.staffToken ? enterStaffWorkspace() : state.token ? hydrate() : Promise.resolve(showLogin())).catch(error => { toast(error.message, "error"); logout(); });
})();
