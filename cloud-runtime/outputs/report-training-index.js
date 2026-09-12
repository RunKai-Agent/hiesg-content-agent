(() => {
  "use strict";

  const NS = "ChengjianReportTrainingIndex";
  const COMPANY_NAME = "北京市金言玉策管理咨询有限公司";
  const TEMPLATE_ITEM_COUNT = 192;
  const VARIANTS = [
    { code: "compliance", name: "ESG报告", style_label: "合规清晰", description: "同一套 ESG 披露要求，突出责任、流程、指标和标准对应关系。" },
    { code: "strategy", name: "ESG报告", style_label: "战略关联", description: "同一套 ESG 披露要求，突出 ESG 与业务定位、客户价值和长期能力的连接。" },
    { code: "practice", name: "ESG报告", style_label: "实务落地", description: "同一套 ESG 披露要求，突出咨询服务流程、项目动作和持续改进。" },
  ];
  const state = { mounted: false, open: false, loading: false, scopeEditing: false, scopeSaving: false, data: null, panel: null, lastCompany: "" };
  const SCOPE_STATUS_OPTIONS = [["unknown", "待确认"], ["yes", "是"], ["no", "否"]];
  const SCOPE_FIELDS = [
    ["listed_status", "上市属性", "status"],
    ["listing_board", "上市地点（如有）", "input"],
    ["central_enterprise_status", "中央企业", "status"],
    ["state_owned_status", "国有属性", "status"],
    ["ifrs_s1_adoption_status", "IFRS S1 采用", "status"],
    ["ifrs_s2_adoption_status", "IFRS S2 采用", "status"],
    ["gri_adoption_status", "GRI 采用", "status"],
    ["sasb_adoption_status", "SASB 采用", "status"],
    ["tcfd_usage_status", "TCFD 使用", "status"],
    ["report_purpose", "报告用途", "purpose"],
  ];

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);
  const text = (value, fallback = "—") => {
    const result = String(value ?? "").trim();
    return result || fallback;
  };
  const numberOrDash = value => Number.isFinite(Number(value)) ? String(Number(value)) : "—";
  const token = () => localStorage.getItem("chengjian_token") || "";
  const companyFromPage = () => document.querySelector("#companyName")?.value?.trim() || COMPANY_NAME;
  const dispatch = (name, detail = {}) => window.dispatchEvent(new CustomEvent(name, { detail }));

  async function requestJSON(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers: { Accept: "application/json", ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
      });
    } catch (error) {
      throw new Error("训练索引暂不可用");
    }
    const body = await response.json().catch(() => ({ ok: false }));
    if (!response.ok || body.ok === false) throw new Error(body.error || "训练索引暂不可用");
    return body;
  }

  function createElement(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function currentDataReports() {
    const payload = state.data?.data || state.data || {};
    if (Array.isArray(payload)) return payload;
    const list = payload.reports || payload.items || payload.variants;
    return Array.isArray(list) ? list : [];
  }

  function variantFor(raw, index) {
    const fallback = VARIANTS[index] || VARIANTS[0];
    return {
      ...fallback,
      ...raw,
      report_id: raw?.report_id || raw?.reportId || raw?.id || "",
      company_name: text(raw?.company_name || raw?.companyName || currentDataCompany(), currentDataCompany()),
      style_name: text(raw?.style_name || raw?.styleName || raw?.variant_name || raw?.variantName || raw?.style, fallback.name),
      style_label: text(raw?.style_label || raw?.styleLabel || raw?.narrative_style || raw?.narrativeStyle, fallback.code === "compliance" ? "合规清晰" : fallback.code === "strategy" ? "战略关联" : "实务落地"),
      style_code: text(raw?.style_code || raw?.styleCode || raw?.variant_code || raw?.variantCode, fallback.code),
      item_count: raw?.item_count ?? raw?.itemCount ?? raw?.disclosure_item_count ?? TEMPLATE_ITEM_COUNT,
      description: text(raw?.description || raw?.narrative_description || raw?.narrativeDescription, fallback.description),
      source_summary: text(raw?.source_summary || raw?.sourceSummary || raw?.source_note || raw?.sourceNote || raw?.source_fact_policy, "企业资料、适用标准及人工审核记录；具体来源以披露项回链为准。"),
      source_pdf_sha256: text(raw?.source_pdf_sha256 || raw?.sourcePdfSha256 || "", ""),
      initialized_items: raw?.initialized_items ?? raw?.initializedItems ?? 0,
      prepared_items: raw?.prepared_items ?? raw?.preparedItems ?? raw?.draft_ready_items ?? 0,
      human_decided_items: raw?.human_decided_items ?? raw?.humanDecidedItems ?? raw?.review_decided_items ?? raw?.reviewDecidedItems ?? 0,
      review_decided_items: raw?.review_decided_items ?? raw?.reviewDecidedItems ?? 0,
      final_ready_items: raw?.final_ready_items ?? raw?.finalReadyItems ?? 0,
      rejected_items: raw?.rejected_items ?? raw?.rejectedItems ?? 0,
      needs_revision_items: raw?.needs_revision_items ?? raw?.needsRevisionItems ?? 0,
      pending_items: raw?.pending_items ?? raw?.pendingItems ?? 0,
      standard_confirmed_items: raw?.standard_confirmed_items ?? raw?.standardConfirmedItems ?? 0,
      all_standard_items_confirmed: Boolean(raw?.all_standard_items_confirmed ?? raw?.allStandardItemsConfirmed),
      review_complete: Boolean(raw?.review_complete ?? raw?.reviewComplete),
      completion_status: text(raw?.completion_status || raw?.completionStatus, "in_progress"),
      completion_label: text(raw?.completion_label || raw?.completionLabel, "审批中"),
      counts: raw?.counts || raw?.summary || {},
    };
  }

  function currentDataCompany() {
    const payload = state.data?.data || state.data || {};
    if (Array.isArray(payload)) return companyFromPage();
    return payload.company_name || payload.companyName || payload.company?.legal_name || companyFromPage();
  }

  function normalizedReports() {
    const received = currentDataReports();
    if (!received.length) return VARIANTS.map((variant, index) => variantFor(variant, index));
    const byCode = new Map(received.map(item => [String(item.style_code || item.styleCode || item.variant_code || item.variantCode || ""), item]));
    return VARIANTS.map((variant, index) => variantFor(byCode.get(variant.code) || received[index] || variant, index));
  }

  function valueFromCounts(report, keys) {
    const sources = [report.counts, report, report.progress, report.summary].filter(Boolean);
    for (const source of sources) {
      for (const key of keys) {
        if (source[key] !== undefined && source[key] !== null && source[key] !== "") return source[key];
      }
    }
    return null;
  }

  function progressStats(report) {
    return [
      ["已备正文", valueFromCounts(report, ["prepared_items", "preparedItems", "draft_ready_items", "filled", "filled_count", "filled_items", "completed", "completed_count"])],
      ["待审", valueFromCounts(report, ["pending_review", "pending_review_count", "pending_review_items", "pending", "pending_count"])],
      ["最终可发布", valueFromCounts(report, ["final_ready_items", "final_ready", "approved", "approved_count", "approved_items", "verified", "verified_count"])],
      ["拒绝待修改", valueFromCounts(report, ["needs_revision_items", "needs_revision", "needs_revision_count", "rejected_items", "rejected", "rejected_count"])],
    ];
  }

  function currentDataSummary() {
    const payload = state.data?.data || state.data || {};
    return payload && !Array.isArray(payload) && payload.summary ? payload.summary : null;
  }

  function currentDataPayload() {
    return state.data?.data || state.data || {};
  }

  function currentDataScope() {
    return currentDataPayload().scope_confirmation || {
      decision_status: "pending",
      listed_status: "unknown",
      central_enterprise_status: "unknown",
      state_owned_status: "unknown",
      ifrs_s1_adoption_status: "unknown",
      ifrs_s2_adoption_status: "unknown",
      gri_adoption_status: "unknown",
      sasb_adoption_status: "unknown",
      tcfd_usage_status: "unknown",
      report_purpose: "internal_training_review",
      decision_reason: "",
    };
  }

  function scopeStatusLabel(scope) {
    return scope?.decision_status === "confirmed" ? "已确认" : "待确认";
  }

  function scopeFieldValue(scope, key) {
    return scope?.[key] ?? scope?.[key.replace(/_([a-z])/g, (_, char) => char.toUpperCase())] ?? "";
  }

  function appendScopeField(parent, scope, [key, label, kind]) {
    const wrapper = createElement("label", "cji-index-scope-field");
    wrapper.append(createElement("span", "cji-index-scope-label", label));
    if (kind === "input") {
      const input = createElement("input");
      input.type = "text";
      input.value = String(scopeFieldValue(scope, key) || "");
      input.placeholder = "没有则留空";
      input.dataset.cjiScopeField = key;
      wrapper.append(input);
    } else {
      const select = createElement("select");
      select.dataset.cjiScopeField = key;
      const options = kind === "purpose"
        ? [["internal_training_review", "内部训练审核"], ["external_disclosure", "对外披露"], ["listed_company_disclosure", "上市公司披露"], ["other", "其他"]]
        : SCOPE_STATUS_OPTIONS;
      for (const [value, textValue] of options) {
        const option = createElement("option", "", textValue);
        option.value = value;
        option.selected = String(scopeFieldValue(scope, key) || options[0][0]) === value;
        select.append(option);
      }
      wrapper.append(select);
    }
    parent.append(wrapper);
  }

  function buildScopeSection(scope) {
    const section = createElement("section", "cji-index-scope");
    const header = createElement("div", "cji-index-scope-head");
    const heading = createElement("div", "");
    heading.append(createElement("h3", "", "企业范围与采用框架"));
    heading.append(createElement("p", "", "先确认企业属性、报告用途和采用框架，正式导出才会放行。"));
    header.append(heading);
    const stateText = createElement("span", `cji-index-scope-status ${scopeStatusLabel(scope) === "已确认" ? "confirmed" : "pending"}`, scopeStatusLabel(scope));
    stateText.setAttribute("role", "status");
    header.append(stateText);
    section.append(header);

    const actions = createElement("div", "cji-index-scope-actions");
    const toggle = createElement("button", "cji-index-button primary", state.scopeEditing ? "收起范围确认" : "确认范围");
    toggle.type = "button";
    toggle.dataset.cjiAction = "open-scope-confirmation";
    actions.append(toggle);
    section.append(actions);

    if (state.scopeEditing) {
      const editor = createElement("div", "cji-index-scope-editor");
      editor.setAttribute("aria-label", "企业范围确认表");
      const grid = createElement("div", "cji-index-scope-grid");
      for (const field of SCOPE_FIELDS) appendScopeField(grid, scope, field);
      editor.append(grid);
      const reasonLabel = createElement("label", "cji-index-scope-reason");
      reasonLabel.append(createElement("span", "cji-index-scope-label", "确认说明"));
      const reason = createElement("textarea");
      reason.rows = 3;
      reason.placeholder = "请填写核对企业属性、报告用途和采用框架的说明。确认范围时必填。";
      reason.value = String(scopeFieldValue(scope, "decision_reason") || "");
      reason.dataset.cjiScopeField = "decision_reason";
      reasonLabel.append(reason);
      editor.append(reasonLabel);
      const editorActions = createElement("div", "cji-index-scope-editor-actions");
      const pending = createElement("button", "cji-index-button", "保存待确认");
      pending.type = "button";
      pending.dataset.cjiAction = "save-scope-pending";
      pending.disabled = state.scopeSaving;
      editorActions.append(pending);
      const confirm = createElement("button", "cji-index-button primary", state.scopeSaving ? "保存中…" : "确认并保存范围");
      confirm.type = "button";
      confirm.dataset.cjiAction = "save-scope-confirmed";
      confirm.disabled = state.scopeSaving;
      editorActions.append(confirm);
      editor.append(editorActions);
      section.append(editor);
    }
    return section;
  }

  function buildSummary(summary) {
    const section = createElement("section", "cji-index-summary");
    section.append(createElement("h3", "", "总体审批进度"));
    const facts = createElement("div", "cji-index-summary-facts");
    const total = Number(summary.total_disclosure_items || TEMPLATE_ITEM_COUNT * VARIANTS.length);
    const values = [
      ["已决定", `${numberOrDash(summary.human_decided_items ?? summary.review_decided_items)}/${total}`],
      ["最终可发布", `${numberOrDash(summary.final_ready_items)}/${total}`],
      ["拒绝待修改", numberOrDash(summary.needs_revision_items ?? summary.rejected_items)],
      ["待审", numberOrDash(summary.pending_items ?? summary.pending_review_items)],
    ];
    for (const [label, value] of values) {
      const fact = createElement("div", "cji-index-summary-fact");
      fact.append(createElement("b", "", value));
      fact.append(createElement("span", "", label));
      facts.append(fact);
    }
    section.append(facts);
    return section;
  }

  function addButton(parent, label, action, variant, report) {
    const button = createElement("button", `cji-index-button ${variant || ""}`.trim(), label);
    button.type = "button";
    button.dataset.cjiAction = action;
    button.dataset.cjiReportId = String(report.report_id || "");
    button.dataset.cjiStyleCode = String(report.style_code || "");
    parent.append(button);
    return button;
  }

  function buildCard(report, index) {
    const card = createElement("article", "cji-index-card");
    card.dataset.cjiReportCard = report.style_code || String(index);
    const head = createElement("div", "cji-index-card-head");
    const title = createElement("div", "cji-index-card-title");
    title.append(createElement("span", "cji-index-card-kicker", `报告 ${index + 1}`));
    title.append(createElement("h3", "", report.style_name));
    title.append(createElement("span", "cji-index-card-style", `表达风格：${report.style_label}`));
    head.append(title);
    const stateText = report.report_id ? report.completion_label : "待建立";
    head.append(createElement("span", `cji-index-card-state ${report.review_complete ? "ready" : "pending"}`, stateText));
    card.append(head);

    card.append(createElement("p", "cji-index-company", report.company_name));
    card.append(createElement("p", "cji-index-description", report.description || "同一企业、同一披露项与同一事实口径，仅调整叙事重点。"));
    const decided = Number(report.review_decided_items || valueFromCounts(report, ["review_decided_items", "decided_items"]) || 0);
    const prepared = Number(valueFromCounts(report, ["prepared_items", "preparedItems", "draft_ready_items", "filled_items"]) || 0);
    card.append(createElement("p", "cji-index-review-progress", `已备正文：${prepared}/${numberOrDash(report.item_count)} 项 · 人工审批：${decided}/${numberOrDash(report.item_count)} 项`));

    const facts = createElement("div", "cji-index-facts");
    const itemFact = createElement("div", "cji-index-fact cji-index-fact-wide");
    itemFact.append(createElement("b", "", numberOrDash(report.item_count)));
    itemFact.append(createElement("span", "", "披露项"));
    facts.append(itemFact);
    for (const [label, value] of progressStats(report)) {
      const fact = createElement("div", "cji-index-fact");
      fact.append(createElement("b", "", numberOrDash(value)));
      fact.append(createElement("span", "", label));
      facts.append(fact);
    }
    card.append(facts);

    const actions = createElement("div", "cji-index-actions");
    addButton(actions, "开始审批", "open-review", "primary", report);
    addButton(actions, "查看训练记录", "open-training-records", "quiet", report);
    card.append(actions);
    return card;
  }

  function renderPanel() {
    if (!state.panel) return;
    const body = state.panel.querySelector("[data-cji-index-body]");
    if (!body) return;
    body.replaceChildren();
    if (state.loading) {
      const loading = createElement("div", "cji-index-loading", "正在读取三份报告的填报与审批进度…");
      loading.setAttribute("role", "status");
      body.append(loading);
      return;
    }
    const reports = normalizedReports();
    const message = createElement("div", `cji-index-notice ${state.data ? "" : "degraded"}`.trim());
    message.append(createElement("b", "", state.data ? "三份 ESG 报告正文已准备" : "训练索引暂不可用，现有填报不受影响"));
    message.append(createElement("span", "", state.data ? "三份报告共用同一套 ESG 披露要求和数据口径，只调整表达风格；现在可以直接逐项审批。" : "当前先展示报告结构；接口恢复后可刷新真实进度。"));
    body.append(message);
    if (state.data) body.append(buildScopeSection(currentDataScope()));
    const summary = currentDataSummary();
    if (summary) body.append(buildSummary(summary));
    if (reports.some(report => !report.report_id)) {
      const setup = createElement("div", "cji-index-setup");
      setup.append(createElement("div", "cji-index-setup-copy", "当前报告族尚未建立。点击后将一次准备三份独立 ESG 报告正文，每份包含 192 个披露项；之后可直接逐项审批。"));
      const initialize = createElement("button", "cji-index-button primary", "准备三份报告正文");
      initialize.type = "button";
      initialize.dataset.cjiAction = "initialize-reports";
      setup.append(initialize);
      body.append(setup);
    }
    const grid = createElement("div", "cji-index-grid");
    reports.forEach((report, index) => grid.append(buildCard(report, index)));
    body.append(grid);
  }

  function closePanel() {
    if (!state.panel) return;
    state.open = false;
    state.panel.classList.remove("open");
    state.panel.setAttribute("aria-hidden", "true");
  }

  function createPanel() {
    if (state.panel) return state.panel;
    const mask = createElement("div", "cji-index-mask");
    mask.dataset.cjiIndexPanel = "1";
    mask.setAttribute("aria-hidden", "true");
    const dialog = createElement("section", "cji-index-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "cji-index-title");
    const header = createElement("header", "cji-index-header");
    const heading = createElement("div", "");
    heading.append(createElement("span", "cji-index-eyebrow", "HUMAN REVIEW"));
    const title = createElement("h2", "", "训练审批");
    title.id = "cji-index-title";
    heading.append(title);
    heading.append(createElement("p", "", "三份独立报告，共用同一企业事实与披露项。"));
    header.append(heading);
    const close = createElement("button", "cji-index-close", "关闭");
    close.type = "button";
    close.dataset.cjiAction = "close-index";
    header.append(close);
    dialog.append(header);
    const body = createElement("div", "cji-index-body");
    body.dataset.cjiIndexBody = "1";
    dialog.append(body);
    const footer = createElement("footer", "cji-index-footer");
    footer.append(createElement("span", "", "最终发布前需人工确认 · 训练只收录已审批记录"));
    const refresh = createElement("button", "cji-index-refresh", "刷新进度");
    refresh.type = "button";
    refresh.dataset.cjiAction = "refresh-index";
    footer.append(refresh);
    dialog.append(footer);
    mask.append(dialog);
    document.body.append(mask);
    state.panel = mask;
    mask.addEventListener("click", event => { if (event.target === mask) closePanel(); });
    return mask;
  }

  async function refresh() {
    const company = companyFromPage();
    state.lastCompany = company;
    state.loading = true;
    renderPanel();
    const query = new URLSearchParams({ companyName: company });
    try {
      state.data = await requestJSON(`/api/filing/reports/training-index?${query.toString()}`);
    } catch (error) {
      state.data = null;
    } finally {
      state.loading = false;
      renderPanel();
    }
    return state.data;
  }

  async function initializeReports() {
    const button = state.panel?.querySelector('[data-cji-action="initialize-reports"]');
    if (button) { button.disabled = true; button.textContent = "正在准备…"; }
    try {
      await requestJSON("/api/filing/reports/training-index/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
        body: JSON.stringify({ companyName: COMPANY_NAME, reportYear: "2026", reportPeriod: "年度" }),
      });
      notify("三份独立 ESG 报告正文已准备，每份包含 192 个披露项，可直接进入审批。", "success");
      await refresh();
      dispatch("chengjian:report-training-index-refresh", { companyName: COMPANY_NAME });
    } catch (error) {
      notify(error.message || "报告正文准备失败", "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = "准备三份报告正文"; }
    }
  }

  async function openTrainingRecords(reportId, styleCode) {
    if (!reportId) return notify("请先建立该风格报告。", "info");
    try {
      const body = await requestJSON(`/api/filing/reports/${encodeURIComponent(reportId)}/training-candidates`);
      const payload = body?.data || body || {};
      const total = Number(payload.total || payload.candidates?.length || 0);
      const positive = Number(payload.positive_sft_count || 0);
      const negative = Number(payload.negative_candidate_count || 0);
      notify(`${styleCode || "本报告"}：已沉淀 ${total} 条审批训练记录，其中正向 ${positive} 条、负向/适用性 ${negative} 条；仍需训练管理员复核。`, "info");
    } catch (error) { notify(error.message || "训练记录暂不可用", "error"); }
  }

  async function openPanel() {
    createPanel();
    state.open = true;
    state.panel.classList.add("open");
    state.panel.setAttribute("aria-hidden", "false");
    await refresh();
    state.panel.querySelector("[data-cji-action=refresh-index]")?.focus();
  }

  async function openScopeEditor() {
    state.scopeEditing = true;
    renderPanel();
    const payload = currentDataPayload();
    const familyId = payload.report_family_id || payload.reportFamilyId || "";
    try {
      const query = familyId ? `?reportFamilyId=${encodeURIComponent(familyId)}` : "";
      const body = await requestJSON(`/api/filing/reports/training-index/scope-confirmation${query}`);
      const data = body?.data || body || {};
      if (data.scope_confirmation) payload.scope_confirmation = data.scope_confirmation;
    } catch (error) {
      notify(error.message || "范围确认暂不可用", "error");
    } finally {
      renderPanel();
      state.panel?.querySelector('[data-cji-scope-field="listed_status"]')?.focus();
    }
  }

  function readScopeForm() {
    const payload = currentDataPayload();
    const body = { reportFamilyId: payload.report_family_id || payload.reportFamilyId || "" };
    for (const [key] of SCOPE_FIELDS) {
      const field = state.panel?.querySelector(`[data-cji-scope-field="${key}"]`);
      if (field) body[key] = field.value;
    }
    const reason = state.panel?.querySelector('[data-cji-scope-field="decision_reason"]');
    body.decision_reason = reason?.value?.trim() || "";
    return body;
  }

  async function saveScopeConfirmation(confirmed) {
    if (state.scopeSaving) return;
    const body = readScopeForm();
    body.decision_status = confirmed ? "confirmed" : "pending";
    state.scopeSaving = true;
    renderPanel();
    try {
      const response = await requestJSON("/api/filing/reports/training-index/scope-confirmation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = currentDataPayload();
      const data = response?.data || response || {};
      if (data.scope_confirmation) payload.scope_confirmation = data.scope_confirmation;
      state.scopeEditing = false;
      notify(confirmed ? "企业范围已确认，下一步可进行逐项标准和报告审批。" : "已保存范围草稿，仍需确认后才能正式导出。", confirmed ? "success" : "info");
      dispatch("chengjian:report-training-index-refresh", { scopeConfirmation: payload.scope_confirmation });
    } catch (error) {
      notify(error.message || "范围确认保存失败", "error");
    } finally {
      state.scopeSaving = false;
      renderPanel();
    }
  }

  function ensureEntry() {
    const host = document.querySelector(".top-actions") || document.querySelector(".top");
    if (!host || document.querySelector("[data-cji-action=open-index]")) return;
    const button = createElement("button", "btn primary cji-index-entry", "训练审批");
    button.type = "button";
    button.dataset.cjiAction = "open-index";
    button.title = "打开三份报告的人工训练审批";
    host.append(button);
    state.mounted = true;
  }

  function notify(message, type = "info") {
    if (typeof window.chengjianToast === "function") return window.chengjianToast(message, type);
    const node = createElement("div", `cji-index-toast ${type}`, message);
    node.setAttribute("role", "status");
    document.body.append(node);
    setTimeout(() => node.remove(), type === "error" ? 5200 : 2800);
  }

  function handleAction(event) {
    const target = event.target.closest("[data-cji-action]");
    if (!target) return;
    const action = target.dataset.cjiAction;
    if (action === "open-index") { event.preventDefault(); openPanel().catch(() => {}); return; }
    if (action === "close-index") { event.preventDefault(); closePanel(); return; }
    if (action === "refresh-index") { event.preventDefault(); refresh().catch(() => {}); return; }
    if (action === "initialize-reports") { event.preventDefault(); initializeReports().catch(() => {}); return; }
    if (action === "open-scope-confirmation") { event.preventDefault(); if (state.scopeEditing) { state.scopeEditing = false; renderPanel(); } else openScopeEditor().catch(() => {}); return; }
    if (action === "save-scope-pending") { event.preventDefault(); saveScopeConfirmation(false).catch(() => {}); return; }
    if (action === "save-scope-confirmed") { event.preventDefault(); saveScopeConfirmation(true).catch(() => {}); return; }
    if (action === "open-review") {
      event.preventDefault();
      const detail = { reportId: target.dataset.cjiReportId, styleCode: target.dataset.cjiStyleCode };
      closePanel();
      dispatch("chengjian:open-review-workbench", detail);
      return;
    }
    if (action === "open-training-records") {
      event.preventDefault();
      dispatch("chengjian:open-training-records", { reportId: target.dataset.cjiReportId, styleCode: target.dataset.cjiStyleCode });
      openTrainingRecords(target.dataset.cjiReportId, target.dataset.cjiStyleCode).catch(() => {});
    }
  }

  function handleKeydown(event) {
    if (event.key === "Escape" && state.open) closePanel();
  }

  function mount() {
    ensureEntry();
    createPanel();
    if (!state.bound) {
      state.bound = true;
      document.addEventListener("click", handleAction);
      document.addEventListener("keydown", handleKeydown);
      window.addEventListener("chengjian:ready", ensureEntry);
      window.addEventListener("chengjian:report-training-index-refresh", () => { ensureEntry(); if (state.open) refresh().catch(() => {}); });
      window.addEventListener("chengjian:report-training-index-request", () => openPanel().catch(() => {}));
      const app = document.querySelector("#app");
      if (app && window.MutationObserver) {
        const observer = new MutationObserver(() => requestAnimationFrame(ensureEntry));
        observer.observe(app, { childList: true, subtree: true });
        state.observer = observer;
      }
    }
    return window[NS];
  }

  window[NS] = { mount, open: openPanel, close: closePanel, refresh, escapeHtml };
  window.ChengjianEscapeHtml = window.ChengjianEscapeHtml || escapeHtml;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
