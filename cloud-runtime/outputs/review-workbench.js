(() => {
  "use strict";

  const NS = "ChengjianReviewWorkbench";
  const state = {
    bound: false,
    open: false,
    loading: false,
    reportId: "",
    styleCode: "",
    report: null,
    items: [],
    summary: null,
    index: 0,
    pendingDecision: "",
    standardDetail: null,
    standardLoading: false,
    standardOpen: false,
    panel: null,
    error: "",
  };

  const STATUS_LABELS = Object.freeze({
    draft: "需修改",
    pending_review: "待审",
    verified: "已核验",
    approved: "已批准",
    not_applicable: "不适用",
  });
  const REJECT_REASON_PRESETS = Object.freeze([
    "内容与企业实际不符",
    "缺少关键数据或统计口径",
    "表述不够完整，需要补充",
    "内容过于笼统，需要重写",
    "需要核对报告期或适用范围",
  ]);
  const NOT_APPLICABLE_REASON_PRESETS = Object.freeze([
    "本公司不涉及该项业务",
    "报告期内未发生相关事项",
    "该披露项不适用于本企业",
  ]);
  const SOURCE_LABELS = Object.freeze({
    C: "企业资料",
    P: "同行业报告",
    A: "相近行业参考",
    S: "标准/条款",
    M: "模板建议",
  });
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);
  const text = (value, fallback = "—") => {
    const result = String(value ?? "").trim();
    return result || fallback;
  };
  const token = () => sessionStorage.getItem("chengjian_token") || "";
  const operator = () => localStorage.getItem("chengjian_operator") || localStorage.getItem("chengjian_username") || "人工审核";
  const dispatch = (name, detail = {}) => window.dispatchEvent(new CustomEvent(name, { detail }));

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  async function requestJSON(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers: {
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
          ...(options.headers || {}),
        },
      });
    } catch (error) {
      throw new Error("审批服务暂不可用");
    }
    const body = await response.json().catch(() => ({ ok: false }));
    if (!response.ok || body.ok === false) {
      const error = new Error(body.error || "审批服务暂不可用");
      error.data = body.data;
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function reportFromResponse(body) {
    const payload = body?.data || body || {};
    return payload.report || {};
  }

  function summaryFor(items) {
    const byStatus = { draft: 0, pending_review: 0, verified: 0, approved: 0, not_applicable: 0 };
    items.forEach(item => { if (Object.hasOwn(byStatus, item.review_status)) byStatus[item.review_status] += 1; });
    return { total: items.length, by_status: byStatus };
  }

  async function loadQueue(reportId) {
    const body = await requestJSON(`/api/filing/reports/${encodeURIComponent(reportId)}/review-queue`);
    const payload = body?.data || body || {};
    const items = Array.isArray(payload.items) ? payload.items : [];
    return { report: payload.report || {}, summary: payload.summary || summaryFor(items), items };
  }

  function createPanel() {
    if (state.panel) return state.panel;
    const mask = node("div", "cji-review-mask");
    mask.dataset.cjiReviewPanel = "1";
    mask.setAttribute("aria-hidden", "true");
    const dialog = node("section", "cji-review-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "cji-review-title");
    const header = node("header", "cji-review-header");
    const heading = node("div", "");
    heading.append(node("span", "cji-review-eyebrow", "ITEM REVIEW WORKBENCH"));
    const title = node("h2", "", "审批工作台");
    title.id = "cji-review-title";
    heading.append(title);
    heading.append(node("p", "cji-review-report-label", ""));
    header.append(heading);
    const close = node("button", "cji-review-close", "关闭");
    close.type = "button";
    close.dataset.cjiReviewAction = "close";
    header.append(close);
    dialog.append(header);
    const status = node("div", "cji-review-status");
    status.dataset.cjiReviewStatus = "1";
    status.setAttribute("role", "status");
    dialog.append(status);
    const body = node("div", "cji-review-body");
    body.dataset.cjiReviewBody = "1";
    dialog.append(body);
    const footer = node("footer", "cji-review-footer");
    footer.append(node("span", "", "最终发布前需人工确认 · 训练只收录已审批记录"));
    const retry = node("button", "cji-review-retry", "重新读取");
    retry.type = "button";
    retry.dataset.cjiReviewAction = "retry";
    footer.append(retry);
    dialog.append(footer);
    mask.append(dialog);
    document.body.append(mask);
    mask.addEventListener("click", event => { if (event.target === mask) close(); });
    state.panel = mask;
    return mask;
  }

  function close() {
    if (!state.panel) return;
    state.open = false;
    state.pendingDecision = "";
    state.panel.classList.remove("open");
    state.panel.setAttribute("aria-hidden", "true");
  }

  function statusClass(status) {
    return String(status || "draft").replace(/[^a-z_]/g, "");
  }

  function statusText(status) {
    return STATUS_LABELS[status] || text(status, "待确认");
  }

  function addDecisionButton(parent, label, target, className, disabled = false) {
    const button = node("button", `cji-review-action ${className || ""}`.trim(), label);
    button.type = "button";
    button.dataset.cjiReviewAction = "decision";
    button.dataset.cjiReviewTarget = target;
    button.disabled = disabled;
    parent.append(button);
    return button;
  }

  function renderSummary(status) {
    const summary = state.summary || summaryFor(state.items);
    const byStatus = summary.by_status || summary.byStatus || {};
    const wrapper = node("div", "cji-review-summary");
    [["total", "事项"], ["pending_review", "待审"], ["verified", "已核验"], ["approved", "已批准"], ["draft", "需修改"], ["not_applicable", "不适用"]].forEach(([key, label]) => {
      const value = key === "total" ? summary.total : byStatus[key];
      const card = node("div", "cji-review-summary-item");
      card.append(node("b", "", Number.isFinite(Number(value)) ? String(Number(value)) : "—"));
      card.append(node("span", "", label));
      wrapper.append(card);
    });
    status.append(wrapper);
  }

  function renderEmpty(body) {
    const empty = node("div", "cji-review-empty");
    empty.append(node("h3", "", state.error ? "暂时无法读取审批事项" : "当前没有可展示的披露项"));
    empty.append(node("p", "", state.error || "请先建立报告并保存披露正文；读取后可逐项完成人工审批。"));
    body.append(empty);
  }

  function renderLoading(body, status) {
    status.append(node("span", "cji-review-loading-label", "正在读取审批事项…"));
    body.append(node("div", "cji-review-loading", "请稍候，审批内容正在快速加载。"));
  }

  function renderSourceSummary(body, item) {
    const payload = item?.source_notes || item?.sourceNotes || {};
    const codes = Array.isArray(payload.source_codes || payload.sourceCodes)
      ? [...new Set((payload.source_codes || payload.sourceCodes).map(value => String(value || "").trim().toUpperCase()).filter(Boolean))]
      : [];
    const citations = Array.isArray(payload.citations) ? payload.citations.filter(Boolean) : [];
    const section = node("section", "cji-review-source-card");
    section.append(node("h4", "", "本项依据"));
    section.append(node("p", "cji-review-source-summary", codes.length
      ? codes.map(code => SOURCE_LABELS[code] || code).join(" · ")
      : "当前暂无已回链来源；生成后会显示企业资料页码、同行报告页码或标准条款。"));
    if (!citations.length) return body.append(section);
    const list = node("ul", "cji-review-source-list");
    citations.slice(0, 4).forEach(citation => {
      const parts = [
        citation.label,
        citation.page ? `第${citation.page}页` : "",
        citation.clause_id,
        citation.locator,
      ].map(value => String(value || "").trim()).filter(Boolean);
      const row = node("li", "");
      row.append(node("span", "", parts.join(" · ") || "已记录来源，定位待补充"));
      row.append(node("small", "", citation.status === "verified" ? "已核验" : "待核实"));
      list.append(row);
    });
    if (citations.length > 4) list.append(node("li", "cji-review-more", `还有 ${citations.length - 4} 条来源，进入填报可查看完整回链。`));
    section.append(list);
    body.append(section);
  }

  const APPLICABILITY_LABELS = Object.freeze({ mandatory: "强制适用", conditional: "条件适用", reference: "参考适用", not_applicable: "不适用" });
  function renderStandardApplicability(body, item) {
    const summary = item?.standard_applicability || {};
    const section = node("section", "cji-review-standard-card");
    section.append(node("h4", "", "标准适用性"));
    const total = Number(summary.total_items || 0);
    const confirmed = Number(summary.confirmed_items || 0);
    const pending = Number(summary.pending_items || 0);
    const missing = Number(summary.missing_mapping_items || 0);
    section.append(node("p", "cji-review-standard-summary", total
      ? `已确认 ${confirmed} 项 · 待确认 ${pending} 项${missing ? ` · 缺少逐项映射 ${missing} 项` : ""}`
      : "标准适用性尚未初始化，请打开确认面板。"));
    section.append(node("p", "cji-review-standard-note", "系统只提供建议；标准来源、适用性分类和判断理由必须由人工确认。"));
    const open = node("button", "cji-review-secondary cji-review-standard-open", state.standardLoading ? "正在读取…" : state.standardOpen ? "收起标准确认" : "打开标准确认");
    open.type = "button";
    open.disabled = state.standardLoading;
    open.dataset.cjiReviewAction = state.standardOpen ? "close-standard" : "open-standard";
    section.append(open);
    if (state.standardOpen && state.standardDetail?.item?.item_id === String(item.item_id)) renderStandardDetail(section, state.standardDetail);
    body.append(section);
  }

  function renderStandardDetail(parent, detail) {
    const panel = node("div", "cji-review-standard-detail");
    panel.append(node("p", "cji-review-standard-detail-help", "请逐项选择最终分类并填写判断理由。没有具体条款映射的项目，只能确认“不适用”，否则请先补充标准映射。"));
    (detail.standards || []).forEach((standard, index) => {
      const row = node("div", "cji-review-standard-row");
      row.dataset.standardId = String(standard.standard_id || "");
      const name = node("div", "cji-review-standard-name", standard.standard_name || "未匹配到具体标准条款");
      const meta = [standard.clause_id ? `条款 ${standard.clause_id}` : "", standard.source_locator || "", standard.applicability_condition || ""].filter(Boolean).join(" · ");
      name.append(node("small", "", meta || "需补充逐项标准依据"));
      row.append(name);
      const controls = node("div", "cji-review-standard-controls");
      const select = document.createElement("select");
      select.className = "cji-review-standard-class";
      select.dataset.standardId = String(standard.standard_id || "");
      select.setAttribute("aria-label", `第${index + 1}项标准适用性分类`);
      const choices = standard.mapping_status === "missing_mapping" ? [["", "请选择确认结果"], ["not_applicable", "不适用"]] : [["", "请选择确认结果"], ...Object.entries(APPLICABILITY_LABELS)];
      choices.forEach(([value, label]) => { const option = document.createElement("option"); option.value = value; option.textContent = label; select.append(option); });
      select.value = standard.applicability_class || "";
      controls.append(select);
      const reason = document.createElement("textarea");
      reason.className = "cji-review-standard-reason";
      reason.dataset.standardId = String(standard.standard_id || "");
      reason.rows = 2;
      reason.maxLength = 2000;
      reason.placeholder = "确认理由（必填）";
      reason.value = standard.decision_reason || "";
      reason.setAttribute("aria-label", `第${index + 1}项标准适用性判断理由`);
      controls.append(reason);
      row.append(controls);
      panel.append(row);
    });
    const actions = node("div", "cji-review-standard-actions");
    const save = node("button", "cji-review-action approve", "确认并保存标准适用性");
    save.type = "button";
    save.dataset.cjiReviewAction = "save-standard";
    actions.append(save);
    panel.append(actions);
    parent.append(panel);
  }

  function dataStatusClass(value) {
    const status = String(value || "");
    if (status.includes("已核验")) return "verified";
    if (status.includes("参考")) return "reference";
    if (status.includes("未取得") || status.includes("不得直接")) return "missing";
    return "pending";
  }

  function renderDataTable(parent, payload) {
    if (!payload?.is_data_table) return;
    const section = node("section", "cji-review-data-card");
    const header = node("div", "cji-review-data-header");
    const title = node("div", "");
    title.append(node("h4", "", payload.label || "统计表（审批用）"));
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    title.append(node("p", "cji-review-data-summary", `共 ${rows.length} 行 · ${text(payload.reporting_period, "报告期待确认")}`));
    header.append(title);
    section.append(header);
    section.append(node("p", "cji-review-data-notice", payload.notice || "请将表内数值、单位、报告期和企业底稿逐行核对，正文引用回到同一行数据。"));

    const scroll = node("div", "cji-review-data-scroll");
    const table = document.createElement("table");
    table.className = "cji-review-data-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const hiddenColumns = new Set(["data_status", "basis"]);
    const rawColumns = Array.isArray(payload.columns) && payload.columns.length ? payload.columns : [
      { key: "metric", label: "指标" }, { key: "company_value", label: "数值" }, { key: "unit", label: "单位" },
      { key: "period", label: "报告期" },
    ];
    const visibleColumns = rawColumns.filter(column => !hiddenColumns.has(column.key));
    visibleColumns.forEach(column => headRow.append(node("th", "", column.key === "company_value" ? "数值" : column.label || column.key)));
    thead.append(headRow);
    table.append(thead);
    const tbody = document.createElement("tbody");
      rows.forEach(row => {
        const tr = document.createElement("tr");
        visibleColumns.forEach(column => {
        const rawValue = text(row?.[column.key]);
        const displayValue = column.key === "company_value" ? rawValue.replace(/^参考[：:]\s*/u, "") : rawValue;
        const cell = node("td", "", displayValue);
        tr.append(cell);
      });
      tbody.append(tr);
    });
    table.append(tbody);
    scroll.append(table);
    section.append(scroll);
    section.append(node("p", "cji-review-data-help", payload.reference_note || "依据与复核线索已记录在本项审核详情中。"));

    const enterpriseFacts = Array.isArray(payload.enterprise_facts) ? payload.enterprise_facts : [];
    if (enterpriseFacts.length) {
      const factSection = node("div", "cji-review-enterprise-facts");
      factSection.append(node("h5", "", "企业资料中已有的相关事实"));
      factSection.append(node("p", "cji-review-data-help", "这些是资料里明确出现的内容，但不自动替代员工、财务、环境或事件统计指标。"));
      const factTable = document.createElement("table");
      factTable.className = "cji-review-data-table cji-review-fact-table";
      const factHead = document.createElement("tr");
      ["事实", "资料值", "单位", "依据 / 处理方式"].forEach(label => factHead.append(node("th", "", label)));
      const factThead = document.createElement("thead"); factThead.append(factHead); factTable.append(factThead);
      const factBody = document.createElement("tbody");
      enterpriseFacts.forEach(fact => {
        const tr = document.createElement("tr");
        [fact.metric, fact.value, fact.unit, fact.basis].forEach(value => tr.append(node("td", "", text(value))));
        factBody.append(tr);
      });
      factTable.append(factBody); factSection.append(factTable); section.append(factSection);
    }
    parent.append(section);
  }

  function renderReferenceMini(parent, item) {
    const payload = item?.source_notes || item?.sourceNotes || {};
    const approval = item?.statistical_table || item?.approval_data || {};
    const topic = String(item?.l2 || "");
    const parts = [];
    if (payload.enterprise_source || payload.enterpriseSource) parts.push("企业简介");
    if (payload.standard_basis || payload.standardBasis || payload.standard_sources || payload.standardSources) parts.push("适用披露准则");
    if (payload.peer_reference_scope || payload.industry_data_reference || payload.industryDataReference || approval?.peer_reference) parts.push("相近行业公开数据（仅作口径参考）");
    if (/培训|人才发展|员工发展/u.test(topic)) parts.push("GRI 404");
    if (/气候|温室气体|碳排放/u.test(topic)) parts.push("IFRS S1/S2、TCFD");
    if (/数据安全|隐私|产品和服务|供应链/u.test(topic)) parts.push("SASB相关行业指标");
    const note = node("div", "cji-review-reference-mini");
    note.setAttribute("aria-label", "本项参考依据");
    note.append(node("span", "cji-review-reference-mini-label", "依据"));
    note.append(node("span", "", parts.join("；") || "企业资料与适用披露准则"));
    const locator = payload.enterprise_source_locator || payload.enterpriseSourceLocator || (Array.isArray(payload.standard_sources) ? payload.standard_sources[0] : "");
    if (locator) note.title = `详细出处：${locator}`;
    parent.append(note);
  }

  function renderItem(body) {
    const item = state.items[state.index];
    if (!item) return renderEmpty(body);
    const status = String(item.review_status || item.reviewStatus || "draft");
    const titleRow = node("div", "cji-review-item-title");
    const titleBlock = node("div", "");
    titleBlock.append(node("span", "cji-review-position", `第 ${state.index + 1} / ${state.items.length} 项`));
    titleBlock.append(node("h3", "", text(item.item_title || item.item || item.title, "未命名披露项")));
    titleBlock.append(node("p", "", [item.l1, item.l2].filter(Boolean).map(value => text(value)).join(" / ") || "披露项"));
    titleRow.append(titleBlock);
    titleRow.append(node("span", `cji-review-pill ${statusClass(status)}`, statusText(status)));
    body.append(titleRow);

    renderDataTable(body, item.statistical_table || item.approval_data);

    const copyGrid = node("div", "cji-review-copy-grid");
    const requirement = node("section", "cji-review-requirement-block");
    requirement.append(node("h4", "", "披露要求"));
    requirement.append(node("p", "cji-review-requirement", item.guidance || "本项暂无披露指引，请根据披露项标题核对内容。"));
    copyGrid.append(requirement);
    const content = node("section", "cji-review-content-block");
    content.append(node("h4", "", "快速填报内容"));
    const contentText = item.content || item.content_text || item.body;
    content.append(node("p", `cji-review-content ${contentText ? "" : "empty"}`.trim(), contentText || "当前没有可审批的正文，请先补充报告内容。"));
    copyGrid.append(content);
    body.append(copyGrid);
    renderReferenceMini(body, item);

    const reason = node("section", "cji-review-reason-panel");
    reason.hidden = !state.pendingDecision;
    reason.dataset.cjiReasonPanel = "1";
    const reasonLabel = state.pendingDecision === "not_applicable" ? "不适用理由" : "需修改理由";
    reason.append(node("label", "", reasonLabel));
    const presets = state.pendingDecision === "not_applicable" ? NOT_APPLICABLE_REASON_PRESETS : REJECT_REASON_PRESETS;
    const presetWrap = node("div", "cji-review-reason-presets");
    presetWrap.append(node("span", "", "快捷理由"));
    presets.forEach(value => {
      const preset = node("button", "cji-review-reason-preset", value);
      preset.type = "button";
      preset.dataset.cjiReviewAction = "reason-preset";
      preset.dataset.reason = value;
      presetWrap.append(preset);
    });
    reason.append(presetWrap);
    const reasonInput = document.createElement("textarea");
    reasonInput.className = "cji-review-reason-input";
    reasonInput.rows = 3;
    reasonInput.maxLength = 2000;
    reasonInput.placeholder = state.pendingDecision === "not_applicable" ? "请说明本披露项为何不适用。" : "请写明需要补充或修改的内容。";
    reasonInput.setAttribute("aria-label", reasonLabel);
    reason.append(reasonInput);
    const reasonActions = node("div", "cji-review-reason-actions");
    const cancel = node("button", "cji-review-secondary", "取消");
    cancel.type = "button";
    cancel.dataset.cjiReviewAction = "cancel-reason";
    reasonActions.append(cancel);
    const submit = node("button", "cji-review-action primary", state.pendingDecision === "not_applicable" ? "确认不适用" : "确认拒绝并退回修改");
    submit.type = "button";
    submit.dataset.cjiReviewAction = "submit-reason";
    reasonActions.append(submit);
    reason.append(reasonActions);
    body.append(reason);

    const actions = node("div", "cji-review-actions");
    const finalStatus = status === "approved" || status === "not_applicable";
    addDecisionButton(actions, "通过", "approved", "approve", finalStatus && status === "approved");
    addDecisionButton(actions, "拒绝", "draft", "reject", status === "draft");
    addDecisionButton(actions, "不适用", "not_applicable", "na", finalStatus);
    if (finalStatus) {
      const withdraw = node("button", "cji-review-action withdraw", "撤回");
      withdraw.type = "button";
      withdraw.dataset.cjiReviewAction = "withdraw";
      withdraw.title = "撤回当前审批决定，保留历史并重新进入待人工审批";
      withdraw.disabled = Boolean(item._busy);
      actions.append(withdraw);
    }
    body.append(actions);

    const navigation = node("div", "cji-review-navigation");
    const previous = node("button", "cji-review-prev", "上一项");
    previous.type = "button";
    previous.dataset.cjiReviewAction = "previous";
    previous.disabled = state.index <= 0;
    previous.title = "返回上一项，不改变当前审批决定";
    navigation.append(previous);
    const next = node("button", "cji-review-next", state.index < state.items.length - 1 ? "下一项" : "已到最后一项");
    next.type = "button";
    next.dataset.cjiReviewAction = "next";
    next.disabled = state.index >= state.items.length - 1;
    navigation.append(next);
    navigation.append(node("span", "", "快捷键：A 通过 · R 拒绝 · N 不适用"));
    body.append(navigation);
  }

  function render() {
    if (!state.panel) return;
    const body = state.panel.querySelector("[data-cji-review-body]");
    const status = state.panel.querySelector("[data-cji-review-status]");
    const reportLabel = state.panel.querySelector(".cji-review-report-label");
    if (!body || !status) return;
    body.replaceChildren();
    status.replaceChildren();
    const company = state.report?.company_name || state.report?.companyName || "当前报告";
    const reportName = state.report?.name || state.report?.report_name || state.report?.style_name || state.styleCode;
    reportLabel.textContent = [company, reportName, "当前仅处理本报告"].filter(Boolean).join(" · ");
    if (state.loading) return renderLoading(body, status);
    if (state.error && !state.items.length) return renderEmpty(body);
    renderSummary(status);
    renderItem(body);
  }

  function showReason(target) {
    state.pendingDecision = target;
    render();
    const input = state.panel?.querySelector(".cji-review-reason-input");
    input?.focus();
  }

  function currentItem() {
    return state.items[state.index] || null;
  }

  async function postStatus(item, to, reason) {
    return requestJSON(`/api/filing/reports/${encodeURIComponent(state.reportId)}/items/${encodeURIComponent(item.item_id)}/review-status`, {
      method: "POST",
      body: JSON.stringify({ to, reason, operator: operator() }),
    });
  }

  async function openStandardApplicability() {
    const item = currentItem();
    if (!item || state.standardLoading) return;
    if (state.standardOpen) { state.standardOpen = false; render(); return; }
    state.standardLoading = true;
    state.standardOpen = true;
    render();
    try {
      const body = await requestJSON(`/api/filing/reports/${encodeURIComponent(state.reportId)}/items/${encodeURIComponent(item.item_id)}/standard-applicability`);
      state.standardDetail = body?.data || {};
      state.error = "";
    } catch (error) {
      state.standardOpen = false;
      state.error = error.message;
      notify(error.message, "error");
    } finally {
      state.standardLoading = false;
      render();
    }
  }

  async function saveStandardApplicability() {
    const item = currentItem();
    if (!item || item._standardBusy) return;
    const rows = [...(state.panel?.querySelectorAll(".cji-review-standard-row") || [])];
    const decisions = rows.map(row => ({
      standardId: row.dataset.standardId || "",
      applicabilityClass: row.querySelector(".cji-review-standard-class")?.value || "",
      decisionStatus: "confirmed",
      reason: row.querySelector(".cji-review-standard-reason")?.value?.trim() || "",
    }));
    if (decisions.some(decision => !decision.applicabilityClass)) return notify("请先为每条标准选择适用性分类。", "error");
    if (decisions.some(decision => !decision.reason)) return notify("每条标准适用性确认都必须填写理由。", "error");
    item._standardBusy = true;
    render();
    try {
      const body = await requestJSON(`/api/filing/reports/${encodeURIComponent(state.reportId)}/items/${encodeURIComponent(item.item_id)}/standard-applicability`, { method: "PUT", body: JSON.stringify({ decisions }) });
      const data = body?.data || {};
      state.standardDetail = { ...state.standardDetail, ...data, item: state.standardDetail?.item || { item_id: item.item_id } };
      item.standard_applicability = data.summary || item.standard_applicability;
      notify("已保存该披露项的标准适用性人工确认。", "success");
      dispatch("chengjian:report-training-index-refresh", { reportId: state.reportId });
    } catch (error) {
      state.error = error.message;
      notify(error.message, "error");
    } finally {
      item._standardBusy = false;
      render();
    }
  }

  async function decision(target, explicitReason = "") {
    const item = currentItem();
    if (!item || item._busy) return;
    const current = String(item.review_status || "draft");
    const reason = String(explicitReason || "").trim();
    if ((target === "draft" || target === "not_applicable") && !reason) {
      showReason(target);
      return;
    }
    if (target === "approved" && current === "approved") return notify("该项已经批准。", "info");
    if (target === "draft" && current === "draft") return notify("该项已处于需修改状态，请在正式填报中修改后重新送审。", "info");
    if (target === "not_applicable" && (current === "approved" || current === "not_applicable")) return notify("该项当前状态不允许再次标记不适用。", "info");
    item._busy = true;
    render();
    try {
      const result = await postStatus(item, target, reason || "人工确认通过：正文、依据与数据已核对。");
      item.review_status = result?.data?.review_status || target;
      item.last_reason = reason || "人工确认通过：正文、依据与数据已核对。";
      state.summary = summaryFor(state.items);
      state.pendingDecision = "";
      state.error = "";
      notify(target === "approved" ? "已记录人工批准。" : target === "draft" ? "已拒绝并退回需修改。" : "已记录为不适用。", "success");
      dispatch("chengjian:review-status-updated", { reportId: state.reportId, itemId: item.item_id, status: item.review_status, reason: item.last_reason });
      dispatch("chengjian:report-training-index-refresh", { reportId: state.reportId });
    } catch (error) {
      state.error = error.message;
      notify(error.message, "error");
    } finally {
      item._busy = false;
      render();
    }
  }

  async function withdrawCurrent() {
    const item = currentItem();
    if (!item || item._busy) return;
    const current = String(item.review_status || "draft");
    if (!["approved", "not_applicable"].includes(current)) {
      return notify("只有已批准或已标记不适用的项目可以撤回。", "info");
    }
    if (!window.confirm("撤回后，本项将回到待人工审批；原审批记录仍会保留。确定撤回吗？")) return;
    item._busy = true;
    render();
    const reason = current === "approved" ? "撤回已批准决定，重新进行人工复核。" : "撤回不适用决定，重新进行人工复核。";
    try {
      const result = await postStatus(item, "pending_review", reason);
      item.review_status = result?.data?.review_status || "pending_review";
      item.last_reason = reason;
      state.summary = summaryFor(state.items);
      state.pendingDecision = "";
      state.error = "";
      notify("已撤回，当前项已回到待人工审批。", "success");
      dispatch("chengjian:review-status-updated", { reportId: state.reportId, itemId: item.item_id, status: item.review_status, reason });
      dispatch("chengjian:report-training-index-refresh", { reportId: state.reportId });
    } catch (error) {
      state.error = error.message;
      notify(error.message, "error");
    } finally {
      item._busy = false;
      render();
    }
  }

  function nextItem() {
    if (state.index >= state.items.length - 1) return notify("已经是最后一项。", "info");
    state.index += 1;
    state.pendingDecision = "";
    state.standardDetail = null;
    state.standardOpen = false;
    render();
    state.panel?.querySelector(".cji-review-next")?.focus();
  }

  function previousItem() {
    if (state.index <= 0) return notify("已经是第一项。", "info");
    state.index -= 1;
    state.pendingDecision = "";
    state.standardDetail = null;
    state.standardOpen = false;
    render();
    state.panel?.querySelector(".cji-review-prev")?.focus();
  }

  async function refresh() {
    if (!state.reportId) return null;
    state.loading = true;
    state.error = "";
    render();
    try {
      const loaded = await loadQueue(state.reportId);
      state.report = loaded.report;
      state.summary = loaded.summary;
      state.items = loaded.items;
      state.index = Math.min(state.index, Math.max(state.items.length - 1, 0));
      return loaded;
    } catch (error) {
      state.error = error.message;
      state.items = [];
      return null;
    } finally {
      state.loading = false;
      render();
    }
  }

  async function open(reportId, styleCode = "") {
    const id = String(reportId || document.querySelector("#reportSelect")?.value || "").trim();
    if (!id) return notify("请先打开一份报告。", "info");
    createPanel();
    state.reportId = id;
    state.styleCode = String(styleCode || "").trim();
    state.open = true;
    state.index = 0;
    state.pendingDecision = "";
    state.standardDetail = null;
    state.standardOpen = false;
    state.panel.classList.add("open");
    state.panel.setAttribute("aria-hidden", "false");
    await refresh();
    state.panel.querySelector(".cji-review-close")?.focus();
    return state.items;
  }

  function notify(message, type = "info") {
    if (typeof window.chengjianToast === "function") return window.chengjianToast(message, type);
    const toast = node("div", `cji-review-toast ${type}`, message);
    toast.setAttribute("role", "status");
    document.body.append(toast);
    setTimeout(() => toast.remove(), type === "error" ? 5200 : 2800);
  }

  function ensureEntry() {
    const host = document.querySelector(".top-actions") || document.querySelector(".top");
    if (!host || document.querySelector("[data-cji-action=open-index]")) return;
    const button = node("button", "btn primary cji-index-entry", "训练审批");
    button.type = "button";
    button.dataset.cjiReviewAction = "open-index-fallback";
    button.dataset.cjiAction = "open-index";
    button.title = "打开三份报告的人工训练审批";
    host.append(button);
  }

  function ensureIndexResource() {
    if (window.ChengjianReportTrainingIndex?.mount) {
      window.ChengjianReportTrainingIndex.mount();
      return;
    }
    if (document.querySelector("[data-cji-index-resource]") || document.querySelector('script[src*="report-training-index.js"]')) return;
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/report-training-index.css";
    stylesheet.dataset.cjiIndexResource = "stylesheet";
    document.head.append(stylesheet);
    const script = document.createElement("script");
    script.src = "/report-training-index.js";
    script.defer = true;
    script.dataset.cjiIndexResource = "script";
    document.head.append(script);
  }

  function handleClick(event) {
    const target = event.target.closest("[data-cji-review-action]");
    if (!target || !state.open && !["open-index-fallback"].includes(target.dataset.cjiReviewAction)) return;
    const action = target.dataset.cjiReviewAction;
    if (action === "open-index-fallback") {
      event.preventDefault();
      dispatch("chengjian:report-training-index-request");
      return;
    }
    if (action === "close") { event.preventDefault(); close(); return; }
    if (action === "retry") { event.preventDefault(); refresh().catch(() => {}); return; }
    if (action === "previous") { event.preventDefault(); previousItem(); return; }
    if (action === "next") { event.preventDefault(); nextItem(); return; }
    if (action === "withdraw") { event.preventDefault(); withdrawCurrent().catch(() => {}); return; }
    if (action === "open-standard") { event.preventDefault(); openStandardApplicability().catch(() => {}); return; }
    if (action === "close-standard") { event.preventDefault(); state.standardOpen = false; render(); return; }
    if (action === "save-standard") { event.preventDefault(); saveStandardApplicability().catch(() => {}); return; }
    if (action === "cancel-reason") { event.preventDefault(); state.pendingDecision = ""; render(); return; }
    if (action === "reason-preset") {
      event.preventDefault();
      const input = state.panel?.querySelector(".cji-review-reason-input");
      if (input) { input.value = target.dataset.reason || ""; input.focus(); }
      return;
    }
    if (action === "decision") {
      event.preventDefault();
      const decisionTarget = target.dataset.cjiReviewTarget;
      if (decisionTarget === "draft" || decisionTarget === "not_applicable") showReason(decisionTarget);
      else decision(decisionTarget).catch(() => {});
      return;
    }
    if (action === "submit-reason") {
      event.preventDefault();
      const reason = state.panel?.querySelector(".cji-review-reason-input")?.value?.trim() || "";
      if (!reason) return notify(state.pendingDecision === "not_applicable" ? "请填写不适用理由。" : "请填写拒绝理由。", "error");
      decision(state.pendingDecision, reason).catch(() => {});
    }
  }

  function handleKeydown(event) {
    if (!state.open) return;
    if (event.key === "Escape") { close(); return; }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
    const key = String(event.key || "").toLowerCase();
    if (key === "a") { event.preventDefault(); decision("approved").catch(() => {}); }
    if (key === "r") { event.preventDefault(); showReason("draft"); }
    if (key === "n") { event.preventDefault(); showReason("not_applicable"); }
  }

  function mount() {
    ensureEntry();
    ensureIndexResource();
    createPanel();
    if (state.bound) return window[NS];
    state.bound = true;
    document.addEventListener("click", handleClick);
    document.addEventListener("keydown", handleKeydown);
    window.addEventListener("chengjian:ready", ensureEntry);
    window.addEventListener("chengjian:open-review-workbench", event => open(event.detail?.reportId, event.detail?.styleCode).catch(() => {}));
    window.addEventListener("chengjian:report-training-index-refresh", ensureEntry);
    const app = document.querySelector("#app");
    if (app && window.MutationObserver) {
      const observer = new MutationObserver(() => requestAnimationFrame(ensureEntry));
      observer.observe(app, { childList: true, subtree: true });
      state.observer = observer;
    }
    return window[NS];
  }

  window[NS] = { mount, open, close, refresh, escapeHtml };
  window.ChengjianEscapeHtml = window.ChengjianEscapeHtml || escapeHtml;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
