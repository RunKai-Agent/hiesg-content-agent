(() => {
  const items = window.CHENGJIAN_ITEMS || [];
  const DEMO_REPORT_NAME = "快速演示 ESG 报告";
  const DEMO_ITEM_IDS = new Set(["0", "1", "7", "22", "108", "126"]);
  const $ = (selector, root = document) => root.querySelector(selector);
  const state = { token: localStorage.getItem("chengjian_token") || "", report: null, reports: [], index: 0, contents: new Map(), statuses: new Map(), context: null, drafts: [], chat: [], metricDictionary: null, autosave: null, savePromise: null, changeVersion: 0, dirty: false, saving: false, workspaceMode: "filing" };
  let authExpired = false;
  window.addEventListener("chengjian-auth-expired", () => {
    if (authExpired && document.querySelector("#auth")) return;
    authExpired = true;
    localStorage.removeItem("chengjian_token");
    state.token = "";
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
  const api = async (url, options = {}) => { let response; try { response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(options.headers || {}) } }); } catch { throw new Error("报告服务暂不可用，请检查服务是否启动或网络连接。"); } if (response.status === 401) { window.dispatchEvent(new CustomEvent("chengjian-auth-expired")); throw new Error("登录状态已过期，请重新登录"); } const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" })); if (!response.ok || !body.ok) { const error = new Error(body.error || "请求失败"); error.status = response.status; error.data = body.data; throw error; } return body; };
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
  const isDemoMode = () => state.workspaceMode === "demo";
  const activeItems = () => isDemoMode() ? items.filter(item => DEMO_ITEM_IDS.has(String(item.id))) : items;
  const current = () => activeItems()[state.index];
  const questionsFor = item => [{ key: "fact", label: "实际情况", placeholder: `请说明企业在“${item.item}”方面的真实情况、范围和时间。` }, { key: "data", label: "数据与口径", placeholder: "如有数据，请填写数值、单位、统计期间及计算口径；没有则说明原因。" }, { key: "action", label: "制度与措施", placeholder: "请填写制度、措施、项目或成果的名称、时间及执行情况。" }];
  const activeGrouped = () => activeItems().reduce((all, item) => { ((all[item.l1] ||= {})[item.l2] ||= []).push(item); return all; }, {});
  window.chengjianGetActiveItems = activeItems;
  window.chengjianIsDemoMode = isDemoMode;
  const statusLabel = status => ({ approved: "人工审批通过", pending_review: "待人工审批", draft: "填写中" }[status] || "未填写");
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
    if (!issues.length) return `<div class="metric-import-empty"><b>本批数据通过结构校验</b><span>可以继续确认写入；系统仍会保留“待审核”状态，正式披露前还需完成企业复核。</span></div>`;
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
    modal.innerHTML = `<section class="metric-import-dialog" role="dialog" aria-modal="true" aria-label="CSV 导入校验结果"><header><div><span class="metric-import-eyebrow">指标事实台账</span><h2>CSV 导入校验结果</h2><p>${escape(fileName || "当前文件")} · ${escape(data?.input_format === "csv" ? "CSV" : "结构化数据")} · 当前报告</p></div><button type="button" class="icon-button metric-import-close" aria-label="关闭">×</button></header><div class="metric-import-body"><div class="metric-import-rule"><b>按规则处理</b><span>不自动换算单位；数值、期间、组织边界和证据按指标字典校验；写入后统一保持“待审核”。</span></div><div class="metric-import-kpis">${metricImportSummaryMarkup(summary)}</div>${metricImportIssuesMarkup(errors, warnings)}${metricImportRowsMarkup(data?.rows || [])}</div><footer><span>${errors.length ? "存在错误，未写入任何事实。" : pendingEvidence ? "部分数值尚未回链证据，将保留为待核实。" : "校验通过，可确认写入。"}</span><div><button type="button" class="btn metric-import-cancel">取消</button><button type="button" class="btn primary metric-import-confirm" ${canCommit ? "" : "disabled"}>${canCommit ? `确认写入 ${validRows} 条` : "修正后重新导入"}</button></div></footer></section>`;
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
        close(); toast(`已写入 ${imported} 条企业事实，均保持待审核状态${pendingEvidence ? "；其中部分待回链证据" : ""}`, "success");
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
    const demoBar = isDemoMode() ? `<section class="demo-launch-bar" aria-label="快速演示步骤"><div><span>QUICK DEMO · 约 3 分钟</span><b>上传一份企业资料，生成 6 个代表性披露项</b><small>公司信息、重要性评估、ESG 治理、能源管理、员工发展、客户关系</small></div><ol><li><i>1</i>下载资料</li><li><i>2</i>上传并确认</li><li><i>3</i>生成并查看</li></ol><div class="demo-launch-actions"><a class="btn" href="/chengjian-esg-demo-company-profile.docx" download>下载演示资料</a><button type="button" class="btn" id="demoUpload">上传企业资料</button><button type="button" class="btn primary" id="demoGenerate">生成 6 项内容</button></div></section>` : "";
    $("#app").innerHTML = `<div class="app ${isDemoMode() ? "demo-workspace" : ""}"><header class="top"><div class="brand"><i class="mark"></i><span>澄见 ESG <small>CHENGJIAN ESG</small></span></div><button class="header-icon menu-toggle" id="navToggle" aria-label="打开报告导航">☰<span>目录</span></button><div class="report-switch"><label>当前报告</label><select id="reportSelect"></select><button class="btn ${isDemoMode() ? "demo-only-hidden" : ""}" id="createReport">新建报告</button></div><div class="top-actions"><span class="chip" id="saveState">所有修改已保存</span><button class="btn ghost" id="preview">预览</button><button class="btn ghost" id="exportWord">导出 Word</button><button class="btn ghost" id="printPdf">打印 / PDF</button><button class="btn ghost" id="logout">退出</button></div><button class="header-icon ai-toggle" id="aiToggle" aria-label="打开 AI 填报助手">AI</button></header>${demoBar}<button class="panel-mask" id="panelMask" aria-label="关闭侧栏"></button><div class="workspace"><aside class="side"><div class="side-title"><span>${isDemoMode() ? "演示披露项" : "报告导航"}</span><span id="count">0 / ${activeItems().length}</span></div><section class="report-card"><label class="drawer-report-switch">切换报告<select id="drawerReportSelect"></select></label><label>报告名称</label><input id="reportName" placeholder="例如：2026 年 ESG 报告"><label>企业名称</label><input id="companyName" placeholder="填写企业名称"><label>行业（用于匹配披露场景）</label><input id="industryName" placeholder="例如：制造业、科技、金融、能源、医药"><div class="compact-fields"><label>年度<input id="reportYear" placeholder="2026"></label><label>期间<select id="reportPeriod"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select></label></div><p class="template-tag">${isDemoMode() ? "快速演示 · 6 项代表性披露" : "澄见 ESG 2026 通用填报模板 v0.1"}</p><div id="identityGate" class="identity-gate" role="status"></div><div class="progress"><i id="progress"></i></div><button class="btn archive-report" id="archiveReport">归档本报告</button></section><nav id="tree"></nav></aside><main class="main" id="main"></main><aside class="copilot"><div class="copilot-title"><div><h2>AI 填报助手</h2><span>基于当前资料与模板生成</span></div><span class="state online">受控生成</span></div><div class="assistant-note">每项按披露要求独立调用轻量模型；资料不足时写清管理事实和数据口径，不把同行数据当成本企业结果。</div><div class="chat" id="chat"></div><div class="quick"><button data-q="请根据当前资料生成候选正文。">生成候选正文</button><button data-q="请列出本项仍需补充或确认的事实。">检查待补充项</button><button data-q="请将候选内容改写为正式、审慎的报告表述。">正式改写</button></div><div class="prompt"><textarea id="prompt" placeholder="补充说明或告诉 AI 如何处理…"></textarea><div class="prompt-actions"><span class="chip">候选稿生成后进入人工审批</span><button class="btn primary" id="send">生成候选稿</button></div></div></aside></div></div>`;
    const modeSwitch = document.createElement("button");
    modeSwitch.type = "button";
    modeSwitch.className = "btn ghost";
    modeSwitch.id = "workspaceModeSwitch";
    modeSwitch.textContent = "切换模式";
    $(".top-actions")?.prepend(modeSwitch);
    $("#reportPeriod").outerHTML = `<select id="reportPeriod"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select>`;
    $("#tree").innerHTML = Object.entries(activeGrouped()).map(([l1, topics], groupIndex) => `<details class="tree-group" ${groupIndex < 2 ? "open" : ""}><summary>${escape(l1)}</summary>${Object.entries(topics).map(([l2, list]) => `<div class="tree-topic">${escape(l2)} · ${list.length}</div>${list.map(item => `<button class="tree-item" data-id="${item.id}"><b>P${item.pageIndex}</b>${escape(item.item)}</button>`).join("")}`).join("")}</details>`).join("");
    $("#tree").onclick = event => { const button = event.target.closest(".tree-item"); if (button) { closePanels(); select(activeItems().findIndex(item => String(item.id) === button.dataset.id)); } };
    $("#reportSelect").onchange = event => switchReport(event.target.value); $("#drawerReportSelect").onchange = event => switchReport(event.target.value); $("#createReport").onclick = createReport; $("#archiveReport").onclick = archiveReport;
    ["reportName", "companyName", "reportYear", "reportPeriod"].forEach(id => $("#" + id).addEventListener("change", saveReport)); $("#industryName").addEventListener("change", saveIndustry);
    $("#workspaceModeSwitch").onclick = showModeGateway;
    if (isDemoMode()) {
      $("#demoUpload").onclick = () => window.dispatchEvent(new CustomEvent("chengjian:demo-upload"));
      $("#demoGenerate").onclick = () => { if (typeof window.openQuickFillDialog === "function") window.openQuickFillDialog(); else toast("生成工具正在加载，请稍后再点一次"); };
    }
    $("#logout").onclick = () => { localStorage.removeItem("chengjian_token"); state.token = ""; showLogin(); }; $("#preview").onclick = previewReport; $("#exportWord").onclick = exportWord; $("#printPdf").onclick = printReport; $("#send").onclick = generate;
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
  function renderReportSelect() { const visibleReports = isDemoMode() ? state.reports.filter(report => report.name === DEMO_REPORT_NAME) : state.reports; const options = visibleReports.map(report => `<option value="${report.id}" ${report.id === state.report.id ? "selected" : ""}>${escape(report.name)}</option>`).join(""); $("#reportSelect").innerHTML = options; $("#drawerReportSelect").innerHTML = options; $("#reportName").value = state.report.name || ""; $("#companyName").value = state.report.company_name || ""; $("#industryName").value = getReportIndustry(); $("#reportYear").value = state.report.report_year || "2026"; $("#reportPeriod").value = state.report.report_period || "年度"; renderIdentityGate(); }
  function renderMain() {
    const item = current(); if (!item) return;
    const content = cleanReaderDraftContent(state.contents.get(item.id) || "");
    const status = state.statuses.get(item.id) || "draft";
    const answers = Object.fromEntries((state.context?.inputs || []).map(input => [input.question_key, input.answer]));
    const tables = tableCollection(state.context?.table, tableRowsFromItem(item).map(row => ({ ...row })));
    $("#main").innerHTML = `<div class="breadcrumb">${escape(item.l1)}　/　${escape(item.l2)}　/　P${item.pageIndex}</div><div class="title-row"><div><h1>${escape(item.item)}</h1><p>澄见 ESG 2026 通用填报模板 · 当前披露项</p></div><span class="pill ${status === "pending_review" ? "review" : ""}" id="reviewStatus">${statusLabel(status)}</span></div><section class="card"><div class="card-head">模板指引 <span class="chip">当前项</span></div><div class="card-body"><div class="guidance">${escape(item.guidance)}</div></div></section><section class="card"><div class="card-head">本项资料 <span class="chip">仅用于本报告本项，不建立企业知识库</span></div><div class="card-body input-grid">${questionsFor(item).map(question => `<label class="input-field"><b>${question.label}</b><textarea class="contextInput" data-key="${question.key}" placeholder="${escape(question.placeholder)}">${escape(answers[question.key] || "")}</textarea></label>`).join("")}</div></section><section class="card" id="tableSection"><div class="card-head"><span>数据表</span><span class="chip">支持多个命名表格</span><button type="button" class="btn metric-import-shortcut" id="metricImportShortcut">导入指标</button></div><div class="card-body data-tables-host">${tables.map((table, index) => tableBlock(table, index, tables.length)).join("")}<p class="table-note">可在“管理模板”中继续添加独立数据表；每个表格都会随当前披露项保存。</p></div><div class="metric-import-bar"><div><b>指标事实台账</b><span>把已核对的数值按指标字典导入，供后续生成和质量检查使用。</span><small>字段：item_id、metric_code、value、unit、期间、组织边界、evidence_ids；缺少证据会保留为待核实。</small></div><div class="metric-import-actions"><button type="button" class="btn" id="metricImportTemplate">下载 CSV 模板</button><button type="button" class="btn primary" id="metricImportTrigger">选择 CSV 导入</button><input type="file" id="metricImportFile" accept=".csv,.tsv,text/csv,text/tab-separated-values" hidden></div></div></section><section class="card"><div class="card-head">填报正文 <span id="wordCount" class="chip">${content.length} 字</span></div><div class="card-body"><textarea class="editor" id="editor" placeholder="可手动撰写，或在右侧生成候选稿后确认写入。">${escape(content)}</textarea></div><div class="editor-foot"><span>快速生成按披露项逐条调用轻量模型，结果先进入审批队列；任何候选稿都需要确认后写入。</span><div><button class="btn" id="saveButton">立即保存</button><button class="btn primary" id="completeButton">提交人工审批</button></div></div></section>`;
    $("#editor").oninput = event => { state.contents.set(item.id, event.target.value); state.statuses.set(item.id, "draft"); $("#wordCount").textContent = `${event.target.value.length} 字`; $("#reviewStatus").textContent = "填写中"; scheduleSave(); updateProgress(); };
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
    $("#saveButton").onclick = () => persistCurrent(false); $("#completeButton").onclick = () => persistCurrent(true); updateProgress(); updateTree(); renderAssistant();
    window.dispatchEvent(new Event("chengjian:ready"));
  }
  function updateTree() { const activeId = String(current()?.id || ""); document.querySelectorAll(".tree-item").forEach(button => button.classList.toggle("active", button.dataset.id === activeId)); }
  function updateProgress() { const visible = activeItems(); const filled = visible.filter(item => String(state.contents.get(item.id) ?? "").trim()).length; $("#count").textContent = `${filled} / ${visible.length}`; $("#progress").style.width = `${Math.round(filled / Math.max(visible.length, 1) * 100)}%`; $("#saveState").textContent = state.saving === "error" ? "保存失败，请点击重试" : state.saving ? "正在保存…" : state.dirty ? "等待保存…" : "所有修改已保存"; }
  async function ensureSaved() { const saved = await persistCurrent(false, true); if (!saved.ok) { toast(`保存失败，未执行后续操作：${saved.error}`); return false; } return true; }
  async function select(index) { if (index === state.index) return; const saved = await persistCurrent(false, true); if (!saved.ok) { toast(`保存失败，未切换当前项：${saved.error}`); return; } state.index = index; await loadContext(); renderMain(); $("#main")?.scrollTo({ top: 0, behavior: "smooth" }); requestAnimationFrame(() => document.querySelector(`.tree-item[data-id="${current().id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })); }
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
  function scheduleSave() { const item = current(); const status = item ? state.statuses.get(item.id) : ""; if (["approved", "verified", "not_applicable"].includes(status)) { state.statuses.set(item.id, "draft"); if ($("#reviewStatus")) $("#reviewStatus").textContent = "填写中"; } clearTimeout(state.autosave); state.changeVersion += 1; state.dirty = true; state.saving = true; updateProgress(); state.autosave = setTimeout(() => persistCurrent(false, true), 900); }
  async function persistCurrent(markComplete = false, quiet = false) {
    if (!state.report || !current()) return { ok: true };
    if (!markComplete && !state.dirty && !state.saving) return { ok: true };
    if (state.savePromise) {
      const previous = await state.savePromise;
      if (!previous.ok || (!markComplete && !state.dirty)) return previous;
    }
    clearTimeout(state.autosave);
    state.autosave = null;
    const item = current();
    const content = cleanReaderDraftContent($("#editor")?.value ?? state.contents.get(item.id) ?? "");
    const versionAtStart = state.changeVersion;
    if (markComplete && !String(content).trim()) { const error = "正文为空，请先生成或填写内容后再标记完成"; if (!quiet) toast(error); return { ok: false, error }; }
    state.saving = "request";
    updateProgress();
    let task;
    task = (async () => {
      try {
        const status = markComplete ? "pending_review" : state.statuses.get(item.id) || "draft";
        const detail = collectContext();
        await api(`/api/filing/reports/${state.report.id}/items/${encodeURIComponent(item.id)}/context`, { method: "PUT", body: JSON.stringify({ ...detail, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance }) });
        await api("/api/filing/", { method: "POST", body: JSON.stringify({ reportId: state.report.id, items: [{ itemId: item.id, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, itemTitle: item.item, guidance: item.guidance, content, reviewStatus: status }] }) });
        state.contents.set(item.id, content);
        state.statuses.set(item.id, status);
        state.dirty = state.changeVersion !== versionAtStart;
        state.saving = false;
        updateProgress();
        if (markComplete) { $("#reviewStatus").textContent = "待人工审批"; toast("本项已保存并提交人工审批"); } else if (!quiet) toast("当前项已保存");
        return { ok: true };
      } catch (error) {
        state.saving = "error";
        state.dirty = true;
        updateProgress();
        if (!quiet) toast(error.message);
        return { ok: false, error: error.message };
      } finally {
        if (state.savePromise === task) state.savePromise = null;
      }
    })();
    state.savePromise = task;
    return task;
  }
  function validMeta(year, period) { if (!/^(19|20)\d{2}$/.test(year)) return toast("年度需为 4 位数字，例如 2026"), false; if (!["年度", "半年度", "第一季度", "第二季度", "第三季度", "第四季度"].includes(period)) return toast("请选择规范的报告期间"), false; return true; }
  async function saveReport() { const year = $("#reportYear").value.trim(), period = $("#reportPeriod").value; if (!validMeta(year, period)) return; try { const result = await api(`/api/filing/reports/${state.report.id}`, { method: "PATCH", body: JSON.stringify({ name: $("#reportName").value.trim(), companyName: $("#companyName").value.trim(), industryName: $("#industryName").value.trim(), reportYear: year, reportPeriod: period }) }); state.report = result.data; state.reports = state.reports.map(report => report.id === state.report.id ? state.report : report); renderReportSelect(); toast("报告信息已保存"); } catch (error) { toast(error.message, "error"); } }
  function createReport() { const modal = document.createElement("div"); modal.className = "modal-mask"; modal.innerHTML = `<form class="report-modal"><h2>新建报告</h2><p>先确定报告主体，创建后上传该企业资料，系统会按披露项逐条生成。</p><label>报告名称<input name="name" required maxlength="200" placeholder="例如：2026 年 ESG 报告"></label><label>企业名称<input name="companyName" required maxlength="200" placeholder="填写报告主体全称"></label><label>所属行业<input name="industryName" required maxlength="120" placeholder="例如：软件与信息服务、制造业、金融业"></label><div class="modal-fields"><label>年度<input name="year" required inputmode="numeric" maxlength="4" pattern="(19|20)\\d{2}" value="2026"></label><label>期间<select name="period"><option>年度</option><option>半年度</option><option>第一季度</option><option>第二季度</option><option>第三季度</option><option>第四季度</option></select></label></div><div class="modal-actions"><button class="btn" type="button">取消</button><button class="btn primary" type="submit">创建并上传资料</button></div></form>`; document.body.append(modal); const form = $("form", modal); $("button[type=button]", modal).onclick = () => modal.remove(); modal.onclick = event => { if (event.target === modal) modal.remove(); }; form.onsubmit = async event => { event.preventDefault(); const fields = new FormData(form), name = String(fields.get("name") || "").trim(), companyName = String(fields.get("companyName") || "").trim(), industryName = String(fields.get("industryName") || "").trim(), year = String(fields.get("year") || "").trim(), period = String(fields.get("period") || ""); if (!name || !companyName || !industryName) return toast("请完整填写报告名称、企业名称和所属行业"); if (!validMeta(year, period)) return; try { const result = await api("/api/filing/reports", { method: "POST", body: JSON.stringify({ name, companyName, industryName, reportYear: year, reportPeriod: period }) }); state.reports.unshift(result.data); state.report = result.data; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); state.index = 0; await loadContext(); renderReportSelect(); renderMain(); modal.remove(); toast("报告已创建，请上传该企业资料后开始逐项生成"); } catch (error) { toast(error.message, "error"); } }; $("input[name=name]", modal).focus(); }
  async function archiveReport() { const button = $("#archiveReport"); if (button.dataset.confirm !== "1") { button.dataset.confirm = "1"; button.textContent = "再次点击确认归档"; setTimeout(() => { if (button.dataset.confirm === "1") { button.dataset.confirm = ""; button.textContent = "归档本报告"; } }, 5000); return; } try { button.disabled = true; await api(`/api/filing/reports/${state.report.id}/archive`, { method: "POST" }); state.reports = state.reports.filter(report => report.id !== state.report.id); if (!state.reports.length) { const result = await api("/api/filing/reports"); state.reports = result.data; } state.report = state.reports[0]; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); state.index = 0; await hydrateReport(); renderReportSelect(); renderMain(); closePanels(); toast("报告已归档，可在新报告中继续填报"); } catch (error) { button.disabled = false; button.dataset.confirm = ""; button.textContent = "归档本报告"; toast(error.message); } }
  async function switchReport(id) { const next = state.reports.find(report => report.id === id); if (!next) return toast("未找到目标报告"); if (!(await ensureSaved())) return; state.report = next; notifyTrainingContext(); state.contents.clear(); state.statuses.clear(); state.index = 0; await hydrateReport(); renderReportSelect(); renderMain(); }
  async function loadContext() { const item = current(); const [context, drafts, chat] = await Promise.all([api(`/api/filing/reports/${state.report.id}/items/${encodeURIComponent(item.id)}/context`), api(`/api/filing/${encodeURIComponent(item.id)}/drafts?reportId=${state.report.id}`), api(`/api/filing/reports/${state.report.id}/items/${encodeURIComponent(item.id)}/chat`)]); state.context = { inputs: context.inputs || [], table: context.table || [] }; state.drafts = drafts.data; state.chat = chat.data; }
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
    const usable = qualityBool(draft.usableForTraining ?? draft.usable_for_training);
    const reviewStatus = qualityStatus(draft.reviewStatus ?? draft.review_status ?? draft.status);
    const publishStatus = qualityStatus(draft.publishStatus ?? draft.publish_status);
    const reviewApproved = ["approved", "reviewed", "quality_approved"].includes(reviewStatus);
    const publishApproved = ["approved", "published"].includes(publishStatus);
    const trainingEligible = usable === true && validationPassed && reviewApproved && publishApproved;
    const validation = validationFailed
      ? { label: `校验未通过${validationErrorCount ? ` · ${validationErrorCount} 项错误` : ""}`, tone: "failed" }
      : validationPassed
        ? { label: "校验通过", tone: "passed" }
        : { label: "待校验 / 待核对", tone: "pending" };
    const retrieval = retrievalStrategy ? { label: `生产检索 · ${retrievalStrategy}`, tone: "passed" } : { label: "检索策略待回传", tone: "pending" };
    const evidence = evidenceCount ? { label: `已回链 ${evidenceCount} 条`, tone: "passed" } : { label: "证据链待回链", tone: "pending" };
    const review = reviewApproved ? { label: "人工复核通过", tone: "passed" } : reviewStatus === "rejected" ? { label: "复核未通过", tone: "failed" } : { label: "待人工复核", tone: "pending" };
    const training = trainingEligible
      ? { label: "已满足入训门槛", tone: "passed" }
      : usable === false
        ? { label: "明确不入训练集", tone: "failed" }
        : publishStatus === "manual_override"
          ? { label: "人工覆盖 · 暂不入训", tone: "failed" }
          : { label: "暂不入训练集", tone: "pending" };
    const gateReasons = [];
    if (usable !== true) gateReasons.push("未得到可入训标记");
    if (!validationPassed) gateReasons.push("校验未通过");
    if (!reviewApproved) gateReasons.push("尚未人工复核通过");
    if (!publishApproved) gateReasons.push("发布状态未满足训练要求");
    const detail = missingItems.length
      ? `待补充或核验：${missingItems.join("；")}`
      : validationFailed
        ? "请先处理校验失败项；如确需采用，必须填写强制采用理由。"
        : !retrievalStrategy || !evidenceCount
          ? `证据质量提示：${!retrievalStrategy ? "检索策略未回传" : "尚未发现可展示的证据回链"}。`
          : !trainingEligible
            ? `训练资格未开放：${gateReasons.join("、")}。候选稿不会自动进入训练集。`
            : "";
    return { validation, retrieval, evidence, review, training, detail, checks, warningChecks, trainingEligible };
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
    chat.innerHTML = visibleChat.map(entry => `<div class="message ${entry.role === "user" ? "user" : "ai"}">${entry.role !== "user" ? "<small>澄见助手</small>" : ""}${escape(entry.content)}</div>`).join("") || `<div class="message ai"><small>澄见助手</small>请先填写左侧的“本项资料”。我会以这些内容和模板指引为依据生成候选稿。</div>`;
    state.drafts.filter(draft => draft.status === "pending_review").forEach(draft => {
      const node = document.createElement("article");
      node.className = "draft";
      const label = draft.source_type === "system" ? "系统生成" : "AI 生成";
      const quality = draftQuality(draft);
      const validationFailed = quality.validation.tone === "failed";
      const validationBlocked = ["failed", "pending"].includes(quality.validation.tone);
      const contentId = `draft-content-${String(draft.id).replace(/[^a-zA-Z0-9_-]/g, "")}`;
      const reasonId = `draft-reason-${String(draft.id).replace(/[^a-zA-Z0-9_-]/g, "")}`;
      const overrideId = `draft-override-${String(draft.id).replace(/[^a-zA-Z0-9_-]/g, "")}`;
      const overrideField = validationBlocked ? `<label class="draft-label" for="${overrideId}">强制采用理由（校验失败或待核实时必填）</label><textarea id="${overrideId}" class="draft-override-reason" maxlength="2000" placeholder="说明为何在校验未通过或待核实时仍需人工采用，以及谁已确认…"></textarea>` : "";
      node.innerHTML = `<div class="draft-title">候选草稿 <span>等待你确认</span></div><span class="source-badge">${label}${draft.model ? ` · ${escape(draft.model)}` : ""}</span><div class="draft-quality" role="status" aria-label="候选稿质量摘要"><span class="draft-quality-chip ${quality.retrieval.tone}"><b>检索</b>${escape(quality.retrieval.label)}</span><span class="draft-quality-chip ${quality.evidence.tone}"><b>证据</b>${escape(quality.evidence.label)}</span><span class="draft-quality-chip ${quality.validation.tone}"><b>校验</b>${escape(quality.validation.label)}</span><span class="draft-quality-chip ${quality.review.tone}"><b>复核</b>${escape(quality.review.label)}</span><span class="draft-quality-chip ${quality.training.tone}"><b>训练资格</b>${escape(quality.training.label)}</span></div>${qualityChecksMarkup(quality)}${quality.detail ? `<p class="draft-quality-note">${escape(quality.detail)}</p>` : ""}<label class="draft-label" for="${contentId}">提交前可直接修改正文</label><textarea id="${contentId}" class="draft-content" maxlength="20000">${escape(draft.content)}</textarea><label class="draft-label" for="${reasonId}">修改说明（可选）</label><textarea id="${reasonId}" class="draft-edit-reason" maxlength="2000" placeholder="例如：补充了报告期、数据口径或管理层确认内容…"></textarea>${overrideField}<div class="draft-actions"><button type="button" class="btn primary">确认写入正文</button><button type="button" class="btn reject">拒绝并补充</button></div>`;
      const [adopt, reject] = node.querySelectorAll("button");
      adopt.onclick = () => adoptDraft(draft, node);
      reject.onclick = () => rejectDraft(draft, node.querySelector(".draft-edit-reason").value, node);
      chat.append(node);
    });
    chat.scrollTop = chat.scrollHeight;
  }
  async function generate() { if (!isReportIdentityConfirmed()) return toast("请先上传并确认本企业资料，确认主体后才能生成", "info"); const instruction = $("#prompt").value.trim() || "请根据当前资料生成候选正文。"; const mode = $("#textMode")?.value === "quick" ? "quick" : "deep"; $("#prompt").value = ""; try { if (!(await ensureSaved())) return; $("#send").disabled = true; $("#send").textContent = "生成中…"; const result = await api("/api/filing/generate", { method: "POST", body: JSON.stringify({ reportId: state.report.id, itemId: current().id, pageIndex: current().pageIndex, l1: current().l1, l2: current().l2, itemTitle: current().item, guidance: current().guidance, templates: current().templates, instruction, mode, industry: getReportIndustry(), industryName: getReportIndustry(), referenceMode: "reference" }) }); if (result.skipped) return toast(result.skip?.message || "当前披露项缺少必须的企业数据，已跳过且不会写入报告。", "info"); await loadContext(); renderAssistant(); } catch (error) { toast(`生成失败：${error.message}`); } finally { $("#send").disabled = false; $("#send").textContent = "生成候选稿"; } }
  async function adoptDraft(draft, node) { const buttons = [...node.querySelectorAll("button")]; buttons.forEach(button => { button.disabled = true; }); const acceptedText = $(".draft-content", node)?.value.trim() || draft.content; const editReason = $(".draft-edit-reason", node)?.value.trim() || ""; const overrideReason = $(".draft-override-reason", node)?.value.trim() || ""; try { const result = await api(`/api/filing/${encodeURIComponent(current().id)}/drafts/${draft.id}/adopt`, { method: "POST", body: JSON.stringify({ reportId: state.report.id, acceptedText, editReason, overrideReason }) }); state.contents.set(current().id, result.content); state.statuses.set(current().id, result.reviewStatus); await loadContext(); renderMain(); toast(result.preferenceLabel === "edited" ? "已保存修改并写入正文，请继续核对" : "已确认写入正文，请继续核对后标记完成"); } catch (error) { buttons.forEach(button => { button.disabled = false; }); toast(error.message); } }
  async function rejectDraft(draft, reason, node) { if (!reason.trim()) return toast("请填写需要补充或调整的内容"); const buttons = node ? [...node.querySelectorAll("button")] : []; buttons.forEach(button => { button.disabled = true; }); try { const result = await api(`/api/filing/${encodeURIComponent(current().id)}/drafts/${draft.id}/reject`, { method: "POST", body: JSON.stringify({ reportId: state.report.id, reason }) }); $("#prompt").value = result.followUp || reason; await loadContext(); renderAssistant(); toast("已记录补充要求，可继续生成新候选稿"); } catch (error) { buttons.forEach(button => { button.disabled = false; }); toast(error.message); } }
  let lastReportPayload = null;
  function auditReportPayload(payload = {}) { const rows = Array.isArray(payload.rows) ? payload.rows : []; const report = payload.report || {}; const reportYear = String(report.report_year ?? report.reportYear ?? "").trim(); const placeholderPattern = /【(?:待补充|待确认|待核验|请填写)[^】]*】/gu; const placeholderCount = rows.reduce((total, row) => total + (String(row.content || "").match(placeholderPattern) || []).length, 0); const pendingCount = rows.filter(row => !["approved", "confirmed", "published", "reviewed", "quality_approved", "not_applicable"].includes(String(row.review_status ?? row.reviewStatus ?? "draft").trim().toLowerCase())).length; const sourceCount = Array.isArray(payload.report_sources) ? payload.report_sources.length : 0; const compilationCount = Array.isArray(payload.compilation) ? payload.compilation.length : 0; const coverageEntries = Array.isArray(payload.coverage_matrix) ? payload.coverage_matrix : []; const coverageMissingEvidence = coverageEntries.filter(entry => { const value = entry && typeof entry === "object" ? (entry.evidence ?? entry.evidence_refs ?? entry.evidenceRefs ?? entry.evidence_ids ?? entry.evidenceIds) : ""; return !(Array.isArray(value) ? value.length : String(value || "").trim()); }).length; const yearMismatchCount = reportYear ? rows.reduce((total, row) => { const text = `${row.content || ""} ${JSON.stringify(row.table_data || row.table || "")}`; const years = text.match(/20\d{2}/g) || []; return total + (years.some(year => year !== reportYear) ? 1 : 0); }, 0) : 0; const blockers = []; if (!rows.length) blockers.push({ code: "empty_report", label: "没有可导出的披露项" }); if (placeholderCount) blockers.push({ code: "placeholders", label: `占位符 ${placeholderCount} 处` }); if (pendingCount) blockers.push({ code: "pending_review", label: `未完成复核 ${pendingCount} 项` }); if (!sourceCount) blockers.push({ code: "sources", label: "未登记来源文档" }); if (!compilationCount) blockers.push({ code: "compilation", label: "未登记编制依据" }); if (yearMismatchCount) blockers.push({ code: "year_mismatch", label: `年度表述疑似不一致 ${yearMismatchCount} 项` }); if (coverageMissingEvidence) blockers.push({ code: "coverage_evidence", label: `标准映射缺少证据 ${coverageMissingEvidence} 条` }); return { rows: rows.length, placeholderCount, pendingCount, sourceCount, compilationCount, coverageMissingEvidence, yearMismatchCount, blockers }; }
  async function loadReportPayload(mode = "review") { const normalizedMode = mode === "disclosure" ? "disclosure" : "review"; const result = await api(`/api/filing/reports/${encodeURIComponent(state.report.id)}/preview?mode=${encodeURIComponent(normalizedMode)}`); const payload = result.data || {}; return { report: payload.report || state.report, rows: Array.isArray(payload.rows) ? payload.rows : [], compilation: Array.isArray(payload.compilation) ? payload.compilation : [], coverage_matrix: Array.isArray(payload.coverage_matrix) ? payload.coverage_matrix : [], report_sources: Array.isArray(payload.report_sources) ? payload.report_sources : [], quality_gate: payload.quality_gate && Array.isArray(payload.quality_gate.blockers) ? payload.quality_gate : null }; }
  function currentExportGate(payload = {}) { const localGate = auditReportPayload(payload); const serverGate = payload.quality_gate; return serverGate && Array.isArray(serverGate.blockers) ? { ...localGate, ...serverGate, sourceCount: serverGate.sourceCount ?? localGate.sourceCount, compilationCount: serverGate.compilationCount ?? localGate.compilationCount, coverageMissingEvidence: serverGate.coverageMissingEvidence ?? localGate.coverageMissingEvidence, yearMismatchCount: serverGate.yearMismatchCount ?? localGate.yearMismatchCount } : localGate; }
  async function reportHtml(mode = "review", templateStyle = "simple") { const normalizedMode = mode === "disclosure" ? "disclosure" : "review"; const payload = await loadReportPayload(normalizedMode); lastReportPayload = payload; const normalizedStyle = templateStyle === "professional" ? "professional" : "simple"; const builder = normalizedStyle === "professional" ? window.ChengjianProfessionalReportTemplate : window.ChengjianSimpleReportTemplate; if (!builder?.build) throw new Error(`${normalizedStyle === "professional" ? "专业画册版" : "经典简洁版"}模板尚未加载，请刷新页面后重试`); return builder.build(payload, { mode: normalizedMode }); }
  function showReportPreview(html, printOnLoad = false, initialMode = "review", initialTemplateStyle = "simple") {
    document.querySelector(".report-preview-mask")?.remove();
    const modal = document.createElement("div");
    modal.className = "report-preview-mask";
    modal.innerHTML = `<section class="report-preview" role="dialog" aria-modal="true" aria-label="报告预览"><header><div><b>报告预览</b><span data-layout-note>内部评审版 · 企业画册式横版</span><span data-gate-note style="display:block;margin-top:4px;font-size:11px;color:#2f786b"></span></div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end"><label style="display:flex;align-items:center;gap:6px;color:#4a5d58;font-size:12px">报告模式<select data-report-mode style="padding:7px 28px 7px 9px;border:1px solid #cbdad5;border-radius:8px;background:#fff;color:#28514b"><option value="review">内部评审版</option><option value="disclosure">正式披露版</option></select></label><label style="display:flex;align-items:center;gap:6px;color:#4a5d58;font-size:12px">模板风格<select data-template-style style="padding:7px 28px 7px 9px;border:1px solid #cbdad5;border-radius:8px;background:#fff;color:#28514b"><option value="simple">经典简洁版</option><option value="professional">专业画册版</option></select></label><label style="display:flex;align-items:center;gap:6px;color:#4a5d58;font-size:12px">导出版式<select data-layout style="padding:7px 28px 7px 9px;border:1px solid #cbdad5;border-radius:8px;background:#fff;color:#28514b"><option value="enterprise">企业画册（横向）</option><option value="portrait">标准报告（纵向）</option></select></label><button class="btn" data-download-gaps>下载缺口清单</button><button class="btn" data-print>打印 / PDF</button><button class="btn" data-close>关闭</button></div></header><iframe title="报告预览" sandbox="allow-modals"></iframe></section>`;
    document.body.append(modal);
    const close = () => modal.remove();
    const frame = $("iframe", modal);
    const picker = $("[data-layout]", modal);
    const modePicker = $("[data-report-mode]", modal);
    const stylePicker = $("[data-template-style]", modal);
    const note = $("[data-layout-note]", modal);
    const gateNote = $("[data-gate-note]", modal);
    let activeLayout = localStorage.getItem("chengjian_report_layout") || "enterprise";
    let activeMode = initialMode === "disclosure" ? "disclosure" : "review";
    let activeTemplateStyle = initialTemplateStyle === "professional" ? "professional" : (localStorage.getItem("chengjian_report_template_style") === "professional" ? "professional" : "simple");
    let shouldPrint = printOnLoad;
    let forcedExport = false;
    picker.value = activeLayout;
    modePicker.value = activeMode;
    stylePicker.value = activeTemplateStyle;
    const updateGate = () => {
      const gate = currentExportGate(lastReportPayload || {});
      const formal = activeMode === "disclosure";
      if (!formal) {
        gateNote.textContent = "评审版：允许查看缺口与待核验项";
        gateNote.style.color = "#2f786b";
      } else if (forcedExport) {
        gateNote.textContent = `正式披露版：已授权导出 · ${gate.blockers.length} 项风险已记录`;
        gateNote.style.color = "#9a691b";
      } else if (gate.blockers.length) {
        gateNote.textContent = `正式导出闸门：${gate.blockers.length} 项待处理`;
        gateNote.style.color = "#9a691b";
      } else {
        gateNote.textContent = "正式导出闸门：通过";
        gateNote.style.color = "#2f786b";
      }
    };
    const requireFormalExportApproval = () => {
      if (activeMode !== "disclosure") return true;
      const gate = currentExportGate(lastReportPayload || {});
      if (!gate.blockers.length) return true;
      if (gate.blockers.length) { toast("正式披露版存在未处理硬性缺口，不能直接打印/PDF"); return false; }
      const details = gate.blockers.map(item => `• ${item.label}`).join("\n");
      const reason = window.prompt(`正式披露版存在以下发布阻断项：\n${details}\n\n如确需导出，请输入授权理由；留空则取消。`);
      if (!reason?.trim()) { toast("已取消正式披露版导出，先完成质量闸门"); return false; }
      forcedExport = true;
      updateGate();
      return true;
    };
    const downloadGaps = () => {
      const gate = currentExportGate(lastReportPayload || {});
      const reportName = state.report?.name || "澄见ESG报告";
      const lines = [`${reportName} · 导出质量缺口清单`, `生成时间：${new Date().toLocaleString("zh-CN")}`, `报告模式：${activeMode === "disclosure" ? "正式披露版" : "内部评审版"}`, "", `数据行数：${gate.rows}`, `占位符：${gate.placeholderCount}`, `未完成复核：${gate.pendingCount}`, `来源文档：${gate.sourceCount}`, `编制依据：${gate.compilationCount}`, `标准映射缺证据：${gate.coverageMissingEvidence}`, `年度表述疑似不一致：${gate.yearMismatchCount}`, "", "阻断项：", ...(gate.blockers.length ? gate.blockers.map(item => `- [${item.code}] ${item.label}`) : ["- 无"]), "", "说明：此清单用于导出前复核，不替代人工确认、法规判断或外部鉴证。"];
      const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${reportName}-导出缺口清单.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      toast("已下载导出缺口清单");
    };
    const applyState = () => {
      const body = frame.contentDocument?.body;
      if (!body) return;
      const enterprise = activeLayout === "enterprise";
      body.classList.toggle("layout-enterprise", enterprise);
      const styleName = activeTemplateStyle === "professional" ? "专业画册版" : "经典简洁版";
      note.textContent = `${styleName} · ${activeMode === "disclosure" ? "正式披露版" : "内部评审版"} · ${enterprise ? "企业画册式横版" : "标准 A4 纵版"}`;
      updateGate();
    };
    const waitForDocument = async () => {
      await frame.contentDocument?.fonts?.ready;
      await Promise.all([...frame.contentDocument.querySelectorAll("img")].map(image => image.complete ? Promise.resolve() : new Promise(resolve => { image.onload = resolve; image.onerror = resolve; })));
    };
    picker.onchange = () => { activeLayout = picker.value; localStorage.setItem("chengjian_report_layout", activeLayout); applyState(); };
    stylePicker.onchange = async () => {
      activeTemplateStyle = stylePicker.value === "professional" ? "professional" : "simple";
      localStorage.setItem("chengjian_report_template_style", activeTemplateStyle);
      stylePicker.disabled = true;
      try { frame.srcdoc = await reportHtml(activeMode, activeTemplateStyle); applyState(); }
      catch (error) { toast(`模板切换失败：${error.message}`); stylePicker.value = activeTemplateStyle === "professional" ? "simple" : "professional"; activeTemplateStyle = stylePicker.value; }
      finally { stylePicker.disabled = false; }
    };
    modePicker.onchange = async () => {
      activeMode = modePicker.value === "disclosure" ? "disclosure" : "review";
      forcedExport = false;
      localStorage.setItem("chengjian_report_mode", activeMode);
      modePicker.disabled = true;
      try { frame.srcdoc = await reportHtml(activeMode, activeTemplateStyle); updateGate(); }
      catch (error) { toast(`报告模式切换失败：${error.message}`); modePicker.value = activeMode === "disclosure" ? "review" : "disclosure"; activeMode = modePicker.value; updateGate(); }
      finally { modePicker.disabled = false; }
    };
    $("[data-close]", modal).onclick = close;
    $("[data-download-gaps]", modal).onclick = downloadGaps;
    modal.onclick = event => { if (event.target === modal) close(); };
    $("[data-print]", modal).onclick = async () => {
      if (!requireFormalExportApproval()) return;
      applyState();
      await waitForDocument();
      frame.contentWindow?.print();
    };
    frame.onload = async () => {
      applyState();
      await waitForDocument();
      if (shouldPrint) {
        shouldPrint = false;
        if (requireFormalExportApproval()) frame.contentWindow?.print();
      }
    };
    frame.srcdoc = html;
  }
  window.chengjianShowReportPreview = showReportPreview;
  async function previewReport() { try { if (!(await ensureSaved())) return; const style = localStorage.getItem("chengjian_report_template_style") === "professional" ? "professional" : "simple"; showReportPreview(await reportHtml("review", style), false, "review", style); } catch (error) { toast(`预览生成失败：${error.message}`); } }
  async function exportWord() { try { if (!(await ensureSaved())) return; const mode = localStorage.getItem("chengjian_report_mode") === "review" ? "review" : "disclosure"; const url = `/api/filing/reports/${encodeURIComponent(state.report.id)}/export?mode=${encodeURIComponent(mode)}`; const request = async overrideReason => { try { return await fetch(`${url}${overrideReason ? `&override_reason=${encodeURIComponent(overrideReason)}` : ""}`, { headers: state.token ? { Authorization: `Bearer ${state.token}` } : {} }); } catch { throw new Error("报告服务暂不可用，请检查服务是否启动或网络连接。"); } }; let response = await request(""); if (response.status === 409) { const gate = await response.json().catch(() => ({})); const details = (gate.data?.blockers || []).map(item => `• ${item.label}`).join("\n"); const reason = window.prompt(`Word 导出同样受正式披露质量闸门保护：\n${details || "存在未满足的正式导出条件"}\n\n如确需导出，请输入授权理由；留空则取消。`); if (!reason?.trim()) return toast("已取消 Word 导出，先完成质量闸门"); response = await request(reason.trim()); } if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || "Word 导出失败"); } const blob = await response.blob(); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${state.report.name || "澄见ESG报告"}.docx`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000); toast("Word 报告已下载"); } catch (error) { toast(error.message); } }
  async function printReport() { try { if (!(await ensureSaved())) return; const mode = localStorage.getItem("chengjian_report_mode") === "review" ? "review" : "disclosure"; const style = localStorage.getItem("chengjian_report_template_style") === "professional" ? "professional" : "simple"; showReportPreview(await reportHtml(mode, style), true, mode, style); } catch (error) { toast(`打印预览生成失败：${error.message}`); } }
  async function hydrateReport() { const filing = await api(`/api/filing/?reportId=${state.report.id}`); filing.data.forEach(row => { state.contents.set(row.item_id, cleanReaderDraftContent(row.content || "")); state.statuses.set(row.item_id, row.review_status); }); await loadContext(); }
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
  async function hydrate(mode = "filing") {
    state.workspaceMode = mode;
    shell();
    renderWorkspaceLoading(mode === "review" ? "正在准备训练审批" : mode === "demo" ? "正在准备快速演示" : "工作台加载中");
    const reports = await api("/api/filing/reports");
    state.reports = Array.isArray(reports.data) ? reports.data : [];
    if (mode === "demo") {
      state.report = state.reports.find(report => report.name === DEMO_REPORT_NAME) || null;
      if (!state.report) {
        const created = await api("/api/filing/reports", { method: "POST", body: JSON.stringify({ name: DEMO_REPORT_NAME, companyName: "北京清衡数字咨询有限公司", industryName: "管理咨询与数字化服务", reportYear: "2026", reportPeriod: "年度", sourceVersion: "demo-lite-v1" }) });
        state.report = created.data;
        state.reports.unshift(created.data);
      }
    } else state.report = state.reports[0] || null;
    state.contents.clear();
    state.statuses.clear();
    state.index = 0;
    notifyTrainingContext();
    api("/api/filing/metric-dictionary").then(dictionary => { state.metricDictionary = dictionary.data; }).catch(() => { state.metricDictionary = null; });
    if (!state.report) {
      $("#main").innerHTML = `<div class="workspace-loading empty"><h2>还没有报告</h2><p>点击“新建报告”，填写主体信息并上传该企业资料。</p></div>`;
      if (mode === "review") requestAnimationFrame(requestTrainingIndex);
      return;
    }
    renderReportSelect();
    if (mode === "review") {
      requestAnimationFrame(requestTrainingIndex);
      hydrateReport().then(() => { renderReportSelect(); renderMain(); }).catch(error => toast(error.message, "error"));
      return;
    }
    await hydrateReport();
    renderReportSelect();
    renderMain();
  }
  async function enterWorkspace(mode, button) {
    document.querySelectorAll("[data-workspace-mode]").forEach(item => { item.disabled = true; });
    if (button) button.querySelector("b").textContent = mode === "review" ? "正在进入训练审批…" : mode === "demo" ? "正在准备快速演示…" : "正在进入正式填报…";
    localStorage.setItem("chengjian_workspace_mode", mode);
    try { await hydrate(mode); } catch (error) { toast(error.message, "error"); showModeGateway(); }
  }
  function showModeGateway() {
    $("#app").innerHTML = `<main class="mode-gateway"><section class="mode-gateway-card"><div class="login-mark"><i class="mark"></i>澄见 ESG</div><span class="mode-eyebrow">WORKSPACE</span><h1>选择工作模式</h1><p class="mode-intro">先用快速演示看完整流程，再进入正式填报或训练审批。</p><div class="mode-options"><button type="button" class="mode-option demo-option" data-workspace-mode="demo"><span class="mode-number">01</span><span><b>快速演示</b><small>上传一份示例企业资料，生成 6 个代表性披露项，约 3 分钟看完流程。</small></span><em>开始演示</em></button><button type="button" class="mode-option featured" data-workspace-mode="review"><span class="mode-number">02</span><span><b>训练审批</b><small>逐项查看披露要求和快速填报内容，完成通过、拒绝或不适用审批。</small></span><em>进入审批</em></button><button type="button" class="mode-option" data-workspace-mode="filing"><span class="mode-number">03</span><span><b>正式填报</b><small>录入企业资料、数据表和披露正文，提交后进入人工审批。</small></span><em>进入填报</em></button></div><button type="button" class="mode-logout" id="modeLogout">退出登录</button></section></main>`;
    document.querySelectorAll("[data-workspace-mode]").forEach(button => button.onclick = () => enterWorkspace(button.dataset.workspaceMode, button));
    $("#modeLogout").onclick = () => { localStorage.removeItem("chengjian_token"); state.token = ""; showLogin(); };
  }
  function showLogin() { $("#app").innerHTML = `<div class="login"><form class="login-box" id="auth"><div class="login-mark"><i class="mark"></i>澄见 ESG</div><h1>进入填报工作台</h1><p>上传哪家企业的资料，就为哪家企业生成专属 ESG 报告；候选稿按披露项逐条调用轻量模型，生成后进入人工审批。</p><label class="field">用户名</label><input class="input" name="username" autocomplete="username" required minlength="2"><label class="field">密码</label><input class="input" name="password" type="password" autocomplete="current-password" required minlength="6"><button class="btn primary full" id="authButton">登录</button><div class="auth-switch">由工作人员创建账号后登录。<button class="link" type="button" id="toggle">需要创建账号</button></div></form></div>`; let register = false; $("#toggle").onclick = () => { register = !register; $("#authButton").textContent = register ? "创建账号" : "登录"; $("#toggle").textContent = register ? "返回登录" : "需要创建账号"; }; $("#auth").onsubmit = async event => { event.preventDefault(); const form = new FormData(event.currentTarget); try { const response = await fetch(`/api/auth/${register ? "register" : "login"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: form.get("username"), password: form.get("password") }) }); const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || "登录失败"); state.token = data.token; localStorage.setItem("chengjian_token", state.token); showModeGateway(); } catch (error) { toast(error.message); } }; }
  state.token ? showModeGateway() : showLogin();
})();
