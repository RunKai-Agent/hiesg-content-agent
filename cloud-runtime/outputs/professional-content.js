(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const items = () => window.CHENGJIAN_ITEMS || [];
  const escape = value => String(value ?? "").replace(/[&<>\"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  const text = value => String(value ?? "").replace(/\s+/gu, " ").trim();
  const reportId = () => $("#reportSelect")?.value || "";
  const token = () => sessionStorage.getItem("chengjian_token") || "";
  const venueKey = id => `chengjian_listing_venue_${id}`;
  const venues = ["未确认", "上交所", "深交所", "北交所", "非上市企业"];
  const compilationGroups = [
    { label: "主体与范围", keys: ["report-overview", "report-scope", "report-period", "report-basis", "data-note"] },
    { label: "报告质量原则", keys: ["principles-overview", "sustainability-context", "accuracy", "balance", "clarity", "quantification", "comparability", "completeness", "timeliness", "verifiability"] },
    { label: "获取与联系", keys: ["report-access", "contact"] },
  ];
  const compilationTotal = () => compilationGroups.reduce((total, group) => total + group.keys.length, 0);

  // These cards are a registration aid, not an applicability conclusion. The
  // actual report basis remains subject to company, listing and project review.
  const standardCatalog = [
    { key: "basic", label: "企业可持续披露准则—基本准则（试行）", note: "一般披露、重要性与连接信息" , matches: ["基本准则"] },
    { key: "climate", label: "企业可持续披露准则第1号—气候（试行）", note: "气候治理、风险、情景、指标与目标", matches: ["气候"] },
    { key: "csrc", label: "证监会《上市公司治理准则》", note: "治理责任、利益相关方、环境与社会责任", matches: ["上市公司治理准则", "治理准则"] },
    { key: "exchange", label: "上市地规则（三选一）", note: "上交所第14号 / 深交所第17号 / 北交所第11号", matches: ["上交所", "深交所", "北交所"] },
    { key: "ifrs-s1", label: "IFRS S1 可持续相关财务信息披露", note: "治理、战略、风险管理、指标与目标", matches: ["IFRS S1", "S1"] },
    { key: "ifrs-s2", label: "IFRS S2 气候相关披露", note: "气候风险机遇及其财务影响", matches: ["IFRS S2", "S2"] },
    { key: "gri", label: "GRI《可持续发展报告标准》", note: "影响重要性、主题标准与行业标准", matches: ["GRI", "可持续发展报告标准"] },
    { key: "sasb", label: "SASB《可持续会计准则》", note: "行业相关的投资者决策有用指标", matches: ["SASB", "可持续会计准则"] },
    { key: "sasac", label: "国资委《中央企业社会责任报告编制指南》", note: "责任治理、社会责任与报告编制", matches: ["中央企业社会责任报告编制指南", "社会责任报告编制指南", "国资委"] },
    { key: "tcfd", label: "TCFD 气候相关财务信息披露框架", note: "治理、战略、风险管理、指标与目标", matches: ["TCFD", "气候相关财务信息"] },
  ];

  const requestPreview = async id => {
    const response = await fetch(`/api/filing/reports/${encodeURIComponent(id)}/preview`, {
      headers: token() ? { Authorization: `Bearer ${token()}` } : {},
    });
    const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !body.ok) throw new Error(body.error || "暂时无法读取报告总览");
    return body.data || {};
  };

  const requestCompilation = async id => {
    const response = await fetch(`/api/filing/reports/${encodeURIComponent(id)}/compilation`, {
      headers: token() ? { Authorization: `Bearer ${token()}` } : {},
    });
    const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !body.ok) throw new Error(body.error || "暂时无法读取编制档案");
    return Array.isArray(body.data) ? body.data : [];
  };

  const saveCompilation = async (id, fields) => {
    const response = await fetch(`/api/filing/reports/${encodeURIComponent(id)}/compilation`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
      body: JSON.stringify({ fields }),
    });
    const body = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !body.ok) throw new Error(body.error || "编制档案保存失败");
    return body;
  };

  const tableRows = table => {
    if (Array.isArray(table)) return table;
    if (Array.isArray(table?.rows)) return table.rows;
    if (Array.isArray(table?.tables)) return table.tables.flatMap(entry => Array.isArray(entry?.rows) ? entry.rows : []);
    return [];
  };

  const hasValue = value => {
    const valueText = text(value);
    return Boolean(valueText) && !/^(?:待补充|待确认|待核实|请填写|—|-)$/.test(valueText);
  };

  const tableSummary = table => {
    const rows = tableRows(table);
    const hasRows = rows.length > 0;
    const hasValues = rows.some(row => Object.entries(row || {}).some(([key, value]) => !/^(?:metric|indicator|name|label|id|key)$/iu.test(key) && hasValue(value)));
    const numericValues = rows.reduce((count, row) => count + Object.entries(row || {}).filter(([key, value]) => !/^(?:metric|indicator|name|label|id|key)$/iu.test(key) && /(?:-?\d[\d,]*(?:\.\d+)?|不适用|无记录)/u.test(text(value))).length, 0);
    return { hasRows, hasValues, numericValues, rowCount: rows.length };
  };

  const status = value => text(value).toLowerCase();
  const confirmed = value => ["approved", "confirmed", "published"].includes(status(value));
  const placeholderCount = value => (text(value).match(/【(?:待补充|待确认|待核验|请填写)[^】]*】/gu) || []).length;
  const list = value => Array.isArray(value) ? value : [];
  const coverageParts = entry => ({
    standards: list(entry?.standards),
    metrics: list(entry?.key_metrics || entry?.keyMetrics || entry?.metrics),
    evidence: list(entry?.evidence),
  });
  const coverageStandardText = standard => text([
    typeof standard === "string" ? standard : "",
    standard?.id,
    standard?.name,
    standard?.title,
    standard?.standard_id,
    standard?.standardId,
    standard?.framework,
    standard?.clause_id,
    standard?.clauseId,
  ].filter(Boolean).join(" "));
  const standardReferenceText = standard => text([
    typeof standard === "string" ? standard : "",
    standard?.name,
    standard?.title,
    standard?.id,
    standard?.standard_id,
    standard?.standardId,
    standard?.clause_id ? `条款 ${standard.clause_id}` : "",
    standard?.clauseId ? `条款 ${standard.clauseId}` : "",
  ].filter(Boolean).join("｜"));
  const isDataTopic = item => /数据表|指标|统计|排放|能源|水资源|污染|废弃物|员工|培训|研发|专利|安全|捐赠|志愿/iu.test(text(item?.item));

  function auditEntry(entry, coverageById) {
    const coverage = coverageById.get(String(entry.item.id));
    const parts = coverageParts(coverage);
    const tags = [];
    const needs = [];
    if (!entry.filled || (entry.table.hasRows && !entry.table.hasValues)) {
      tags.push("missing-data");
      needs.push(entry.filled ? "数据表有结构但暂无值/描述" : "尚未开始填报");
    }
    if (entry.filled && (!coverage || !parts.standards.length)) {
      tags.push("missing-standard");
      needs.push("尚未形成具体标准映射");
    }
    if (entry.filled && isDataTopic(entry.item) && (!coverage || !parts.metrics.length)) {
      tags.push("missing-metric");
      needs.push("待补指标映射");
    }
    if (entry.filled && coverage && !parts.evidence.length) {
      tags.push("missing-evidence");
      needs.push("待补证据回链");
    }
    if (entry.filled && !entry.isConfirmed) {
      tags.push("pending-review");
      needs.push("已填写，等待企业复核");
    }
    if (!needs.length) tags.push("ready");
    const standardKeys = standardCatalog
      .filter(standard => parts.standards.some(reference => standard.matches.some(match => coverageStandardText(reference).includes(match))))
      .map(standard => standard.key);
    const standardRefs = parts.standards.map(standardReferenceText).filter(Boolean).slice(0, 3);
    const priority = entry.filled && tags.includes("missing-data") ? 1 : entry.filled && tags.includes("missing-evidence") ? 2 : entry.filled && (tags.includes("missing-standard") || tags.includes("missing-metric")) ? 3 : entry.filled && tags.includes("pending-review") ? 4 : entry.filled ? 5 : 6;
    return {
      ...entry,
      coverage,
      parts,
      standardKeys,
      standardRefs,
      tags: [...new Set(tags)],
      needs: [...new Set(needs)],
      priority,
    };
  }

  function summarize(payload = {}) {
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const rowById = new Map(rows.map(row => [String(row.item_id ?? row.itemId), row]));
    const normalizedItems = items().map(item => {
      const row = rowById.get(String(item.id));
      const content = text(row?.content);
      const table = tableSummary(row?.table_data ?? row?.table ?? row?.tableData);
      const assets = Array.isArray(row?.assets) ? row.assets.length : 0;
      const filled = Boolean(content || table.hasRows || assets);
      return { item, row, content, table, assets, filled, isConfirmed: filled && confirmed(row?.review_status ?? row?.reviewStatus) };
    });
    const compilation = Array.isArray(payload.compilation) ? payload.compilation : [];
    const compilationText = compilation.map(row => `${row.field_label || row.label || ""} ${row.content || ""}`).join(" ");
    const coverage = Array.isArray(payload.coverage_matrix) ? payload.coverage_matrix : [];
    const coverageById = new Map(coverage.map(entry => [String(entry.item_id ?? entry.itemId), entry]));
    const filledItems = normalizedItems.filter(entry => entry.filled);
    const dataItems = normalizedItems.filter(entry => entry.table.hasRows);
    const valueDataItems = normalizedItems.filter(entry => entry.table.hasValues);
    const confirmedItems = filledItems.filter(entry => entry.isConfirmed);
    const reviewItems = filledItems.filter(entry => !entry.isConfirmed);
    const evidenceItems = coverage.filter(entry => Array.isArray(entry?.evidence) ? entry.evidence.length : Boolean(text(entry?.evidence)));
    const standardItems = coverage.filter(entry => Array.isArray(entry?.standards) ? entry.standards.length : Boolean(text(entry?.standards)));
    const auditEntries = normalizedItems.map(entry => auditEntry(entry, coverageById));
    const auditItems = auditEntries
      .sort((left, right) => left.priority - right.priority || Number(left.item.id) - Number(right.item.id))
      .slice(0, 12);
    const standardCounts = Object.fromEntries(standardCatalog.map(standard => [
      standard.key,
      auditEntries.filter(entry => entry.standardKeys.includes(standard.key)).length,
    ]));
    const metricItems = coverage.filter(entry => coverageParts(entry).metrics.length);
    const evidenceRefs = coverage.reduce((sum, entry) => sum + coverageParts(entry).evidence.length, 0);
    const chapterMap = new Map();
    for (const entry of normalizedItems) {
      const key = entry.item.l1 || "未分类";
      const current = chapterMap.get(key) || { name: key, total: 0, filled: 0, confirmed: 0, review: 0, data: 0 };
      current.total += 1;
      current.filled += entry.filled ? 1 : 0;
      current.confirmed += entry.isConfirmed ? 1 : 0;
      current.review += entry.filled && !entry.isConfirmed ? 1 : 0;
      current.data += entry.table.hasRows ? 1 : 0;
      chapterMap.set(key, current);
    }
    const riskItems = normalizedItems
      .filter(entry => !entry.filled || !entry.isConfirmed || placeholderCount(entry.content) > 0 || (coverageById.has(String(entry.item.id)) && !(coverageById.get(String(entry.item.id))?.evidence || []).length))
      .slice(0, 7);
    return {
      report: payload.report || {},
      rows: normalizedItems,
      total: items().length,
      filled: filledItems.length,
      confirmed: confirmedItems.length,
      review: reviewItems.length,
      notStarted: Math.max(items().length - filledItems.length, 0),
      dataItems: dataItems.length,
      valueDataItems: valueDataItems.length,
      numericValues: normalizedItems.reduce((sum, entry) => sum + entry.table.numericValues, 0),
      evidenceItems: evidenceItems.length,
      standardItems: standardItems.length,
      sourceCount: Array.isArray(payload.report_sources) ? payload.report_sources.length : 0,
      compilationCount: compilation.length,
      compilationText,
      placeholderCount: rows.reduce((sum, row) => sum + placeholderCount(row.content), 0),
      chapters: [...chapterMap.values()],
      riskItems,
      coverageCount: coverage.length,
      metricItems: metricItems.length,
      evidenceRefs,
      standardCounts,
      auditItems,
    };
  }

  function currentVenue(id, compilationText) {
    const saved = localStorage.getItem(venueKey(id));
    if (saved && venues.includes(saved)) return saved;
    return venues.find(venue => venue !== "未确认" && compilationText.includes(venue)) || "未确认";
  }

  function frameworkStatus(entry, summary, venue) {
    const mapped = Number(summary.standardCounts?.[entry.key] || 0);
    if (entry.key === "exchange") return venue === "未确认" ? (mapped ? `${mapped} 项已映射 · 上市地待确认` : "适用性待确认") : `已选择：${venue}${mapped ? ` · ${mapped} 项已映射` : ""}`;
    const registered = entry.matches.some(match => summary.compilationText.includes(match));
    if (registered && mapped) return `已登记 · ${mapped} 项映射`;
    if (registered) return "已登记 · 待逐项核对";
    return mapped ? `${mapped} 项已映射 · 适用性待确认` : "规则库已纳入 · 待确认";
  }

  function progressBar(value, total) {
    const ratio = total ? Math.round(value / total * 100) : 0;
    return `<div class="pc-progress"><i style="width:${Math.min(100, Math.max(0, ratio))}%"></i></div><small>${ratio}%</small>`;
  }

  function render(summary) {
    const report = summary.report || {};
    const id = report.id || reportId();
    const venue = currentVenue(id, summary.compilationText);
    const company = report.company_name || report.companyName || "待填写企业";
    const year = report.report_year || report.reportYear || "—";
    const period = report.report_period || report.reportPeriod || "年度";
    const formalRisk = summary.review + summary.notStarted + summary.placeholderCount;
    const chapters = summary.chapters.map(chapter => `<div class="pc-chapter-row"><div class="pc-chapter-name"><b>${escape(chapter.name)}</b><span>${chapter.confirmed}/${chapter.total} 已确认 · ${chapter.data} 项有数据表</span></div><div class="pc-chapter-meter">${progressBar(chapter.confirmed, chapter.total)}</div></div>`).join("");
    const standards = standardCatalog.map(entry => {
      const state = frameworkStatus(entry, summary, venue);
      const mapped = Number(summary.standardCounts?.[entry.key] || 0);
      const ready = state === "已登记" || state.startsWith("已登记") || (entry.key === "exchange" && venue !== "未确认");
      return `<article class="pc-standard-card"><div><b>${escape(entry.label)}</b><small>${escape(entry.note)}</small><small class="pc-standard-count">${mapped ? `${mapped} 个披露项有具体映射` : "当前报告尚无具体条款映射"}</small><button type="button" class="pc-standard-link" data-pc-standard-filter="standard-${escape(entry.key)}" aria-label="查看${escape(entry.label)}的映射项">查看映射</button></div><span class="pc-standard-status ${ready ? "ready" : "pending"}">${escape(state)}</span></article>`;
    }).join("");
    const standardFilterOptions = standardCatalog.map(entry => `<option value="standard-${escape(entry.key)}">${escape(entry.label)}</option>`).join("");
    const risks = summary.riskItems.length
      ? summary.riskItems.map(entry => `<button type="button" class="pc-risk-row" data-pc-item="${escape(entry.item.id)}"><span class="pc-risk-dot ${entry.filled ? "warning" : "empty"}"></span><span><b>${escape(entry.item.item)}</b><small>${entry.filled ? (entry.isConfirmed ? "含占位内容或证据待补" : "已生成，等待企业复核") : "尚未开始"}</small></span><i>查看</i></button>`).join("")
      : `<div class="pc-empty"><b>当前没有待处理风险</b><span>当报告存在未填、待复核或待核实内容时，会在这里集中显示。</span></div>`;
    const auditRows = summary.auditItems.length
      ? summary.auditItems.map(entry => {
        const statusText = entry.needs.length ? entry.needs.slice(0, 2).join(" · ") : "标准、指标与证据初步齐备";
        const tagText = [...entry.tags, ...entry.standardKeys.map(key => `standard-${key}`)].join(" ");
        const referenceText = entry.standardRefs.length ? entry.standardRefs.join(" · ") : "尚无具体条款记录";
        return `<button type="button" class="pc-audit-row" data-pc-item="${escape(entry.item.id)}" data-audit-tags="${escape(tagText)}"><span class="pc-audit-state ${entry.tags.includes("ready") ? "ready" : entry.tags.includes("missing-data") ? "empty" : "warning"}">${entry.tags.includes("ready") ? "可核查" : entry.tags.includes("missing-data") ? "待填" : "待补"}</span><span class="pc-audit-main"><b>${escape(entry.item.item)}</b><small>${escape(statusText)}</small><em>${entry.parts.standards.length} 标准 · ${entry.parts.metrics.length} 指标 · ${entry.parts.evidence.length} 证据</em><small class="pc-audit-reference" title="${escape(referenceText)}">${escape(referenceText)}</small></span><i>进入</i></button>`;
      }).join("")
      : `<div class="pc-empty"><b>暂无审计记录</b><span>完成填报或建立标准映射后，这里会显示下一步。</span></div>`;
    const venueOptions = venues.map(option => `<option value="${escape(option)}" ${option === venue ? "selected" : ""}>${escape(option)}</option>`).join("");
    return `<div class="pc-overview-overlay" id="pcOverviewOverlay"><section class="pc-overview-dialog" role="dialog" aria-modal="true" aria-labelledby="pcOverviewTitle"><header class="pc-overview-header"><div><span class="pc-eyebrow">REPORT CONTROL ROOM</span><h2 id="pcOverviewTitle">报告总览</h2><p>${escape(company)} · ${escape(year)} ${escape(period)} · 先看全局，再进入具体披露项</p></div><div class="pc-overview-actions"><button type="button" class="btn" data-pc-refresh>刷新</button><button type="button" class="btn" data-pc-close aria-label="关闭报告总览">关闭</button></div></header><div class="pc-overview-body"><section class="pc-overview-hero"><div><span class="pc-eyebrow">PROFESSIONAL CONTENT CHECK</span><h3>把标准、数据和证据放在同一张工作台上</h3><p>总览只统计当前报告已落地的信息；“规则库已纳入”不等同于企业已采用，上市地和编制依据请在正式披露前确认。</p></div><label class="pc-venue-field"><span>上市地 / 适用场景</span><select data-pc-venue aria-label="选择上市地或适用场景">${venueOptions}</select><small>用于提示适用的交易所可持续发展报告规则，不会自动替代人工判断。</small></label><div class="pc-profile-progress"><div><b>编制档案</b><strong>${summary.compilationCount}/${compilationTotal()}</strong><small>${summary.compilationCount === compilationTotal() ? "报告级口径已完整" : `还有 ${Math.max(compilationTotal() - summary.compilationCount, 0)} 项待补充`}</small></div><button type="button" class="btn" data-pc-open-profile>完善档案</button></div></section><section class="pc-kpi-grid"><article class="pc-kpi"><span>披露目录</span><b>${summary.total}</b><small>项模板事项</small></article><article class="pc-kpi ready"><span>已确认</span><b>${summary.confirmed}</b><small>项已完成复核</small></article><article class="pc-kpi warning"><span>待复核</span><b>${summary.review}</b><small>项已有内容待确认</small></article><article class="pc-kpi data"><span>数据准备</span><b>${summary.dataItems}</b><small>项已有结构化数据表 · ${summary.valueDataItems} 项已有值</small></article><article class="pc-kpi"><span>证据回链</span><b>${summary.evidenceItems}</b><small>项有标准/证据映射</small></article><article class="pc-kpi risk"><span>发布风险</span><b>${formalRisk}</b><small>待开始 ${summary.notStarted} · 占位/待确认 ${summary.placeholderCount}</small></article></section><div class="pc-overview-grid"><section class="pc-panel pc-chapters"><div class="pc-panel-head"><div><span class="pc-eyebrow">01 · COVERAGE</span><h3>章节完成度</h3></div><span class="pc-panel-note">已确认 / 总项数</span></div>${chapters || `<div class="pc-empty"><b>尚未读取模板目录</b><span>登录后会显示章节级完成度。</span></div>`}</section><section class="pc-panel pc-standards"><div class="pc-panel-head"><div><span class="pc-eyebrow">02 · FRAMEWORK REGISTER</span><h3>标准登记</h3></div><span class="pc-panel-note">适用性待确认</span></div><div class="pc-standard-list">${standards}</div></section><section class="pc-panel pc-data-panel"><div class="pc-panel-head"><div><span class="pc-eyebrow">03 · DATA & EVIDENCE</span><h3>数据与证据</h3></div><span class="pc-panel-note">用于内部审核</span></div><div class="pc-data-facts"><div><b>${summary.valueDataItems}</b><span>已有值的数据项</span></div><div><b>${summary.numericValues}</b><span>已识别数值</span></div><div><b>${summary.sourceCount}</b><span>报告资料</span></div><div><b>${summary.compilationCount}</b><span>编制依据记录</span></div></div><p class="pc-data-note">数据项应同时具备数值或描述、单位、统计期间、组织边界、计算方法和来源/复核责任；当前未填数值不会由系统补写。</p></section><section class="pc-panel pc-audit-panel"><div class="pc-panel-head"><div><span class="pc-eyebrow">04 · COVERAGE AUDIT</span><h3>标准 / 指标 / 证据清单</h3></div><span class="pc-panel-note" data-pc-audit-count>${summary.auditItems.length} 项待查看</span></div><div class="pc-audit-toolbar"><label>筛选<select data-pc-audit-filter aria-label="筛选标准指标证据清单"><option value="all">全部</option><option value="missing-data">待填数据</option><option value="missing-standard">待补标准</option><option value="missing-metric">待补指标</option><option value="missing-evidence">待补证据</option><option value="pending-review">待复核</option><option value="ready">可核查</option><optgroup label="按标准">${standardFilterOptions}</optgroup></select></label><span>点击条目进入原披露项</span></div><div class="pc-audit-list">${auditRows}</div><div class="pc-empty pc-audit-empty" data-pc-audit-empty hidden><b>当前筛选没有具体映射</b><span>可切换“全部”，或先在原披露项中补充标准映射。</span></div></section><section class="pc-panel pc-risks"><div class="pc-panel-head"><div><span class="pc-eyebrow">05 · REVIEW QUEUE</span><h3>优先处理</h3></div><span class="pc-panel-note">最多显示 7 项</span></div><div class="pc-risk-list">${risks}</div></section></div></div><footer class="pc-overview-footer"><span>专业化看板 · 仅作内部填报与复核辅助，不替代法规判断、董事会审议或外部鉴证。</span><button type="button" class="btn primary" data-pc-close>返回填报</button></footer></section></div>`;
  }

  const compilationLabels = {
    "report-overview": "报告编制说明（总述）", "report-scope": "报告范围", "report-period": "报告期间", "report-basis": "编制依据", "data-note": "数据说明",
    "principles-overview": "报告编制原则（总述）", "sustainability-context": "可持续发展背景", accuracy: "准确性", balance: "平衡性", clarity: "清晰性", quantification: "量化性", comparability: "可比性", completeness: "完整性", timeliness: "时效性", verifiability: "可验证性",
    "report-access": "报告获取方式", contact: "联系我们",
  };

  function renderCompilationDialog(savedFields = []) {
    const sourceFields = Array.isArray(savedFields) ? savedFields.filter(field => field && field.key) : [];
    const values = new Map(sourceFields.map(field => [String(field.key), field]));
    const fields = key => values.get(key) || { key, label: compilationLabels[key] || key, placeholder: `请依据企业已核实资料填写“${compilationLabels[key] || key}”。未确认的信息请明确标记待补充。`, content: "" };
    const groups = compilationGroups.map(group => `<section class="pc-profile-group"><div class="pc-profile-group-head"><h3>${escape(group.label)}</h3><span>${group.keys.length} 项</span></div><div class="pc-profile-fields">${group.keys.map(key => { const field = fields(key); return `<label class="pc-profile-field"><span>${escape(field.label || compilationLabels[key] || key)}</span><textarea data-pc-profile-field="${escape(key)}" maxlength="8000" placeholder="${escape(field.placeholder || "请依据企业已核实资料填写，未确认的信息请明确标记待补充。")}">${escape(field.content || "")}</textarea></label>`; }).join("")}</div></section>`).join("");
    return `<div class="pc-profile-overlay" id="pcProfileOverlay"><form class="pc-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="pcProfileTitle"><header class="pc-profile-header"><div><span class="pc-eyebrow">REPORT BASIS & DATA DICTIONARY</span><h2 id="pcProfileTitle">报告编制档案</h2><p>先固定主体、范围和口径，再进入逐项披露。</p></div><button type="button" class="btn" data-pc-profile-close aria-label="关闭报告编制档案">关闭</button></header><div class="pc-profile-body"><div class="pc-profile-notice"><b>填写边界</b><span>只记录企业已核实信息。上市地、标准适用性、目标值和数据结论仍需企业内部确认，不由系统代填。</span></div>${groups}</div><footer class="pc-profile-footer"><span>保存后会同步进入报告编制说明和预览/导出链路。</span><div><button type="button" class="btn" data-pc-profile-close>取消</button><button type="submit" class="btn primary" data-pc-profile-save>保存编制档案</button></div></footer></form></div>`;
  }

  async function openCompilation() {
    const id = reportId();
    if (!id) return notify("请先创建或选择一份报告", "error");
    $("#pcProfileOverlay")?.remove();
    document.body.insertAdjacentHTML("beforeend", `<div class="pc-profile-overlay" id="pcProfileOverlay"><section class="pc-profile-dialog pc-profile-loading" role="dialog" aria-modal="true" aria-label="报告编制档案"><div class="pc-loading-state"><span class="pc-loading-mark"></span><b>正在读取编制档案</b><span>加载报告范围、编制依据和数据说明…</span></div></section></div>`);
    try {
      const savedFields = await requestCompilation(id);
      const overlay = $("#pcProfileOverlay");
      if (!overlay) return;
      overlay.outerHTML = renderCompilationDialog(savedFields);
      const current = $("#pcProfileOverlay");
      const sourceFields = Array.isArray(savedFields) && savedFields.length ? savedFields : Object.entries(compilationLabels).map(([key, label]) => ({ key, label, content: "" }));
      current.querySelectorAll("[data-pc-profile-close]").forEach(button => button.addEventListener("click", () => current.remove()));
      current.addEventListener("click", event => { if (event.target === current) current.remove(); });
      current.querySelector("form")?.addEventListener("submit", async event => {
        event.preventDefault();
        const saveButton = current.querySelector("[data-pc-profile-save]");
        if (saveButton?.disabled) return;
        const values = new Map([...current.querySelectorAll("[data-pc-profile-field]")].map(field => [field.dataset.pcProfileField, field.value.trim()]));
        const fields = sourceFields.map(field => ({ key: field.key, label: field.label || compilationLabels[field.key] || field.key, content: values.has(String(field.key)) ? values.get(String(field.key)) : String(field.content || "") }));
        if (saveButton) { saveButton.disabled = true; saveButton.textContent = "保存中…"; }
        try {
          await saveCompilation(id, fields);
          current.remove();
          notify("报告编制档案已保存", "success");
        } catch (error) {
          if (saveButton) { saveButton.disabled = false; saveButton.textContent = "保存编制档案"; }
          notify(error.message, "error");
        }
      });
      current.querySelector("textarea")?.focus();
    } catch (error) {
      const overlay = $("#pcProfileOverlay");
      if (overlay) overlay.innerHTML = `<section class="pc-profile-dialog pc-profile-loading" role="dialog" aria-modal="true" aria-label="报告编制档案"><div class="pc-loading-state error"><b>暂时无法读取编制档案</b><span>${escape(error.message)}</span><div><button type="button" class="btn" data-pc-profile-close>关闭</button><button type="button" class="btn primary" data-pc-profile-retry>重试</button></div></div></section>`;
      const current = $("#pcProfileOverlay");
      current?.querySelector("[data-pc-profile-close]")?.addEventListener("click", () => current.remove());
      current?.querySelector("[data-pc-profile-retry]")?.addEventListener("click", () => { current.remove(); openCompilation(); });
    }
  }

  function itemFramework(item) {
    const title = text(item?.item);
    const metrics = (Array.isArray(item?.tableTemplate) ? item.tableTemplate : [])
      .map(row => text(row?.metric || row?.indicator || row?.name || row?.label))
      .filter(Boolean).slice(0, 8);
    if (/气候|碳|温室气体/iu.test(title)) return {
      label: "CLIMATE DISCLOSURE",
      title: "气候风险—行动—指标闭环",
      standards: "建议核对：基本准则 · 气候准则 · IFRS S2 · TCFD",
      fields: ["物理风险与转型风险", "短期 / 中期 / 长期", "情景假设与受影响资产", "财务影响与应对措施", "Scope 1 / 2 / 3", "基准年与目标进展"],
      sentence: "在[报告期]，公司识别[风险/机遇]，影响[资产/业务]；通过[管理措施]进行应对。Scope 1 / 2 / 3 为[待填]，组织边界、情景假设和财务影响为[待填]。",
    };
    if (/重要性|利益相关方|尽职调查/iu.test(title)) return {
      label: "MATERIALITY & DUE DILIGENCE",
      title: "双重重要性—沟通—尽调闭环",
      standards: "建议核对：基本准则 · GRI · 证监会治理准则",
      fields: ["影响重要性", "财务重要性", "议题清单与排序标准", "利益相关方与沟通频率", "尽职调查范围", "审议与复核记录"],
      sentence: "公司基于[业务/价值链范围]识别[议题]，通过[评价方法]评估影响重要性和财务重要性；经[审议主体]审议，重点议题为[待填]，沟通与尽调记录为[待填]。",
    };
    if (/治理|ESG治理|监督|董事会|机构|报告机制|决策|内部控制|风险管理/iu.test(title)) return {
      label: "GOVERNANCE DISCLOSURE",
      title: "董事会监督—管理层统筹—职能执行",
      standards: "建议核对：证监会《上市公司治理准则》 · 基本准则 · IFRS S1",
      fields: ["监督机构与责任边界", "人员构成与专业能力", "信息报告机制与频率", "战略/目标监督进展", "纳入决策与风险管理", "会议、考核或整改证据"],
      sentence: "公司由[监督机构]负责监督可持续发展相关事项，[管理层/职能部门]负责统筹和执行；报告期内完成[会议/报告/考核]，责任边界、频率和整改证据为[待填]。",
    };
    if (/数据表|指标|统计|排放|能源|水资源|污染|废弃物|员工|培训|研发|专利|安全|捐赠|志愿/iu.test(title)) return {
      label: "DATA QUALITY",
      title: "指标—口径—来源—复核",
      standards: "建议核对：基本准则 · GRI · SASB · 适用上市地规则",
      fields: ["报告期与对比期", "组织边界", "指标数值与单位", "计算方法与换算因子", "数据来源与责任部门", "异常、重述与变化原因", ...metrics],
      sentence: "报告期内，[指标]为[待填][单位]，统计期间为[待填]，组织边界为[待填]；数据来源为[台账/系统/凭证]，由[责任部门]复核，较上期变化原因及计算方法为[待填]。",
    };
    return {
      label: "DISCLOSURE FRAME",
      title: "结论—管理动作—数据口径—持续改进",
      standards: "建议核对：基本准则 · GRI / SASB（按行业确认）",
      fields: ["管理现状与范围", "责任主体与制度", "执行记录与绩效", "统计期间与组织边界", "单位、来源与复核责任", "下一阶段改进安排", ...metrics],
      sentence: "报告期内，公司围绕[议题]采取[管理措施]，覆盖[范围]并取得[经核实的结果]；相关数据的期间、边界、单位、来源和复核责任为[待填]，下一阶段将[改进安排]。",
    };
  }

  function currentPageChecks() {
    const editor = $("#editor");
    const contextValues = [...document.querySelectorAll("#main .contextInput")].map(input => input.value).filter(hasValue);
    const tableValueInputs = [...document.querySelectorAll("#main .data-table-block input[data-column]")]
      .filter(input => !/^metric$/iu.test(input.dataset.column || ""));
    const dataValues = tableValueInputs.map(input => input.value).filter(hasValue);
    const notes = tableValueInputs.filter(input => /^(?:note|series|unit)$/iu.test(input.dataset.column || "")).map(input => input.value).filter(hasValue);
    return [
      { label: "正文", ready: hasValue(editor?.value), hint: "形成结论、管理动作和改进安排" },
      { label: "企业事实", ready: contextValues.length > 0, hint: "补充实际情况、制度措施和责任范围" },
      { label: "数据值 / 描述", ready: dataValues.length > 0, hint: "填写经复核的数值、描述或不适用原因" },
      { label: "口径 / 来源", ready: notes.length > 0 || hasValue($(".contextInput[data-key=\"data\"]")?.value), hint: "补充期间、边界、单位、来源与复核责任" },
    ];
  }

  function renderPageChecks() {
    const host = $("[data-pc-checks]");
    if (!host) return;
    const checks = currentPageChecks();
    const pending = checks.filter(check => !check.ready);
    host.innerHTML = checks.map(check => `<div class="pc-check-row"><span class="pc-check-mark ${check.ready ? "ready" : "pending"}">${check.ready ? "✓" : "!"}</span><span><b>${escape(check.label)}</b><small>${check.ready ? "当前页面已具备" : escape(check.hint)}</small></span><em>${check.ready ? "已具备" : "待补充"}</em></div>`).join("");
    const note = $("[data-pc-check-summary]");
    if (note) note.textContent = pending.length ? `下一步：${pending[0].hint}` : "当前页面的基础填报信息已具备，可预览报告。";
  }

  function notify(message, type = "info") {
    const node = document.createElement("div");
    node.className = `toast ${type}`;
    node.textContent = message;
    document.body.append(node);
    setTimeout(() => node.remove(), type === "error" ? 5000 : 2600);
  }

  async function openOverview() {
    const id = reportId();
    if (!id) return notify("请先创建或选择一份报告", "error");
    const existing = $("#pcOverviewOverlay");
    if (existing) existing.remove();
    document.body.insertAdjacentHTML("beforeend", `<div class="pc-overview-overlay" id="pcOverviewOverlay"><section class="pc-overview-dialog pc-overview-loading" role="dialog" aria-modal="true" aria-label="报告总览"><div class="pc-loading-state"><span class="pc-loading-mark"></span><b>正在读取报告数据</b><span>汇总已填写目录、数据表和标准映射…</span></div></section></div>`);
    try {
      const summary = summarize(await requestPreview(id));
      const overlay = $("#pcOverviewOverlay");
      if (!overlay) return;
      overlay.outerHTML = render(summary);
      const current = $("#pcOverviewOverlay");
      current.querySelectorAll(".pc-audit-panel,.pc-risks,.pc-kpi.warning,.pc-kpi.risk").forEach(node => node.remove());
      const filledKpi = current.querySelector(".pc-kpi.ready");
      if (filledKpi) filledKpi.innerHTML = `<span>已填写</span><b>${summary.filled}</b><small>项进入报告正文</small>`;
      current.querySelector(".pc-panel-note")?.replaceChildren(document.createTextNode("已填写 / 总项数"));
      current.querySelectorAll(".pc-chapter-row").forEach((node, index) => {
        const chapter = summary.chapters[index];
        if (!chapter) return;
        const detail = node.querySelector(".pc-chapter-name span");
        if (detail) detail.textContent = `${chapter.filled}/${chapter.total} 已填写 · ${chapter.data} 项有数据表`;
        const meter = node.querySelector(".pc-chapter-meter");
        if (meter) meter.innerHTML = progressBar(chapter.filled, chapter.total);
      });
      const dataPanelNote = current.querySelector(".pc-data-panel .pc-panel-note");
      if (dataPanelNote) dataPanelNote.textContent = "数据概览";
      const footer = current.querySelector(".pc-overview-footer span");
      if (footer) footer.textContent = "报告预览直接使用已填写的披露项；未填写项目不会出现在最终报告中。";
      const standards = current.querySelector(".pc-standards .pc-panel-note");
      if (standards) standards.textContent = "标准登记信息";
      const heroText = current.querySelector(".pc-overview-hero p");
      if (heroText) heroText.textContent = "总览仅统计当前报告已填写的信息；标准登记不等于企业已采纳相应编制依据。";
      const close = () => current?.remove();
      current.querySelectorAll("[data-pc-close]").forEach(button => button.onclick = close);
      current.querySelector("[data-pc-refresh]")?.addEventListener("click", () => { close(); openOverview(); });
      current.addEventListener("click", event => {
        if (event.target === current) close();
        const itemButton = event.target.closest("[data-pc-item]");
        if (itemButton && typeof window.chengjianNavigateToItem === "function") { close(); window.chengjianNavigateToItem(itemButton.dataset.pcItem); }
      });
      current.querySelector("[data-pc-venue]")?.addEventListener("change", event => {
        localStorage.setItem(venueKey(id), event.target.value);
        notify("上市地选择已保存，仅用于标准登记提示", "success");
      });
      const auditFilter = current.querySelector("[data-pc-audit-filter]");
      const auditCount = current.querySelector("[data-pc-audit-count]");
      const applyAuditFilter = value => {
        let visible = 0;
        const auditRows = current.querySelectorAll(".pc-audit-row");
        auditRows.forEach(row => {
          const show = value === "all" || row.dataset.auditTags.split(" ").includes(value);
          row.hidden = !show;
          if (show) visible += 1;
        });
        if (auditCount) auditCount.textContent = `${visible} 项显示中`;
        const empty = current.querySelector("[data-pc-audit-empty]");
        if (empty) empty.hidden = auditRows.length === 0 || visible > 0;
      };
      auditFilter?.addEventListener("change", event => applyAuditFilter(event.target.value));
      applyAuditFilter(auditFilter?.value || "all");
      current.querySelectorAll("[data-pc-standard-filter]").forEach(button => button.addEventListener("click", event => {
        const filter = event.currentTarget.dataset.pcStandardFilter;
        if (auditFilter && filter) {
          auditFilter.value = filter;
          applyAuditFilter(filter);
          current.querySelector(".pc-audit-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }));
      current.querySelector("[data-pc-close]")?.focus();
    } catch (error) {
      const overlay = $("#pcOverviewOverlay");
      if (overlay) overlay.innerHTML = `<section class="pc-overview-dialog pc-overview-loading" role="dialog" aria-modal="true" aria-label="报告总览"><div class="pc-loading-state error"><b>暂时无法读取报告总览</b><span>${escape(error.message)}</span><div><button type="button" class="btn" data-pc-close>关闭</button><button type="button" class="btn primary" data-pc-retry>重试</button></div></div></section>`;
      const current = $("#pcOverviewOverlay");
      current?.querySelector("[data-pc-close]")?.addEventListener("click", () => current.remove());
      current?.querySelector("[data-pc-retry]")?.addEventListener("click", () => { current.remove(); openOverview(); });
    }
  }

  function mountButton() {
    const actions = $(".top-actions");
    if (!actions) return;
    if (!$("#professionalOverview")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn ghost professional-overview-button";
      button.id = "professionalOverview";
      button.textContent = "报告总览";
      button.title = "查看标准、数据、证据与复核状态";
      button.onclick = openOverview;
      actions.insertBefore(button, actions.firstElementChild);
    }
  }

  window.addEventListener("chengjian:ready", () => setTimeout(mountButton, 40));
  window.addEventListener("load", () => setTimeout(mountButton, 120));
  setTimeout(mountButton, 200);
})();
