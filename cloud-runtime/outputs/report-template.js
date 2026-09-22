(() => {
  const palette = {
    ink: "#17332f",
    muted: "#536b65",
    line: "#d9e7e2",
    brand: "#126b63",
    deep: "#0d4f49",
    pale: "#eaf5f1",
    paper: "#ffffff",
    ground: "#edf3f1",
    amber: "#c48a28",
    danger: "#a34e42",
  };

  const chapterThemes = {
    "报告编制说明": { code: "00", en: "REPORT PROFILE", color: "#176b63", slogan: "先定口径，再谈影响", intro: "界定报告主体、期间、边界与编制基础，为后续披露提供统一口径。" },
    "议题重要性评估": { code: "01", en: "MATERIALITY", color: "#c78d2d", slogan: "把重要的事说清楚", intro: "识别利益相关方关注重点，评估可持续发展影响、风险和机遇。" },
    "公司ESG治理安排": { code: "02", en: "ESG GOVERNANCE", color: "#4d6fba", slogan: "让责任进入决策链", intro: "建立由董事会监督、管理层推进、职能部门协同的可持续发展治理机制。" },
    "环境维度议题": { code: "03", en: "ENVIRONMENT", color: "#17815f", slogan: "以更少资源创造更多价值", intro: "围绕能源、资源、排放、气候与循环经济，呈现环境管理行动与绩效。" },
    "社会维度议题": { code: "04", en: "SOCIAL", color: "#c66d4b", slogan: "与员工、伙伴和社区共益", intro: "关注员工权益、健康安全、人才发展、产品责任、供应链与社区影响。" },
    "可持续发展治理": { code: "05", en: "BUSINESS CONDUCT", color: "#765f8f", slogan: "把合规做成长期竞争力", intro: "通过商业道德、反腐败、公平竞争与内部控制，夯实负责任经营基础。" },
    "ESG数据表和附注": { code: "06", en: "ESG DATA", color: "#4c7180", slogan: "让每一个数字都有出处", intro: "集中呈现可比较、可追溯的关键绩效数据及其统计口径。" },
    "指标索引与鉴证": { code: "07", en: "INDEX & ASSURANCE", color: "#56616f", slogan: "以透明赢得信任", intro: "映射适用披露框架，并说明数据审阅、鉴证和质量控制情况。" },
  };
  const VISIBLE_CITATIONS = false;

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);

  const placeholderPattern = /【(?:待补充|待确认|待核验|请填写)[^】]*】/g;
  const hasMissing = value => /【(?:待补充|待确认|待核验|请填写)[^】]*】/.test(String(value || "")) || /(?:企业|公司名称)[：:]\s*未填写/.test(String(value || ""));
  const highlightMissing = value => escapeHtml(value).replace(placeholderPattern, token => `<mark class="missing-token">${token}</mark>`);
  const rowHasMissing = row => hasMissing(`${row?.content || ""}\n${JSON.stringify(row?.table_data || row?.table || {})}`);
  const cleanReaderText = value => {
    const lines = String(value ?? "").replace(/\{\{\s*cite\s*:\s*[^{}]+\s*\}\}/giu, "").replace(/\r\n?/gu, "\n").split("\n");
    while (lines.length && !lines[0].trim()) lines.shift();
    if (lines.length && /^(?:报告年度|填报年度|披露年度|报告年份)\s*[：:]\s*(?:19|20)\d{2}(?:\s*(?:年度|年))?(?:\s*(?:报告期间|期间)\s*[：:]\s*[^。；;]*)?$/u.test(lines[0].trim())) lines.shift();
    while (lines.length && !lines[0].trim()) lines.shift();
    return lines.join("\n").replace(/[ \t]+\n/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  };

  function paragraphBlocks(value) {
    const source = cleanReaderText(value);
    if (!source) return [];
    const initial = source.split(/\n{2,}|\n/).map(text => text.trim()).filter(Boolean);
    const output = [];
    for (const block of initial) {
      if (block.length <= 430) { output.push(block); continue; }
      const sentences = block.match(/[^。！？；]+[。！？；]?/g) || [block];
      let current = "";
      for (const sentence of sentences) {
        if (current && current.length + sentence.length > 360) { output.push(current.trim()); current = ""; }
        current += sentence;
      }
      if (current.trim()) output.push(current.trim());
    }
    return output;
  }

  function renderParagraphs(value) {
    let paragraphIndex = 0;
    return paragraphBlocks(value).map(text => {
      const point = text.match(/^(?:[-•·]|\d+[、.])\s*(.+)$/);
      if (point) return `<div class="point-row"><span></span><p style="margin:0;text-indent:0">${highlightMissing(point[1])}</p></div>`;
      return `<p style="margin:0;text-indent:2em"${paragraphIndex++ === 0 ? ' class="lead"' : ""}>${highlightMissing(text)}</p>`;
    }).join("");
  }

  // Reader-facing citation layer. The server stores source metadata in a
  // citation bundle; the formal report only shows sentence-end superscripts
  // and concise footnotes. Legacy rows without a bundle keep the old renderer.
  function citationBundleFor(row) {
    if (!VISIBLE_CITATIONS) return null;
    const raw = row?.citation_bundle ?? row?.citationBundle ?? row?.citation_payload ?? row?.citationPayload;
    if (!raw) return null;
    if (typeof raw === "string") {
      try { return JSON.parse(raw); } catch { return null; }
    }
    return raw && typeof raw === "object" ? raw : null;
  }

  function citationEntriesFor(bundle) {
    if (!bundle || typeof bundle !== "object") return [];
    const entries = bundle.citations || bundle.citation_registry || bundle.citationRegistry || bundle.references || [];
    return Array.isArray(entries) ? entries : [];
  }

  function citationIdOf(entry) {
    if (entry === undefined || entry === null) return "";
    if (typeof entry !== "object") return String(entry).trim();
    return String(entry.id ?? entry.citation_id ?? entry.citationId ?? entry.reference_id ?? entry.referenceId ?? "").trim();
  }

  function citationFootnoteText(entry, id) {
    if (!entry || typeof entry !== "object") return `引用资料 ${id}`;
    const label = String(entry.display_text ?? entry.displayText ?? entry.footnote_text ?? entry.footnoteText ?? entry.label ?? entry.title ?? entry.source_title ?? entry.sourceTitle ?? entry.name ?? "引用资料").trim();
    const locator = [
      entry.standard_id || entry.standardId,
      entry.clause_id || entry.clauseId,
      entry.page || entry.page_no || entry.pageNo || entry.page_number || entry.pageNumber ? `第${entry.page || entry.page_no || entry.pageNo || entry.page_number || entry.pageNumber}页` : "",
    ].filter(Boolean).join("，");
    const excerpt = String(entry.excerpt ?? entry.snippet ?? entry.clause_text ?? entry.clauseText ?? "").replace(/\s+/gu, " ").trim().slice(0, 280);
    return [label || `引用资料 ${id}`, locator, excerpt ? `“${excerpt}”` : ""].filter(Boolean).join("，");
  }

  function renderCitationContent(row) {
    const bundle = citationBundleFor(row);
    if (!bundle) return { html: "", footnotes: "" };
    const body = String(bundle.body ?? bundle.content ?? bundle.text ?? row?.content ?? "").replace(/\r/gu, "").trim();
    if (!body) return { html: "", footnotes: "" };
    const entries = citationEntriesFor(bundle);
    const byId = new Map(entries.map(entry => [citationIdOf(entry), entry]).filter(([id]) => id));
    const numberById = new Map();
    const markerPattern = /\{\{\s*cite\s*:\s*([^{}\s]+)\s*\}\}/giu;
    for (const match of body.matchAll(markerPattern)) {
      const id = String(match[1] || "").trim();
      const entry = byId.get(id);
      if (entry && entry.visible !== false && !numberById.has(id)) numberById.set(id, numberById.size + 1);
    }
    const renderInline = value => {
      markerPattern.lastIndex = 0;
      let cursor = 0;
      let output = "";
      for (const match of String(value).matchAll(markerPattern)) {
        output += highlightMissing(String(value).slice(cursor, match.index));
        const id = String(match[1] || "").trim();
        const number = numberById.get(id);
        if (number) output += `<sup class="citation-marker"><a href="#citation-fn-${number}" aria-label="脚注 ${number}">${number}</a></sup>`;
        else if (!byId.has(id)) output += `<sup class="citation-marker citation-missing" title="引用待补" aria-label="引用待补">?</sup>`;
        cursor = match.index + match[0].length;
      }
      return output + highlightMissing(String(value).slice(cursor));
    };
    let paragraphIndex = 0;
    const html = paragraphBlocks(body).map(text => {
      const point = text.match(/^(?:[-•·]|\d+[、.])\s*(.+)$/);
      if (point) return `<div class="point-row"><span></span><p>${renderInline(point[1])}</p></div>`;
      return `<p${paragraphIndex++ === 0 ? ' class="lead"' : ""}>${renderInline(text)}</p>`;
    }).join("");
    const footnotes = [...numberById.entries()].map(([id, number]) => `<li id="citation-fn-${number}"><span class="footnote-number">${number}</span> ${escapeHtml(citationFootnoteText(byId.get(id), id))}</li>`).join("");
    return { html, footnotes: footnotes ? `<aside class="item-footnotes" aria-label="注释"><div class="footnote-title">注释</div><ol>${footnotes}</ol></aside>` : "" };
  }

  function meaningfulRows(table) {
    return (table?.rows || []).filter(row => Object.values(row || {}).some(value => String(value ?? "").trim()));
  }

  function tableList(row) {
    const payload = row?.table_data || row?.table || {};
    return Array.isArray(payload?.tables) && payload.tables.length ? payload.tables : (payload?.columns ? [payload] : []);
  }

  const firstText = (row, keys) => {
    for (const key of keys) {
      const text = String(row?.[key] ?? "").trim();
      if (text) return text;
    }
    return "";
  };
  const tableRowLabel = row => firstText(row, ["metric", "indicator", "item", "name"]);
  const tableRowValue = row => firstText(row, ["value", "val"]);
  const rowHasEmptyMetric = row => tableList(row).some(table => meaningfulRows(table).some(tableRow => tableRowLabel(tableRow) && !tableRowValue(tableRow)));
  function rowReviewStatus(row) {
    const raw = String(row?.review_status ?? row?.reviewStatus ?? "draft").trim().toLowerCase();
    if (raw === "approved" || raw === "confirmed" || raw === "published") return "approved";
    if (raw === "pending_review" || raw === "pending" || raw === "review") return "pending";
    return "draft";
  }
  function renderItemStatus(row, missing) {
    const status = rowReviewStatus(row);
    if (status === "pending") return '<em class="item-status pending">待审核</em>';
    if (status === "draft") return '<em class="item-status draft">草稿</em>';
    if (missing || rowHasEmptyMetric(row)) return '<em class="item-status warn">需复核</em>';
    return "";
  }

  // Optional industry-coverage contract. These fields are deliberately kept
  // additive: reports that do not supply coverage metadata render exactly as
  // before, while filtered exports can still retain the structured references.
  function coverageField(source, names) {
    if (!source || typeof source !== "object") return undefined;
    for (const name of names) {
      const value = source[name];
      if (value !== undefined && value !== null && String(value).trim() !== "") return value;
    }
    return undefined;
  }

  function coverageItems(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object" && Array.isArray(value.items)) return value.items;
    return value === undefined || value === null || value === "" ? [] : [value];
  }

  function formatCoverageItem(value, kind) {
    if (value === undefined || value === null) return "";
    if (typeof value !== "object") {
      const text = String(value).trim();
      return kind === "evidence" && text ? (/^E(?:[-_]?\d)/i.test(text) ? text : `E${text}`).slice(0, 320) : text.slice(0, 240);
    }
    if (kind === "evidence") {
      const id = coverageField(value, ["evidence_id", "evidenceId", "id"]);
      const source = coverageField(value, ["report_source_id", "reportSourceId", "source_id", "sourceId"]);
      const page = coverageField(value, ["page_number", "pageNumber", "page_idx", "pageIdx"]);
      const section = coverageField(value, ["section_heading", "sectionHeading", "table_reference", "tableReference"]);
      const locator = coverageField(value, ["locator", "anchor", "label", "name"]);
      const evidenceId = id ? (/^E(?:[-_]?\d)/i.test(String(id)) ? String(id) : `E${id}`) : "";
      return [evidenceId, source ? `来源 ${source}` : "", page !== undefined ? `第 ${page} 页` : "", section || "", locator || ""].filter(Boolean).join(" · ").slice(0, 320);
    }
    const code = coverageField(value, ["code", "id", "standard_id", "standardId", "metric_code", "metricCode", "industry_code", "industryCode"]);
    const name = coverageField(value, ["name", "label", "title", "standard_name", "standardName", "metric_name", "metricName", "industry_name", "industryName"]);
    const unit = kind === "metric" ? coverageField(value, ["unit", "uom"]) : undefined;
    return [code && name && String(code) !== String(name) ? code : "", name || code || "", unit ? `单位 ${unit}` : ""].filter(Boolean).join(" · ").slice(0, 240);
  }

  function formatCoverageList(value, kind) {
    return coverageItems(value).map(item => formatCoverageItem(item, kind)).filter(Boolean);
  }

  function normalizeCoverageEntry(source = {}) {
    const nested = source.coverage && typeof source.coverage === "object" && !Array.isArray(source.coverage) ? source.coverage : source;
    const industryValue = coverageField(nested, ["industry", "industry_name", "industryName", "sector", "sector_name", "sectorName"]);
    const standardsValue = coverageField(nested, ["standards", "standard", "standard_names", "standardNames", "frameworks"]);
    const metricsValue = coverageField(nested, ["key_metrics", "keyMetrics", "metrics", "preferred_kpis", "preferredKpis"]);
    const evidenceValue = coverageField(nested, ["evidence", "evidence_refs", "evidenceRefs", "evidence_ids", "evidenceIds", "source_ids", "sourceIds"]);
    return {
      industry: formatCoverageList(industryValue, "industry").join("、"),
      standards: formatCoverageList(standardsValue, "standard").join("、"),
      metrics: formatCoverageList(metricsValue, "metric").join("、"),
      evidence: formatCoverageList(evidenceValue, "evidence").join("；"),
    };
  }

  function hasCoverage(entry) {
    return Boolean(entry && Object.values(entry).some(value => String(value || "").trim()));
  }

  function coverageRows(value) {
    const rows = Array.isArray(value) ? value : (Array.isArray(value?.rows) ? value.rows : (value ? [value] : []));
    return rows.map(normalizeCoverageEntry).filter(hasCoverage);
  }

  function coverageAttributes(row) {
    const entry = normalizeCoverageEntry(row);
    if (!hasCoverage(entry)) return "";
    return ` data-coverage-schema="esg-coverage-v1" data-industry="${escapeHtml(entry.industry)}" data-standards="${escapeHtml(entry.standards)}" data-key-metrics="${escapeHtml(entry.metrics)}" data-evidence-refs="${escapeHtml(entry.evidence)}" data-coverage-json='${escapeHtml(JSON.stringify(entry))}'`;
  }

  function renderCoverageTags(row) {
    const entry = normalizeCoverageEntry(row);
    if (!hasCoverage(entry)) return "";
    const items = [
      ["行业", entry.industry, "IND"],
      ["标准", entry.standards, "STD"],
      ["指标", entry.metrics, "KPI"],
      ["证据", entry.evidence, "EVD"],
    ].filter(([, value]) => String(value || "").trim());
    return `<div class="coverage-tags" aria-label="行业、标准、指标与证据映射">${items.map(([label, value, code]) => `<span class="coverage-tag coverage-${code.toLowerCase()}" title="${escapeHtml(value)}"><i>${code}</i><b>${label}</b><em>${escapeHtml(String(value).slice(0, 88))}${String(value).length > 88 ? "…" : ""}</em></span>`).join("")}</div>`;
  }

  function renderCoverageMatrix(value, meta = {}) {
    const rows = coverageRows(value);
    if (!rows.length) return "";
    const tableRows = rows.map(row => `<tr><td>${escapeHtml(row.industry || "—")}</td><td>${escapeHtml(row.standards || "—")}</td><td>${escapeHtml(row.metrics || "—")}</td><td>${escapeHtml(row.evidence || "—")}</td></tr>`).join("");
    return `<section class="chapter-content coverage-matrix-content" style="--chapter:${palette.brand}">
      <div class="chapter-ribbon"><span>澄见 ESG <small>CHENGJIAN ESG</small></span><em>${escapeHtml(meta.company || "企业可持续发展报告")}</em></div>
      <header class="running-chapter"><span>CM</span><b>行业覆盖矩阵</b><small>INDUSTRY COVERAGE</small></header>
      <section class="report-table-block is-long"><div class="table-title"><span>COVERAGE MATRIX</span><b>行业、适用标准、关键指标与证据回链</b><em>${rows.length} 条映射</em></div>
        <div class="table-scroll"><table><thead><tr><th>行业</th><th>适用标准</th><th>关键指标</th><th>证据回链</th></tr></thead><tbody>${tableRows}</tbody></table></div>
      </section>
    </section>`;
  }

  const rowHasData = row => Boolean(
    String(row?.content || "").trim()
    || String(citationBundleFor(row)?.body || "").trim()
    || tableList(row).some(table => meaningfulRows(table).length)
    || (Array.isArray(row?.assets) && row.assets.length)
  );

  function metricsFromTable(table, limit = 4) {
    const columns = Array.isArray(table?.columns) ? table.columns : [];
    const rows = meaningfulRows(table);
    const byPattern = pattern => columns.find(column => pattern.test(`${column.key || ""} ${column.label || ""}`));
    const labelColumn = byPattern(/metric|indicator|指标|项目|名称/i) || columns[0];
    const valueColumn = byPattern(/^value\b|数值|报告期|本年|当期|数量|金额|比例|率|20\d{2}/i) || columns[1];
    const unitColumn = byPattern(/^unit\b|单位/i);
    if (!labelColumn || !valueColumn || labelColumn.key === valueColumn.key) return [];
    return rows.map(row => ({
      label: String(row?.[labelColumn.key] || "").trim(),
      value: String(row?.[valueColumn.key] || "").trim(),
      unit: unitColumn ? String(row?.[unitColumn.key] || "").trim() : "",
    })).filter(metric => metric.label && metric.value && metric.value.length <= 24 && /\d|%|—/.test(metric.value) && !hasMissing(metric.value)).slice(0, limit);
  }

  function metricsFromRows(rows, limit = 4) {
    const metrics = rows.flatMap(row => tableList(row).flatMap(table => metricsFromTable(table, limit)));
    const seen = new Set();
    return metrics.filter(metric => {
      const key = `${metric.label}|${metric.value}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, limit);
  }

  function renderMetricCards(metrics, className = "metric-cards") {
    if (!metrics.length) return "";
    return `<div class="${className}">${metrics.map(metric => `<div class="metric-card"><span>${escapeHtml(metric.label)}</span><b>${escapeHtml(metric.value)}</b><small>${escapeHtml(metric.unit)}</small></div>`).join("")}</div>`;
  }

  function renderTableMeta(table) {
    const meta = table?.metadata && typeof table.metadata === "object" && !Array.isArray(table.metadata) ? { ...table, ...table.metadata } : table;
    const items = [
      ["期间", coverageField(meta, ["period", "report_period", "reportPeriod", "year", "年度"])],
      ["单位", coverageField(meta, ["unit", "uom", "单位"])],
      ["口径", coverageField(meta, ["scope", "boundary", "caliber", "methodology", "口径"])],
      ["来源", coverageField(meta, ["source", "source_name", "sourceName", "source_document", "sourceDocument"])],
    ].filter(([, value]) => value !== undefined && value !== null && String(value).trim());
    if (!items.length) return "";
    return `<div class="table-meta" aria-label="数据表元数据">${items.map(([label, value]) => `<span><b>${label}</b><em>${escapeHtml(String(value).slice(0, 96))}${String(value).length > 96 ? "…" : ""}</em></span>`).join("")}</div>`;
  }

  function renderTable(table, chapterCode, seq, isDisclosure = false) {
    const columns = Array.isArray(table?.columns) ? table.columns : [];
    const rows = meaningfulRows(table);
    if (!columns.length || !rows.length) return "";
    const metrics = metricsFromTable(table);
    const tableNumber = `表 ${chapterCode}-${String((seq ? ++seq.table : 0) || 1).padStart(2, "0")}`;
    const columnClass = column => {
      const label = `${column?.key || ""} ${column?.label || ""}`;
      if (/备注|口径|说明|来源|注释/u.test(label)) return "text-column";
      if (/^unit\b|单位/u.test(label)) return "unit-column";
      if (/^value\b|数值|报告期|本年|本期|当期|数量|金额|比例|占比|强度|率|20\d{2}/iu.test(label)) return "numeric-column";
      return "";
    };
    const chunkSize = rows.length > 18 ? 18 : rows.length;
    const chunks = [];
    for (let index = 0; index < rows.length; index += chunkSize) chunks.push(rows.slice(index, index + chunkSize));
    return chunks.map((chunk, chunkIndex) => {
      const continuation = chunks.length > 1 && chunkIndex > 0;
      const suffix = chunks.length > 1 ? (chunkIndex === 0 ? "（首表）" : `（续表 ${chunkIndex}）`) : "";
      const currentNumber = chunks.length > 1 ? `${tableNumber} · ${chunkIndex === 0 ? "首表" : `续表 ${chunkIndex}`}` : tableNumber;
      return `<section class="report-table-block${chunk.length > 10 ? " is-long" : ""}${continuation ? " is-continuation" : ""}">
        <div class="table-title"><span>DATA TABLE</span><b>${escapeHtml(`${table.name || "数据表"}${suffix}`)}</b><em>${currentNumber}</em></div>
        ${chunkIndex === 0 ? `${renderTableMeta(table)}${renderMetricCards(metrics, "table-kpis")}` : ""}
        <div class="table-scroll"><table><thead><tr>${columns.map(column => `<th class="${columnClass(column)}">${escapeHtml(column.label || column.key)}</th>`).join("")}</tr></thead>
        <tbody>${chunk.map(row => `<tr>${columns.map((column, columnIndex) => { const raw = row?.[column.key]; const blank = raw === undefined || raw === null || !String(raw).trim(); const value = blank ? (isDisclosure ? "—" : (columnIndex === 1 || /numeric-column/u.test(columnClass(column)) ? "待填" : "—")) : String(raw); const emptyClass = blank ? " empty-cell" : ""; const missingClass = !isDisclosure && hasMissing(value) ? " missing-cell" : ""; const rendered = blank ? `<span class="cell-empty">${value}</span>` : (isDisclosure ? escapeHtml(value) : highlightMissing(value)); return `<td class="${columnClass(column)}${emptyClass}${missingClass}">${rendered}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
      </section>`;
    }).join("");
  }

  function renderTables(row, chapterCode, seq, isDisclosure = false) {
    return tableList(row).map(table => renderTable(table, chapterCode, seq, isDisclosure)).join("");
  }

  const assetName = type => ({ chart: "统计图", flowchart: "流程图", visual: "章节配图" })[type] || "章节视觉";
  function renderAssets(row, chapterCode, seq) {
    const assets = row.assets || [];
    if (!assets.length) return "";
    return `<div class="visual-gallery visual-count-${Math.min(assets.length, 3)}">${assets.map(asset => {
      const source = String(asset.data_url || asset.dataUrl || "").trim();
      const label = assetName(asset.asset_type || asset.assetType);
      const figureNumber = seq ? `图 ${chapterCode}-${String(++seq.figure).padStart(2, "0")}` : "";
      const visual = source
        ? `<img src="${escapeHtml(source)}" alt="${escapeHtml(label)}">`
        : `<div class="figure-placeholder"><span>${escapeHtml(label)}</span><small>待补充视觉资料</small></div>`;
      return `<figure class="report-figure">
        <div class="figure-frame">${visual}</div>
        <figcaption><span>${figureNumber ? `${figureNumber} · ` : ""}${escapeHtml(label)}</span><small>${source ? "来源：企业填报系统已确认内容" : "状态：尚未上传素材"}</small></figcaption>
      </figure>`;
    }).join("")}</div>`;
  }

  function groupRows(rows) {
    const chapters = [];
    for (const row of rows) {
      let chapter = chapters.at(-1);
      if (!chapter || chapter.name !== row.l1) {
        chapter = { name: row.l1 || "其他披露", topics: [] };
        chapters.push(chapter);
      }
      let topic = chapter.topics.at(-1);
      if (!topic || topic.name !== row.l2) {
        topic = { name: row.l2 || "专题披露", items: [] };
        chapter.topics.push(topic);
      }
      topic.items.push(row);
    }
    return chapters;
  }

  function themeFor(name, index) {
    return chapterThemes[name] || { code: String(index + 1).padStart(2, "0"), en: "SUSTAINABILITY", color: palette.brand, slogan: "把行动转化为可持续价值", intro: "围绕企业可持续发展管理与绩效，呈现本章节的重要信息。" };
  }

  function renderItem(row, chapterCode, topicIndex, itemIndex, seq, isDisclosure = false) {
    const itemNumber = `${chapterCode}.${String(topicIndex + 1).padStart(2, "0")}.${String(itemIndex + 1).padStart(2, "0")}`;
    const missing = rowHasMissing(row);
    const emptyMetric = rowHasEmptyMetric(row);
    const qualityHints = isDisclosure ? "" : [missing ? "占位符" : "", emptyMetric ? "指标空值" : ""].filter(Boolean).join(" · ");
    const visuals = renderAssets(row, chapterCode, seq);
    const tables = renderTables(row, chapterCode, seq, isDisclosure);
    const layout = visuals ? " visual-story" : tables ? " data-story" : String(row.content || "").length > 760 ? " long-read" : "";
    const citationContent = renderCitationContent(row);
    const copy = citationContent.html || renderParagraphs(row.content) || (isDisclosure
      ? `<p class="empty-copy"><span>未披露</span>该披露项在当前报告期无经确认的披露内容。</p>`
      : `<p class="empty-copy"><span>正文待补充</span>该披露项尚未填写正文，请补充事实说明、统计期间、适用边界和数据来源。</p>`);
    return `<article class="disclosure-item${!isDisclosure && missing ? " has-missing" : ""}${itemIndex === 0 ? " feature-item" : ""}${layout}"${coverageAttributes(row)}>
      <header class="item-head"><span>${itemNumber}</span><h3>${escapeHtml(row.item_title || row.item || "披露事项")}${qualityHints ? `<small class="item-quality-note">${escapeHtml(qualityHints)}</small>` : ""}</h3>${isDisclosure ? "" : renderItemStatus(row, missing)}</header>
      ${isDisclosure ? "" : renderCoverageTags(row)}
      <div class="item-layout"><div class="item-copy">${copy}${citationContent.footnotes}</div>${visuals}</div>
      ${tables}
    </article>`;
  }

  function renderChapter(chapter, chapterIndex, allChapters = [], meta = {}, isDisclosure = false) {
    const theme = themeFor(chapter.name, chapterIndex);
    const isAppendix = /ESG数据表和附注|指标索引与鉴证/u.test(chapter.name);
    const itemCount = chapter.topics.reduce((count, topic) => count + topic.items.length, 0);
    const chapterRows = chapter.topics.flatMap(topic => topic.items);
    const metrics = metricsFromRows(chapterRows);
    const chapterVisual = chapterRows.flatMap(row => row.assets || []).find(asset => (asset.asset_type || asset.assetType) === "visual" && String(asset.data_url || asset.dataUrl || "").trim());
    const chapterIssueCount = chapterRows.filter(row => rowReviewStatus(row) !== "approved" || rowHasMissing(row) || rowHasEmptyMetric(row)).length;
    const chapterPlaceholderCount = chapterRows.reduce((total, row) => total + ((String(row.content || "").match(placeholderPattern) || []).length), 0);
    const chapterCoverageCount = chapterRows.filter(row => hasCoverage(normalizeCoverageEntry(row.coverage || row.coverage_matrix || row.coverageMatrix))).length;
    const density = itemCount <= 1 ? "sparse" : itemCount <= 4 ? "balanced" : "dense";
    const spotlightType = metrics.length ? "metrics" : chapterVisual ? "visual" : "focus";
    const chapterShare = meta.totalRows ? Math.max(1, Math.round(itemCount / meta.totalRows * 100)) : 100;
    const agenda = chapter.topics.map((topic, index) => `<div><span>${String(index + 1).padStart(2, "0")}</span><b>${escapeHtml(topic.name)}</b><small>${topic.items.length} 项披露</small></div>`).join("");
    const focusItems = chapterRows.slice(0, 4).map((row, index) => {
      const title = String(row.item_title || row.item || "披露事项").trim();
      const source = String(citationBundleFor(row)?.body ?? row.content ?? "").replace(/\{\{\s*cite\s*:\s*[^{}\s]+\s*\}\}/giu, "").replace(/【[^】]*】/g, "").replace(/\s+/g, " ").trim();
      const excerpt = source.slice(0, 64);
      return `<div><span>${String(index + 1).padStart(2, "0")}</span><p><b>${escapeHtml(title)}</b>${excerpt ? `<small>${escapeHtml(excerpt)}${source.length > 64 ? "…" : ""}</small>` : ""}</p></div>`;
    }).join("");
    const spotlight = metrics.length ? renderMetricCards(metrics, "chapter-metrics") : chapterVisual ? `<figure class="chapter-visual"><img src="${escapeHtml(chapterVisual.data_url || chapterVisual.dataUrl || "")}" alt="章节视觉"><figcaption>本章视觉 · 企业已确认内容</figcaption></figure>` : `<div class="focus-list">${focusItems}</div>`;
    const chapterQuality = isDisclosure ? "" : `<div class="chapter-quality ${chapterIssueCount ? "warn" : "ok"}"><span>本章内容质量</span><b>${chapterIssueCount ? "待核查" : "已确认"}</b><small>${chapterIssueCount ? `涉及 ${chapterIssueCount} 项披露${chapterPlaceholderCount ? ` · 占位符 ${chapterPlaceholderCount} 处` : ""}` : "未发现明显状态或空值问题"} · 行业/标准映射 ${chapterCoverageCount}/${itemCount}</small></div>`;
    const chapterNav = allChapters.map((entry, index) => {
      const navTheme = themeFor(entry.name, index);
      return `<span class="${index === chapterIndex ? "active" : ""}" style="--nav-color:${navTheme.color}">${navTheme.code} ${escapeHtml(entry.name)}</span>`;
    }).join("");
    const seq = { table: 0, figure: 0 };
    return `<section class="chapter-opener${isAppendix ? " appendix-opener" : ""} density-${density}${isDisclosure ? " formal-opener" : ""}" style="--chapter:${theme.color}">
      <div class="chapter-orbit"></div>
      <div class="chapter-ghost-en">${theme.en}</div>
      <div class="chapter-brand">澄见 ESG <small>CHENGJIAN ESG</small></div>
      <div class="chapter-copy"><div class="chapter-code">${theme.code}</div><span>${theme.en}</span><h1>${escapeHtml(chapter.name)}</h1><p class="chapter-deck"><b>${escapeHtml(theme.slogan || "把行动转化为可持续价值")}</b><span>${escapeHtml(theme.intro)}</span></p></div>
      <div class="chapter-editorial"><div class="chapter-agenda agenda-count-${Math.min(chapter.topics.length, 4)}"><label>本章导览 · CHAPTER MAP</label>${agenda}</div><div class="chapter-spotlight spotlight-${spotlightType}"><label>${metrics.length ? "关键数字 · AT A GLANCE" : chapterVisual ? "本章视觉 · CHAPTER VIEW" : "重点内容 · HIGHLIGHTS"}</label>${spotlight}${chapterQuality}</div></div>
      ${isDisclosure ? "" : `<div class="chapter-signal"><span>本章披露构成 · DISCLOSURE MIX</span><i style="--share:${chapterShare}%"></i><b>${chapterShare}%</b></div>`}
      <div class="chapter-meta"><b>${chapter.topics.length}</b><span>专题</span><b>${itemCount}</b><span>披露项</span></div>
    </section>
    <section class="chapter-content${isAppendix ? " appendix-content" : ""}${isDisclosure ? " formal-content" : ""}" style="--chapter:${theme.color}">
      <div class="chapter-ribbon"><span>澄见 ESG <small>CHENGJIAN ESG</small></span><em>${escapeHtml(meta.company || "企业可持续发展报告")}</em></div>
      <nav class="report-nav" aria-label="报告章节导航">${chapterNav}</nav>
      <header class="running-chapter"><span>${theme.code}</span><b>${escapeHtml(chapter.name)}</b><small>${theme.en}</small></header>
      ${chapter.topics.map((topic, topicIndex) => `<section class="topic-section">
        <header class="topic-head"><span>${theme.code}.${String(topicIndex + 1).padStart(2, "0")}</span><h2>${escapeHtml(topic.name)}</h2></header>
        ${topic.items.map((row, itemIndex) => renderItem(row, theme.code, topicIndex, itemIndex, seq, isDisclosure)).join("")}
      </section>`).join("")}
      <footer class="page-footer"><span>${escapeHtml(meta.company || "企业可持续发展报告")}</span><span>${escapeHtml(meta.year || "")} · SUSTAINABILITY REPORT</span><b>${theme.code}</b></footer>
    </section>`;
  }

  function reportCss(isDisclosure = false) {
    return `
      @font-face{font-family:"CJ Noto Sans SC";src:url("/assets/fonts/NotoSansSC-Regular.otf") format("opentype");font-weight:400;font-style:normal;font-display:block}
      :root{--ink:${palette.ink};--muted:${palette.muted};--line:${palette.line};--brand:${palette.brand};--deep:${palette.deep};--pale:${palette.pale};--paper:${palette.paper};--ground:${palette.ground};color-scheme:light}
      *{box-sizing:border-box}html{background:var(--ground)}body{margin:0;color:var(--ink);background:var(--ground);font-family:"Microsoft YaHei","CJ Noto Sans SC","Noto Sans SC",sans-serif;font-size:16px;line-height:1.76;font-synthesis:weight;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;letter-spacing:.003em}h1,h2,h3{font-weight:620;letter-spacing:.008em;font-synthesis:none}
      .report-shell{width:210mm;margin:24px auto;background:#fff;box-shadow:0 18px 55px rgba(22,58,52,.16)}
      .cover-page,.overview-page,.toc-page,.chapter-opener{position:relative;width:210mm;min-height:297mm;overflow:hidden;break-after:page;background:#fff}
      .cover-page{page:cover;padding:25mm 20mm 18mm;color:#fff;background:linear-gradient(145deg,#0b4b45 0%,#0d675d 58%,#168572 100%)}
      .cover-page:before,.cover-page:after{content:"";position:absolute;border:1px solid rgba(255,255,255,.18);border-radius:50%}.cover-page:before{width:145mm;height:145mm;right:-58mm;top:-35mm}.cover-page:after{width:95mm;height:95mm;right:-24mm;top:-10mm}
      .cover-grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);background-size:14mm 14mm;mask-image:linear-gradient(to bottom,black,transparent 86%)}
      .cover-brand,.chapter-brand{position:relative;display:flex;align-items:baseline;gap:9px;font-size:19px;font-weight:800;letter-spacing:.04em}.cover-brand small,.chapter-brand small{font-size:9px;letter-spacing:.2em;font-weight:600;opacity:.68}
      .cover-status{position:absolute;top:25mm;right:20mm;display:grid;gap:1mm;padding:2.5mm 4mm;border:1px solid rgba(255,255,255,.34);border-radius:3mm;font-size:10px;letter-spacing:.1em}.cover-status b{font-weight:700}.cover-status small{font-size:8px;letter-spacing:.04em;opacity:.82}.cover-legend{position:absolute;left:22mm;bottom:23mm;display:flex;gap:4mm;align-items:center;color:rgba(255,255,255,.74);font-size:8px;letter-spacing:.04em}.cover-legend span{display:inline-flex;align-items:center;gap:1.5mm}.cover-legend i{display:block;width:2.5mm;height:2.5mm;border-radius:50%;background:#87d7c5;box-shadow:0 0 0 1px rgba(255,255,255,.28)}.cover-legend i.pending{background:rgba(255,255,255,.3)}
      .cover-poster{position:absolute;right:-13mm;top:59mm;width:89mm;height:121mm;padding:13mm 17mm;border:1px solid rgba(255,255,255,.15);border-radius:42mm 0 0 42mm;background:linear-gradient(145deg,rgba(255,255,255,.14),rgba(255,255,255,.025));transform:rotate(-4deg);display:flex;flex-direction:column;justify-content:center;gap:1mm}.cover-poster span{color:rgba(255,255,255,.12);font-size:27px;font-weight:900;line-height:1.03;letter-spacing:.02em}.cover-poster span:nth-child(2){color:rgba(165,229,214,.2)}.cover-main{position:relative;margin-top:52mm;max-width:128mm}.cover-kicker{display:block;margin-bottom:8mm;color:#a9e2d5;font-size:12px;font-weight:700;letter-spacing:.2em}.cover-main h1{max-width:122mm;margin:0;font-size:36px;line-height:1.3;letter-spacing:.02em}.cover-company{margin:10mm 0 0;font-size:18px;font-weight:600}.cover-rule{width:32mm;height:2px;margin:12mm 0 7mm;background:#87d7c5}.cover-year{font-size:42px;font-weight:800;letter-spacing:.04em}.cover-year small{display:block;margin-top:2mm;font-size:11px;font-weight:500;letter-spacing:.15em;opacity:.75}.cover-map{position:absolute;left:20mm;right:20mm;bottom:36mm;display:grid;grid-template-columns:repeat(4,1fr);gap:2mm 4mm}.cover-map span{display:flex;align-items:center;gap:2mm;color:rgba(255,255,255,.72);font-size:8px;white-space:nowrap}.cover-map b{display:grid;place-items:center;width:6mm;height:6mm;border-radius:50%;background:var(--cover-chapter);color:#fff;font-size:7px}.cover-bottom{position:absolute;left:20mm;right:20mm;bottom:12mm;display:flex;justify-content:space-between;align-items:end;padding-top:5mm;border-top:1px solid rgba(255,255,255,.25);font-size:10px;letter-spacing:.08em}.cover-bottom b{display:block;margin-bottom:1mm;font-size:12px}.cover-bottom span:last-child{text-align:right}
      .overview-page,.toc-page{page:front;padding:20mm 18mm}.front-label{display:flex;align-items:center;gap:9px;color:var(--brand);font-size:10px;font-weight:800;letter-spacing:.16em}.front-label:before{content:"";width:18mm;height:2px;background:var(--brand)}.front-title{margin:6mm 0 2mm;font-size:30px;line-height:1.3}.front-intro{max-width:150mm;margin:0;color:var(--muted);font-size:12px}.summary-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:10mm 0 7mm}.summary-card{min-height:25mm;padding:5mm;border:1px solid var(--line);border-radius:3mm;background:linear-gradient(145deg,#fff,#f4faf7)}.summary-card b{display:block;color:var(--brand);font-size:25px;line-height:1.1}.summary-card span{display:block;margin-top:2mm;color:var(--muted);font-size:10px}.quality-note{display:grid;grid-template-columns:28mm 1fr;gap:6mm;padding:6mm;border-left:3px solid var(--quality-color,var(--brand));background:#f6faf8}.quality-note strong{color:var(--quality-color,var(--brand));font-size:15px}.quality-note p{margin:0;color:var(--muted);font-size:11px}.overview-story{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(42mm,.6fr);gap:7mm;align-items:stretch;margin:9mm 0 6mm}.overview-bars,.overview-lens{padding:6mm;border:1px solid var(--line);border-radius:4mm}.overview-bars>label,.chapter-agenda>label,.chapter-spotlight>label{display:block;margin-bottom:4mm;color:var(--muted);font-size:8px;font-weight:800;letter-spacing:.12em}.chapter-bar{display:grid;grid-template-columns:7mm 33mm 1fr 7mm;gap:2mm;align-items:center;margin:2.2mm 0;font-size:9px}.chapter-bar span{color:var(--bar);font-weight:900}.chapter-bar b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chapter-bar i{height:2.3mm;border-radius:99px;background:linear-gradient(90deg,var(--bar) var(--share),#e8efec var(--share))}.chapter-bar em{color:var(--muted);font-style:normal;text-align:right}.overview-lens{display:flex;flex-direction:column;justify-content:center;text-align:center;background:radial-gradient(circle at 50% 42%,color-mix(in srgb,var(--brand) 10%,white),#fff 64%)}.overview-lens>span{color:var(--brand);font-size:8px;font-weight:800;letter-spacing:.14em}.overview-lens>b{color:var(--brand);font-size:38px;line-height:1.2}.overview-lens>small{font-size:10px}.overview-lens>p{margin:4mm 0 0;color:var(--muted);font-size:9px}.overview-info{display:grid;grid-template-columns:1fr 1fr;gap:3mm;margin-top:4mm}.overview-info div{padding:4mm 5mm;border-top:1px solid var(--line)}.overview-info b,.overview-info span{display:block}.overview-info b{font-size:10px}.overview-info span{margin-top:1mm;color:var(--muted);font-size:9px;line-height:1.55}.toc-list{display:grid;grid-template-columns:1fr 1fr;gap:5mm;margin-top:12mm}.toc-row{position:relative;display:grid;grid-template-columns:14mm 1fr;gap:4mm;align-items:start;min-height:38mm;padding:6mm;border:1px solid var(--line);border-top:3px solid var(--toc-color);border-radius:0 0 3mm 3mm;background:linear-gradient(145deg,#fff,color-mix(in srgb,var(--toc-color) 5%,white))}.toc-row>span{font-size:27px;font-weight:900;line-height:1;color:var(--toc-color,var(--brand))}.toc-row b{display:block;font-size:14px}.toc-row small{display:block;margin-top:1mm;color:var(--muted);font-size:8px;letter-spacing:.12em}.toc-row p{margin:3mm 0 0;color:var(--muted);font-size:9px;line-height:1.55}.toc-row em{position:absolute;right:5mm;top:5mm;color:var(--muted);font-size:8px;font-style:normal}
      .chapter-opener{page:chapter;padding:21mm 20mm;background:linear-gradient(150deg,#f9fcfb 0%,#fff 54%,color-mix(in srgb,var(--chapter) 11%,white) 100%)}.chapter-opener:before{content:"";position:absolute;left:-36mm;bottom:-28mm;width:150mm;height:72mm;border-radius:50%;background:radial-gradient(ellipse at center,color-mix(in srgb,var(--chapter) 9%,transparent) 0 36%,transparent 37% 48%,color-mix(in srgb,var(--chapter) 7%,transparent) 49% 62%,transparent 63%)}.chapter-opener:after{content:"";position:absolute;left:20mm;right:20mm;bottom:18mm;height:3px;background:var(--chapter)}.chapter-brand{color:var(--deep)}.chapter-orbit{position:absolute;width:148mm;height:148mm;right:-65mm;top:-50mm;border-radius:50%;border:22mm solid color-mix(in srgb,var(--chapter) 9%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--chapter) 24%,transparent)}.chapter-copy{position:relative;margin-top:57mm;max-width:145mm}.chapter-code{position:absolute;left:-3mm;top:9mm;z-index:0;color:color-mix(in srgb,var(--chapter) 12%,white);font-size:92px;font-weight:900;line-height:1;letter-spacing:.01em;pointer-events:none}.chapter-copy>span,.chapter-copy h1,.chapter-copy p{position:relative;z-index:1}.chapter-copy>span{color:var(--chapter);font-size:10px;font-weight:800;letter-spacing:.2em}.chapter-copy h1{margin:3mm 0 4mm;font-size:35px;line-height:1.25}.chapter-copy p{max-width:145mm;margin:0;color:var(--muted);font-size:13px}.chapter-editorial{position:relative;display:grid;grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr);gap:7mm;margin-top:13mm}.chapter-agenda,.chapter-spotlight{min-height:65mm;padding:6mm;border:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line));border-radius:4mm;background:rgba(255,255,255,.72)}.chapter-agenda>div{display:grid;grid-template-columns:8mm 1fr auto;gap:2mm;align-items:center;padding:2.3mm 0;border-bottom:1px solid var(--line)}.chapter-agenda>div:last-child{border-bottom:0}.chapter-agenda span,.focus-list span{color:var(--chapter);font-size:9px;font-weight:900}.chapter-agenda b{font-size:10px}.chapter-agenda small{color:var(--muted);font-size:8px}.chapter-metrics{display:grid;grid-template-columns:1fr 1fr;gap:3mm}.metric-card{min-height:24mm;padding:4mm;border-radius:3mm;background:color-mix(in srgb,var(--chapter,var(--brand)) 7%,white)}.metric-card span{display:block;color:var(--muted);font-size:8px;line-height:1.45}.metric-card b{display:inline-block;margin-top:2mm;color:var(--chapter,var(--brand));font-size:21px;line-height:1.15}.metric-card small{margin-left:1mm;color:var(--muted);font-size:8px}.chapter-visual{height:51mm;margin:0;overflow:hidden;border-radius:3mm;background:#f1f6f4}.chapter-visual img{width:100%;height:43mm;object-fit:cover}.chapter-visual figcaption{padding:2mm 3mm;color:var(--muted);font-size:8px}.focus-list>div{display:grid;grid-template-columns:7mm 1fr;gap:3mm;padding:3mm 0;border-bottom:1px solid var(--line)}.focus-list>div:last-child{border-bottom:0}.focus-list p{margin:0;font-size:10px;line-height:1.55}.chapter-meta{position:absolute;right:20mm;bottom:23mm;display:grid;grid-template-columns:auto auto;gap:1mm 3mm;align-items:baseline}.chapter-meta b{color:var(--chapter);font-size:22px}.chapter-meta span{color:var(--muted);font-size:9px}
      .chapter-content{page:content;padding:0;background:#fff}.running-chapter{display:grid;grid-template-columns:13mm auto 1fr;gap:4mm;align-items:center;margin:0 0 10mm;padding:0 0 4mm;border-bottom:1px solid var(--line);box-shadow:inset 0 -1px color-mix(in srgb,var(--chapter) 15%,transparent)}.running-chapter>span{color:var(--chapter);font-size:22px;font-weight:900}.running-chapter>b{font-size:15px}.running-chapter>small{justify-self:end;color:var(--muted);font-size:9px;letter-spacing:.14em}.topic-section{margin-bottom:13mm}.topic-head{display:flex;align-items:center;gap:5mm;margin:0 0 7mm;break-after:avoid}.topic-head span{padding:2mm 3mm;border-radius:2mm;color:#fff;background:var(--chapter);font-size:10px;font-weight:800}.topic-head h2{margin:0;font-size:23px;line-height:1.35}.disclosure-item{position:relative;margin:0 0 11mm;padding-left:7mm;border-left:1px solid var(--line)}.disclosure-item.has-missing{border-left:3px solid #d9a13e}.item-head{display:grid;grid-template-columns:auto 1fr auto;gap:4mm;align-items:start;margin-bottom:4mm;break-after:avoid;page-break-after:avoid;break-inside:avoid;page-break-inside:avoid}.item-head>span{padding-top:1mm;color:var(--chapter);font-size:10px;font-weight:800;letter-spacing:.06em}.item-head h3{margin:0;font-size:17px;line-height:1.55}.item-head em{padding:1mm 2.5mm;border-radius:99px;color:#8a5d14;background:#fff3d5;font-size:9px;font-style:normal;white-space:nowrap}.item-copy{color:#314642;font-size:15px;line-height:1.9}.item-copy p{margin:0 0 4mm;text-align:justify;orphans:3;widows:3}.item-copy p.lead{color:#203d38;font-weight:500}.point-row{display:grid;grid-template-columns:5mm 1fr;gap:2mm;margin:3mm 0;padding:3mm 4mm;border-radius:2mm;background:#f7faf9;break-inside:avoid}.point-row>span{width:3mm;height:3mm;margin-top:2.1mm;border-radius:50%;background:var(--chapter);box-shadow:0 0 0 1.5mm color-mix(in srgb,var(--chapter) 10%,transparent)}.point-row p{margin:0!important;text-align:left!important}.feature-item .item-copy p.lead{margin-bottom:5mm;padding:4mm 5mm;border-radius:0 3mm 3mm 0;background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 9%,white),#fff);box-shadow:inset 2px 0 var(--chapter);font-size:16px;line-height:1.85}.visual-story .item-layout{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:7mm;align-items:start}.item-layout{break-before:avoid;page-break-before:avoid}.missing-token{padding:0 .8mm;color:#8b5612;background:#fff0bd;border-radius:1mm}.visual-gallery{display:grid;grid-template-columns:1fr;gap:4mm}.visual-gallery.visual-count-2,.visual-gallery.visual-count-3{grid-template-columns:1fr 1fr}.visual-count-3 .report-figure:first-child{grid-column:1/-1}.report-figure,.report-table-block{margin:7mm 0;break-inside:avoid-page}.visual-story .report-figure{margin:0}.figure-frame{display:grid;place-items:center;min-height:42mm;padding:3mm;border:1px solid var(--line);border-radius:3mm;background:linear-gradient(145deg,#f4f9f7,#fff)}.figure-frame img{display:block;max-width:100%;max-height:158mm;object-fit:contain}.report-figure figcaption{display:flex;justify-content:space-between;gap:5mm;margin-top:2mm;color:var(--muted);font-size:8px}.report-figure figcaption span{color:var(--chapter);font-weight:700}.report-table-block.is-long{break-inside:auto}.table-title{display:flex;align-items:baseline;gap:4mm;margin-bottom:3mm}.table-title span{color:var(--chapter);font-size:9px;font-weight:800;letter-spacing:.12em}.table-title b{font-size:14px}.table-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:0 0 4mm}.table-kpis .metric-card{min-height:22mm;border:1px solid color-mix(in srgb,var(--chapter) 15%,var(--line))}.table-kpis .metric-card b{font-size:18px}.table-scroll{overflow:hidden;border:1px solid var(--line);border-radius:2mm}table{width:100%;border-collapse:collapse;table-layout:auto;font-size:12px}thead{display:table-header-group}tr{break-inside:avoid}th,td{padding:2.6mm 3mm;border-right:1px solid var(--line);border-bottom:1px solid var(--line);text-align:left;vertical-align:top;word-break:break-word}th{color:#274c45;background:color-mix(in srgb,var(--chapter) 8%,#eef6f3);font-weight:700}th:last-child,td:last-child{border-right:0}tbody tr:last-child td{border-bottom:0}
      .back-cover{page:cover;position:relative;width:210mm;min-height:297mm;overflow:hidden;break-before:page;padding:25mm 20mm;color:#fff;background:linear-gradient(160deg,#0b4b45 0%,#0d675d 55%,#168572 100%);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
      .back-cover:before,.back-cover:after{content:"";position:absolute;border:1px solid rgba(255,255,255,.16);border-radius:50%}.back-cover:before{width:120mm;height:120mm;left:-48mm;bottom:-42mm}.back-cover:after{width:90mm;height:90mm;right:-30mm;top:-26mm}
      .back-brand{position:absolute;top:25mm;left:20mm;display:flex;align-items:baseline;gap:9px;font-size:19px;font-weight:800;letter-spacing:.04em}.back-brand small{font-size:9px;letter-spacing:.2em;font-weight:600;opacity:.68}
      .back-seal{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1mm;width:16mm;height:16mm;border:1px solid rgba(255,255,255,.8);border-radius:2mm;background:rgba(255,255,255,.07);font-style:normal}
      .back-seal b{display:block;color:#fff;font-size:5.5mm;line-height:1;font-weight:600}
      .back-center b{display:block;margin-top:8mm;font-size:22px;letter-spacing:.08em}
      .back-center .back-seal b{margin-top:0;font-size:5.5mm;letter-spacing:0}
      .back-center span{display:block;margin-top:4mm;font-size:10px;letter-spacing:.26em;opacity:.7}
      .back-note{position:absolute;left:20mm;right:20mm;bottom:12mm;margin:0;padding-top:5mm;border-top:1px solid rgba(255,255,255,.25);font-size:9px;line-height:1.7;opacity:.8}
      .screen-only{display:block}.print-only{display:none}
      .report-nav{display:flex;gap:1.5mm;align-items:center;margin:0 0 7mm;padding:0 0 2.5mm;border-bottom:1px solid #edf2f0;overflow:hidden;white-space:nowrap}.report-nav span{padding:1.4mm 2.1mm;border-radius:1.8mm;color:#a7b5b1;font-size:7.5px;line-height:1.25}.report-nav span.active{color:var(--nav-color,var(--brand));background:color-mix(in srgb,var(--nav-color,var(--brand)) 10%,white);font-weight:800}
      .chapter-agenda{display:grid;grid-template-columns:1fr 1fr;column-gap:7mm;align-content:start}.chapter-agenda>label{grid-column:1/-1}.chapter-agenda>div{min-width:0}.chapter-agenda b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .page-footer{display:flex;align-items:center;justify-content:space-between;gap:4mm;margin-top:10mm;padding-top:3mm;border-top:1px solid var(--line);color:#9aa9a4;font-size:8px;letter-spacing:.03em;break-inside:avoid}.page-footer b{color:var(--chapter);font-size:10px}
      .appendix-opener{background:linear-gradient(150deg,#f7fbfc 0%,#fff 56%,color-mix(in srgb,var(--chapter) 13%,white) 100%)}.appendix-content .disclosure-item{padding-left:5mm}.appendix-content .topic-head h2{font-size:20px}.appendix-content .item-head h3{font-size:15px}.appendix-content .report-table-block{margin-top:5mm}.appendix-content .report-table-block+.report-table-block{margin-top:9mm}
      .cover-photo{position:absolute;z-index:0;right:0;top:0;width:46%;height:100%;overflow:hidden;clip-path:polygon(17% 0,100% 0,100% 100%,0 100%);background:#0a4943}.cover-photo:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(7,66,60,.88) 0%,rgba(7,66,60,.18) 36%,rgba(7,66,60,.04) 100%)}.cover-photo img{width:100%;height:100%;object-fit:cover;opacity:.92}.cover-page>.cover-brand,.cover-page>.cover-status,.cover-page>.cover-main,.cover-page>.cover-map,.cover-page>.cover-bottom{z-index:2}.toc-hero{position:relative;height:45mm;margin:7mm 0 5mm;overflow:hidden;border-radius:4mm;background:#174f49}.toc-hero img{width:100%;height:100%;object-fit:cover;opacity:.72}.toc-hero:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(10,66,59,.85),rgba(10,66,59,.12) 70%)}.toc-hero div{position:absolute;z-index:1;left:8mm;bottom:6mm;color:#fff}.toc-hero b{display:block;font-size:28px;line-height:1.1}.toc-hero span{font-size:10px;letter-spacing:.2em}
      @page{size:A4;margin:18mm 16mm 18mm}@page cover{size:A4;margin:0}@page front{size:A4;margin:0}@page chapter{size:A4;margin:0}@page content{size:A4;margin:18mm 16mm 18mm}@page wide-cover{size:A4 landscape;margin:0}@page wide-front{size:A4 landscape;margin:0}@page wide-chapter{size:A4 landscape;margin:0}@page wide-content{size:A4 landscape;margin:14mm 17mm 15mm}
      body.layout-enterprise .report-shell{width:297mm}body.layout-enterprise .cover-page,body.layout-enterprise .overview-page,body.layout-enterprise .toc-page,body.layout-enterprise .chapter-opener{width:297mm;min-height:210mm}body.layout-enterprise .cover-page{page:wide-cover;padding:18mm 22mm 14mm}body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{page:wide-front;padding:16mm 18mm}body.layout-enterprise .chapter-opener{page:wide-chapter;padding:16mm 20mm}body.layout-enterprise .chapter-content{page:wide-content}
      body.layout-enterprise .cover-page:before{width:150mm;height:150mm;right:-45mm;top:-68mm}body.layout-enterprise .cover-page:after{width:95mm;height:95mm;right:-8mm;top:-38mm}body.layout-enterprise .cover-status{top:18mm;right:22mm}body.layout-enterprise .cover-main{margin-top:28mm;max-width:174mm}body.layout-enterprise .cover-main h1{max-width:170mm;font-size:37px}body.layout-enterprise .cover-company{margin-top:7mm}body.layout-enterprise .cover-rule{margin:8mm 0 5mm}body.layout-enterprise .cover-year{font-size:34px}body.layout-enterprise .cover-poster{right:-7mm;top:45mm;width:118mm;height:92mm;border-radius:46mm 0 0 46mm}body.layout-enterprise .cover-poster span{font-size:25px}body.layout-enterprise .cover-map{left:22mm;right:22mm;bottom:32mm;grid-template-columns:repeat(6,1fr)}body.layout-enterprise .cover-bottom{left:22mm;right:22mm;bottom:10mm}
      body.layout-enterprise .front-title{margin-top:4mm;font-size:28px}body.layout-enterprise .summary-grid{gap:4mm;margin:7mm 0 5mm}body.layout-enterprise .summary-card{min-height:20mm;padding:4mm 5mm}body.layout-enterprise .summary-card b{font-size:23px}body.layout-enterprise .quality-note{grid-template-columns:27mm 1fr;padding:4mm 6mm}body.layout-enterprise .overview-story{grid-template-columns:minmax(0,1.65fr) minmax(46mm,.35fr);margin:6mm 0 4mm}body.layout-enterprise .overview-bars,body.layout-enterprise .overview-lens{padding:4mm 6mm}body.layout-enterprise .chapter-bar{margin:1.4mm 0}body.layout-enterprise .overview-info{grid-template-columns:repeat(4,1fr);gap:4mm;margin-top:3mm}body.layout-enterprise .overview-info div{padding:3mm 4mm}body.layout-enterprise .toc-list{grid-template-columns:repeat(3,1fr);gap:5mm;margin-top:8mm}body.layout-enterprise .toc-row{min-height:36mm;padding:5mm}
      body.layout-enterprise .chapter-orbit{width:128mm;height:128mm;right:-42mm;top:-58mm;border-width:19mm}body.layout-enterprise .chapter-copy{margin-top:30mm;max-width:210mm}body.layout-enterprise .chapter-copy h1{font-size:34px}body.layout-enterprise .chapter-copy p{max-width:205mm;font-size:12px}body.layout-enterprise .chapter-editorial{grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:8mm;margin-top:8mm}body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight{min-height:48mm;padding:4mm 6mm}body.layout-enterprise .chapter-agenda>label,body.layout-enterprise .chapter-spotlight>label{margin-bottom:2mm}body.layout-enterprise .chapter-agenda>div{padding:1.4mm 0}body.layout-enterprise .chapter-metrics{grid-template-columns:repeat(4,1fr);gap:3mm}body.layout-enterprise .metric-card{min-height:19mm;padding:3mm}body.layout-enterprise .metric-card b{font-size:17px}body.layout-enterprise .chapter-visual{height:36mm}body.layout-enterprise .chapter-visual img{height:29mm}body.layout-enterprise .focus-list{display:grid;grid-template-columns:1fr 1fr;gap:0 5mm}body.layout-enterprise .focus-list>div{padding:2mm 0}body.layout-enterprise .chapter-meta{bottom:19mm}body.layout-enterprise .chapter-opener:after{bottom:14mm}
      body.layout-enterprise .running-chapter{margin-bottom:7mm}body.layout-enterprise .topic-section{margin-bottom:9mm}body.layout-enterprise .topic-head{margin-bottom:5mm}body.layout-enterprise .topic-head h2{font-size:21px}body.layout-enterprise .disclosure-item{margin-bottom:8mm}body.layout-enterprise .long-read .item-copy{column-count:2;column-gap:9mm;column-rule:1px solid var(--line);font-size:14px;line-height:1.85}body.layout-enterprise .long-read .item-copy p,body.layout-enterprise .long-read .point-row{break-inside:avoid-column}body.layout-enterprise .visual-story .item-layout{grid-template-columns:minmax(0,.82fr) minmax(0,1.18fr);gap:9mm}body.layout-enterprise .feature-item .item-copy p.lead{font-size:15px}body.layout-enterprise .table-kpis{grid-template-columns:repeat(4,1fr)}body.layout-enterprise .figure-frame{min-height:36mm}body.layout-enterprise table{font-size:9px}body.layout-enterprise th,body.layout-enterprise td{padding:2.3mm 2.7mm}body.layout-enterprise .report-nav{margin-bottom:5mm}body.layout-enterprise .toc-hero{height:51mm;margin-top:4mm}body.layout-enterprise .cover-photo{width:43%}
      /* Large-type reading layer: keeps navigation and supporting labels readable at 100% PDF zoom. */
      body.layout-enterprise .cover-status{font-size:11px}
      body.layout-enterprise h1,body.layout-enterprise h2,body.layout-enterprise h3{font-weight:600;font-synthesis:none}
      body.layout-enterprise .cover-kicker{font-size:13px}
      body.layout-enterprise .cover-main h1{font-size:38px}
      body.layout-enterprise .cover-company{font-size:19px}
      body.layout-enterprise .cover-year{font-size:36px}
      body.layout-enterprise .cover-year small{font-size:12px}
      body.layout-enterprise .cover-map span{font-size:10.5px;color:rgba(255,255,255,.9)}
      body.layout-enterprise .cover-map b{font-size:8.5px}
      body.layout-enterprise .cover-bottom{font-size:12px}
      body.layout-enterprise .cover-bottom b{font-size:14px}
      body.layout-enterprise .report-nav{gap:2mm;margin-bottom:6mm;padding-bottom:3mm}
      body.layout-enterprise .report-nav span{padding:1.7mm 2.5mm;color:#657a73;font-size:10.5px;line-height:1.3}
      body.layout-enterprise .report-nav span.active{color:var(--nav-color,var(--brand));font-weight:800}
      body.layout-enterprise .chapter-copy h1{font-size:36px}
      body.layout-enterprise .chapter-copy p{font-size:13px}
      body.layout-enterprise .chapter-agenda>label,body.layout-enterprise .chapter-spotlight>label{font-size:10px}
      body.layout-enterprise .chapter-agenda span,body.layout-enterprise .focus-list span{font-size:10px}
      body.layout-enterprise .chapter-agenda b{font-size:11px}
      body.layout-enterprise .chapter-agenda small{font-size:9px}
      body.layout-enterprise .focus-list p{font-size:11px}
      body.layout-enterprise .metric-card span{font-size:9px}
      body.layout-enterprise .metric-card b{font-size:18px}
      body.layout-enterprise .metric-card small{font-size:9px}
      body.layout-enterprise .topic-head span{font-size:11px}
      body.layout-enterprise .topic-head{padding-bottom:3mm;border-bottom:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line))}
      body.layout-enterprise .topic-head h2{font-size:24px;letter-spacing:.01em}
      body.layout-enterprise .item-head>span{font-size:11px}
      body.layout-enterprise .item-head h3{font-size:18px;line-height:1.4;letter-spacing:.005em}
      body.layout-enterprise .item-head em{font-size:10px}
      body.layout-enterprise .item-copy{font-size:16px;line-height:1.72}
      body.layout-enterprise .item-copy p{text-align:left}
      body.layout-enterprise .long-read .item-copy{font-size:15px;line-height:1.72}
      body.layout-enterprise .feature-item .item-copy p.lead{font-size:17px;line-height:1.55;letter-spacing:0}
      body.layout-enterprise .report-figure figcaption{font-size:9px}
      body.layout-enterprise .table-title span{font-size:10px}
      body.layout-enterprise .table-title b{font-size:15px}
      body.layout-enterprise .table-kpis .metric-card b{font-size:19px}
      body.layout-enterprise table{font-size:12px;line-height:1.55}
      body.layout-enterprise th{font-weight:600}
      body.layout-enterprise .page-footer{font-size:9px}
      body.layout-enterprise .page-footer b{font-size:11px}
      body.layout-enterprise .back-cover{page:wide-cover;width:297mm;min-height:210mm;padding:18mm 22mm}
      body.layout-enterprise .back-brand{top:18mm;left:22mm}
      body.layout-enterprise .back-center b{font-size:24px}
      body.layout-enterprise .back-note{left:22mm;right:22mm;bottom:10mm;font-size:10px}
      body.layout-enterprise .toc-hero b{font-size:30px}
      body.layout-enterprise .toc-hero span{font-size:11px}
      body.layout-enterprise .running-chapter{grid-template-columns:auto auto 1fr;gap:3mm;padding:2.5mm 0 4mm;border-bottom:2px solid color-mix(in srgb,var(--chapter) 22%,var(--line))}
      body.layout-enterprise .running-chapter>span{display:grid;place-items:center;min-width:13mm;height:8mm;padding:0 2mm;border-radius:2mm;color:#fff;background:var(--chapter);font-size:11px;letter-spacing:.08em}
      body.layout-enterprise .running-chapter>b{font-weight:600;letter-spacing:.005em}
      body.layout-enterprise .report-table-block:not(.is-long){padding:4mm 4mm 0;border:1px solid color-mix(in srgb,var(--chapter) 16%,var(--line));border-radius:3mm;background:linear-gradient(145deg,#fff,#fbfdfc);box-shadow:0 5px 16px rgba(27,69,61,.05)}
      body.layout-enterprise .report-table-block:not(.is-long) .table-scroll{border-color:color-mix(in srgb,var(--chapter) 16%,var(--line))}
      body.layout-enterprise table{font-variant-numeric:tabular-nums}
      body.layout-enterprise .figure-frame{border-top:3px solid color-mix(in srgb,var(--chapter) 42%,var(--line))}
      .empty-copy{padding:4mm 5mm;border-left:2px solid var(--chapter,var(--brand));background:#f7faf9;color:var(--muted);font-size:13px}.empty-copy span{margin-right:2mm;color:var(--chapter,var(--brand));font-weight:700}.figure-placeholder{display:grid;place-items:center;align-content:center;gap:2mm;width:100%;min-height:30mm;border:1px dashed color-mix(in srgb,var(--chapter,var(--brand)) 30%,var(--line));border-radius:2mm;background:#f7faf9;text-align:center}.figure-placeholder span{color:var(--chapter,var(--brand));font-weight:700}.figure-placeholder small{color:var(--muted);font-size:9px}.chapter-signal{position:absolute;left:20mm;right:74mm;bottom:19mm;display:grid;grid-template-columns:auto 1fr auto;gap:4mm;align-items:center;color:var(--muted)}.chapter-signal span{font-size:8px;letter-spacing:.08em}.chapter-signal i{height:2px;border-radius:99px;background:linear-gradient(90deg,var(--chapter) var(--share),#e8efec var(--share))}.chapter-signal b{color:var(--chapter);font-size:10px}
      /* Enterprise editorial refinement: unify type scale, restore reading hierarchy, and keep long tables legible. */
      body.layout-enterprise,.layout-enterprise .report-shell{font-family:"CJ Noto Sans SC","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased}
      body.layout-enterprise .cover-main h1{font-size:40px;line-height:1.22;letter-spacing:.012em;max-width:182mm}
      body.layout-enterprise .cover-company{font-size:20px;letter-spacing:.02em}
      body.layout-enterprise .report-nav{flex-wrap:wrap;white-space:normal;align-items:stretch;row-gap:2mm;padding-bottom:4mm}
      body.layout-enterprise .report-nav span{font-size:11px;padding:1.8mm 2.8mm;line-height:1.35}
      body.layout-enterprise .chapter-copy h1{font-size:39px;line-height:1.2;letter-spacing:.005em}
      body.layout-enterprise .chapter-copy p{max-width:195mm;font-size:14px;line-height:1.75}
      body.layout-enterprise .chapter-editorial{gap:10mm;margin-top:10mm}
      body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight{min-height:52mm;padding:5mm 7mm}
      body.layout-enterprise .topic-head{gap:6mm;margin-bottom:6mm}
      body.layout-enterprise .topic-head h2{font-size:26px;line-height:1.3}
      body.layout-enterprise .item-head{grid-template-columns:30mm 1fr auto;gap:5mm;margin-bottom:5mm}
      body.layout-enterprise .item-head>span{font-size:12px;letter-spacing:.04em}
      body.layout-enterprise .item-head h3{font-size:20px;line-height:1.45}
      body.layout-enterprise .item-copy{font-size:17px;line-height:1.78;letter-spacing:.006em}
      body.layout-enterprise .long-read .item-copy{font-size:16px;line-height:1.78;column-gap:12mm}
      body.layout-enterprise .feature-item .item-copy p.lead{font-size:18px;line-height:1.7;padding:5mm 6mm}
      body.layout-enterprise .point-row{padding:3.5mm 5mm}
      body.layout-enterprise .running-chapter{margin-bottom:8mm;padding-bottom:4.5mm}
      body.layout-enterprise .running-chapter>b{font-size:18px}
      body.layout-enterprise .running-chapter>small{font-size:10px}
      body.layout-enterprise .table-title b{font-size:17px}
      body.layout-enterprise .table-title span{font-size:10.5px}
      body.layout-enterprise table{font-size:12px;line-height:1.6}
      body.layout-enterprise th,body.layout-enterprise td{padding:3mm 3.4mm}
      body.layout-enterprise .table-kpis .metric-card b{font-size:21px}
      body.layout-enterprise .table-kpis .metric-card span{font-size:10px}
      body.layout-enterprise .report-figure figcaption{font-size:10px}
      body.layout-enterprise .page-footer{font-size:10px;padding-top:4mm}
      body.layout-enterprise .page-footer b{font-size:12px}
      body.layout-enterprise .toc-row b{font-size:16px}
      body.layout-enterprise .toc-row p{font-size:10px}
      body.layout-enterprise .summary-card span{font-size:11px}
      body.layout-enterprise .quality-note p{font-size:12px;line-height:1.7}
      body.layout-enterprise h1,body.layout-enterprise h2,body.layout-enterprise h3{font-weight:600;font-synthesis:weight}
      body.layout-enterprise .front-title,body.layout-enterprise .chapter-copy h1,body.layout-enterprise .topic-head h2,body.layout-enterprise .item-head h3{font-weight:600}
      /* Case-report composition pass: add quiet depth, stronger anchors, and cleaner data blocks. */
      body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{background:linear-gradient(180deg,#fff 0%,#fbfdfc 100%)}
      body.layout-enterprise .summary-card{position:relative;overflow:hidden;border-top:3px solid color-mix(in srgb,var(--brand) 48%,var(--line));box-shadow:0 7px 20px rgba(27,69,61,.06)}
      body.layout-enterprise .summary-card:after{content:"";position:absolute;right:-12mm;bottom:-17mm;width:40mm;height:40mm;border-radius:50%;background:color-mix(in srgb,var(--brand) 7%,transparent)}
      body.layout-enterprise .summary-card b{font-size:25px;letter-spacing:.01em}
      body.layout-enterprise .summary-card span{font-size:11.5px;letter-spacing:.01em}
      body.layout-enterprise .quality-note{border-radius:0 3mm 3mm 0;box-shadow:0 5px 16px rgba(27,69,61,.04)}
      body.layout-enterprise .toc-row{box-shadow:0 7px 18px rgba(27,69,61,.05);transition:transform .15s ease}
      body.layout-enterprise .toc-row:after{content:"";position:absolute;left:0;bottom:0;width:24mm;height:1px;background:color-mix(in srgb,var(--toc-color) 35%,transparent)}
      body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight{border-color:color-mix(in srgb,var(--chapter) 20%,var(--line));box-shadow:0 8px 22px rgba(27,69,61,.05)}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-agenda,body.layout-enterprise .chapter-opener.density-sparse .chapter-spotlight{min-height:41mm}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-editorial{margin-top:8mm}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-agenda>div,body.layout-enterprise .chapter-opener.density-sparse .focus-list>div{padding-top:1.6mm;padding-bottom:1.6mm}
      body.layout-enterprise .chapter-opener.density-dense .chapter-editorial{margin-top:8mm}
      body.layout-enterprise .running-chapter{padding-left:4mm;padding-right:4mm;border-radius:2mm;background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 7%,transparent),transparent 58%)}
      body.layout-enterprise .topic-head{position:relative;padding-bottom:3mm;border-bottom:1px solid color-mix(in srgb,var(--chapter) 20%,var(--line))}
      body.layout-enterprise .topic-head:after{content:"";position:absolute;left:0;bottom:-1px;width:28mm;height:2px;background:var(--chapter)}
      body.layout-enterprise .item-head>span{display:flex;align-items:center;min-height:7mm;padding:1.2mm 3mm;border-left:3px solid var(--chapter);background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 9%,transparent),transparent 85%)}
      body.layout-enterprise .disclosure-item:not(.feature-item) .item-copy>p.lead{padding-left:4mm;border-left:2px solid color-mix(in srgb,var(--chapter) 55%,var(--line));font-weight:600}
      body.layout-enterprise .empty-copy{display:flex;flex-wrap:wrap;gap:1.5mm 3mm;align-items:baseline;padding:4mm 5mm;border-left:2px solid color-mix(in srgb,var(--chapter) 55%,var(--line));background:#f7faf9;color:var(--muted);font-size:14px}
      body.layout-enterprise .empty-copy span{color:var(--chapter);font-weight:700;letter-spacing:.03em}
      body.layout-enterprise .report-figure .figure-frame{box-shadow:0 7px 18px rgba(27,69,61,.05)}
      body.layout-enterprise .figure-placeholder{display:grid;place-items:center;align-content:center;gap:2mm;width:100%;min-height:30mm;border:1px dashed color-mix(in srgb,var(--chapter) 30%,var(--line));border-radius:2mm;background:linear-gradient(145deg,color-mix(in srgb,var(--chapter) 6%,white),#fff);text-align:center}
      body.layout-enterprise .figure-placeholder span{color:var(--chapter);font-size:14px;font-weight:700}
      body.layout-enterprise .figure-placeholder small{color:var(--muted);font-size:10px}
      body.layout-enterprise .chapter-signal{position:absolute;left:20mm;right:74mm;bottom:19mm;display:grid;grid-template-columns:auto 1fr auto;gap:4mm;align-items:center;color:var(--muted)}
      body.layout-enterprise .chapter-signal span{font-size:9px;letter-spacing:.08em}
      body.layout-enterprise .chapter-signal i{height:2px;border-radius:99px;background:linear-gradient(90deg,var(--chapter) var(--share),color-mix(in srgb,var(--chapter) 12%,white) var(--share));}
      body.layout-enterprise .chapter-signal b{color:var(--chapter);font-size:11px}
      body.layout-enterprise .report-table-block.is-long{padding-top:4mm;border-top:3px solid color-mix(in srgb,var(--chapter) 40%,var(--line))}
      body.layout-enterprise .table-title{padding-bottom:2mm;border-bottom:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line))}
      body.layout-enterprise th:first-child{color:#1e443d}
      body.layout-enterprise tbody td:first-child{color:#23443e;font-weight:600}
      body.layout-enterprise tbody tr:nth-child(even){background:#f5faf8}
      body.layout-enterprise table .numeric-column{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
      body.layout-enterprise table .unit-column{text-align:center;white-space:nowrap;color:var(--muted)}
      body.layout-enterprise table .missing-cell{background:#fff8e8;color:#8b5612;font-weight:700}
      /* Composition polish: anchor bottom blocks so full-page spreads keep balanced whitespace. */
      .overview-page,.toc-page{display:flex;flex-direction:column}
      .overview-info{margin-top:auto;padding-top:6mm}
      body.layout-enterprise .overview-info{margin-top:auto;padding-top:5mm}
      .toc-intro{margin:3mm 0 0;max-width:170mm}
      .toc-list{margin-top:8mm}
      .chapter-opener{display:flex;flex-direction:column}
      .chapter-editorial{margin-top:auto;padding-top:12mm;padding-bottom:19mm}
      body.layout-enterprise .chapter-editorial{margin-top:auto;padding-top:9mm;padding-bottom:9mm}
      .chapter-deck{display:flex;flex-direction:column;gap:1.5mm}
      .chapter-deck b{color:var(--ink);font-size:15px;font-weight:700}
      .toc-slogan{display:block;margin-top:1.5mm;color:var(--toc-color);font-size:9px;font-weight:700}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-agenda,body.layout-enterprise .chapter-opener.density-sparse .chapter-spotlight{min-height:34mm}
      .cover-poster span{color:rgba(255,255,255,.16)}
      .cover-poster span:nth-child(2){color:rgba(165,229,214,.26)}
      .chapter-ghost-en{position:absolute;right:18mm;top:44%;z-index:0;color:color-mix(in srgb,var(--chapter) 10%,white);font-size:26px;font-weight:900;letter-spacing:.3em;white-space:nowrap;pointer-events:none}
      .chapter-editorial{z-index:1}
      .overview-story{flex:1;min-height:60mm}
      .overview-bars{display:flex;flex-direction:column;justify-content:center}
      .toc-hero{background:linear-gradient(140deg,#0b4b45 0%,#127064 100%)}
      .toc-hero:before{content:"";position:absolute;z-index:0;right:-16mm;top:-26mm;width:72mm;height:72mm;border-radius:50%;border:9mm solid rgba(255,255,255,.09)}
      /* Case-study pass: framed tables, petal heading marks, paper grain, seal accent. */
      .report-table-block{position:relative}
      .report-table-block:before,.report-table-block:after{content:"";position:absolute;z-index:1;width:6mm;height:6mm;pointer-events:none}
      .report-table-block:before{top:-1.2mm;left:-1.2mm;border:1px solid color-mix(in srgb,var(--chapter) 62%,var(--line));border-right:0;border-bottom:0;border-radius:2mm 0 0 0}
      .report-table-block:after{right:-1.2mm;bottom:-1.2mm;border:1px solid color-mix(in srgb,var(--chapter) 62%,var(--line));border-left:0;border-top:0;border-radius:0 0 2mm 0}
      .topic-head h2{display:flex;align-items:center}
      .topic-head h2:before{content:"";flex:none;width:2.4mm;height:2.4mm;margin-right:3.5mm;border-radius:50%;background:var(--chapter);box-shadow:2.3mm -1.2mm 0 -0.5mm color-mix(in srgb,var(--chapter) 45%,white)}
      .overview-page,.toc-page{background-image:radial-gradient(color-mix(in srgb,var(--brand) 6%,transparent) .3mm,transparent .4mm);background-size:6mm 6mm}
      body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{background-image:radial-gradient(color-mix(in srgb,var(--brand) 6%,transparent) .3mm,transparent .4mm),linear-gradient(180deg,#fff 0%,#fbfdfc 100%)}
      .toc-seal{position:absolute;z-index:1;right:8mm;bottom:6mm;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6mm;width:12mm;height:12mm;border:1px solid rgba(255,255,255,.75);border-radius:1.5mm;background:rgba(255,255,255,.06);color:#fff;font-style:normal}
      .toc-seal b{display:block;color:#fff;font-size:4mm;line-height:1;font-weight:600}
      body.layout-enterprise .toc-seal b{font-size:4mm;line-height:1}
      /* Case-inspired type and editorial rhythm: calm hierarchy, generous Chinese line spacing, and compact data labels. */
      body.layout-enterprise .chapter-copy h1,body.layout-enterprise .topic-head h2,body.layout-enterprise .item-head h3,body.layout-enterprise .front-title{letter-spacing:0;font-weight:600}
      body.layout-enterprise .chapter-deck{display:flex;flex-direction:column;gap:2mm;margin-top:0;color:var(--muted)}
      body.layout-enterprise .chapter-deck b{color:var(--ink);font-size:16px;line-height:1.45;font-weight:600;letter-spacing:.015em}
      body.layout-enterprise .chapter-deck span{color:var(--muted);font-size:13px;line-height:1.7}
      body.layout-enterprise .toc-slogan{display:block;margin-top:1.5mm;color:var(--toc-color);font-size:11px;line-height:1.45;font-weight:600;letter-spacing:.01em}
      body.layout-enterprise .toc-row p{margin-top:2.5mm;line-height:1.55}
      body.layout-enterprise .report-nav span{color:#5f756f;font-weight:500;letter-spacing:.01em}
      body.layout-enterprise .report-nav span.active{color:var(--nav-color);font-weight:600}
      body.layout-enterprise .item-copy{font-weight:400;letter-spacing:0;line-height:1.68}
      body.layout-enterprise .item-copy p{text-align:left;word-break:break-word}
      body.layout-enterprise .long-read .item-copy{line-height:1.7;column-gap:12mm}
      body.layout-enterprise .feature-item .item-copy p.lead{font-weight:500;line-height:1.62}
      body.layout-enterprise .topic-head h2:before{width:2.1mm;height:2.1mm;margin-right:3mm}
      body.layout-enterprise .running-chapter>b{font-weight:600;letter-spacing:.01em}
      body.layout-enterprise .table-title b{font-weight:600;letter-spacing:.01em}
      /* Round-4 polish: cover rhythm, dotted rings, tabular figures, ribbon waves. */
      body.layout-enterprise .cover-main{margin-top:34mm}
      body.layout-enterprise .cover-year{font-size:44px}
      body.layout-enterprise .cover-map{bottom:40mm}
      .cover-map b{box-shadow:0 0 0 1px rgba(255,255,255,.28)}
      .summary-card b,.overview-lens>b,.metric-card b,.chapter-meta b,.cover-year{font-variant-numeric:tabular-nums}
      .overview-page:after,.toc-page:after{content:"";position:absolute;left:0;right:0;bottom:0;height:16mm;pointer-events:none;background:radial-gradient(120% 130% at 18% 130%,color-mix(in srgb,var(--brand) 12%,white) 0 42%,transparent 43%),radial-gradient(150% 150% at 75% 150%,color-mix(in srgb,var(--brand) 8%,white) 0 46%,transparent 47%)}
      /* Round-5 editorial system: borrow the calmer white space, section bars, and concise story cues of leading reports. */
      body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{background-image:linear-gradient(180deg,#fff 0%,#f8fbfa 100%)}
      body.layout-enterprise .summary-card{border-radius:2mm;border-top-width:2px;box-shadow:0 4px 12px rgba(27,69,61,.04)}
      body.layout-enterprise .summary-card:after{width:32mm;height:32mm;right:-10mm;bottom:-15mm;opacity:.72}
      body.layout-enterprise .summary-card span{font-size:12px;line-height:1.4}
      body.layout-enterprise .overview-info b{font-size:11px;letter-spacing:.02em}
      body.layout-enterprise .overview-info span{font-size:10px;line-height:1.6}
      body.layout-enterprise .overview-bars>label{font-size:9px}
      body.layout-enterprise .chapter-bar{font-size:10px}
      body.layout-enterprise .toc-list{grid-template-columns:repeat(4,1fr);gap:4.5mm;margin-top:7mm}
      body.layout-enterprise .toc-row{min-height:40mm;padding:4.5mm;border-radius:0 0 2mm 2mm;box-shadow:0 4px 12px rgba(27,69,61,.04)}
      body.layout-enterprise .toc-row>span{font-size:25px}
      body.layout-enterprise .toc-row b{font-size:17px;line-height:1.35}
      body.layout-enterprise .toc-row small{font-size:9px;letter-spacing:.1em}
      body.layout-enterprise .toc-slogan{font-size:11.5px;line-height:1.45}
      body.layout-enterprise .toc-row p{font-size:9.5px;line-height:1.5}
      body.layout-enterprise .chapter-copy{padding-left:8mm;border-left:3px solid var(--chapter)}
      body.layout-enterprise .chapter-code{left:-2mm}
      body.layout-enterprise .focus-list p{display:flex;flex-direction:column;gap:1mm;line-height:1.45}
      body.layout-enterprise .focus-list p b{font-size:11px;font-weight:600}
      body.layout-enterprise .focus-list p small{color:var(--muted);font-size:9.5px;line-height:1.45}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-agenda,body.layout-enterprise .chapter-opener.density-sparse .chapter-spotlight{min-height:32mm;padding-top:4mm;padding-bottom:4mm}
      body.layout-enterprise .chapter-opener.density-sparse .chapter-editorial{padding-top:7mm;padding-bottom:8mm}
      body.layout-enterprise .report-nav{border-bottom-color:#e6efeb}
      /* Round-6 typography pass: stable real-font rendering and balanced editorial line breaks. */
      body.layout-enterprise h1,body.layout-enterprise h2,body.layout-enterprise h3{font-synthesis:none;text-wrap:balance}
      body.layout-enterprise .cover-main h1,body.layout-enterprise .chapter-copy h1{font-weight:600;letter-spacing:-.005em}
      body.layout-enterprise .topic-head h2,body.layout-enterprise .item-head h3{font-weight:600;letter-spacing:0}
      body.layout-enterprise .front-intro,body.layout-enterprise .quality-note p,body.layout-enterprise .overview-info span{color:#536b65}
      body.layout-enterprise .page-footer,body.layout-enterprise .report-figure figcaption{color:#71837e}
      .table-title em{margin-left:auto;color:var(--chapter);font-size:9px;font-style:normal;letter-spacing:.08em;white-space:nowrap}
      body.layout-enterprise .table-title em{font-size:10.5px}
      body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{background-image:radial-gradient(120% 130% at 18% 130%,color-mix(in srgb,var(--brand) 12%,white) 0 42%,transparent 43%),radial-gradient(150% 150% at 75% 150%,color-mix(in srgb,var(--brand) 8%,white) 0 46%,transparent 47%),linear-gradient(180deg,#fff 0%,#f8fbfa 100%)}
      /* Round-7 page rhythm: keep the overview as one composed spread instead of orphaning its metadata. */
      body.layout-enterprise .chapter-bar{grid-template-columns:7mm 33mm 1fr 15mm}
      body.layout-enterprise .chapter-bar em{font-size:8.5px;font-variant-numeric:tabular-nums}
      .toc-guide{position:relative;min-height:36mm;padding:5mm;border:1px dashed #bfd8d0;border-top:3px solid var(--brand);border-radius:0 0 3mm 3mm;background:linear-gradient(145deg,#f8fcfa,#fff)}.toc-guide>span{display:block;color:var(--brand);font-size:9px;font-weight:800;letter-spacing:.14em}.toc-guide>b{display:block;margin-top:3mm;color:var(--ink);font-size:14px;line-height:1.35}.toc-guide>p{margin:3mm 0 0;color:var(--muted);font-size:10px;line-height:1.55}.toc-guide-metrics{display:grid;grid-template-columns:1fr 1fr;gap:3mm;margin-top:3mm}.toc-guide-metrics div{padding:2mm 3mm;border-top:1px solid #d8e6e1}.toc-guide-metrics b,.toc-guide-metrics span{display:block}.toc-guide-metrics b{color:var(--brand);font-size:15px;line-height:1.1}.toc-guide-metrics span{margin-top:1mm;color:var(--muted);font-size:8px}.toc-guide-key{display:flex;gap:3mm;margin-top:3mm}.toc-guide-key span{display:inline-flex;align-items:center;gap:1.2mm;color:var(--muted);font-size:9px}.toc-guide-key i{display:block;width:2.2mm;height:2.2mm;border-radius:50%;background:var(--brand)}.toc-guide-key i.pending{background:#c8932c}
      body.layout-enterprise .overview-page{display:block;overflow:hidden}
      body.layout-enterprise .overview-story{display:grid;flex:none;min-height:0;height:auto}
      body.layout-enterprise .overview-info{margin-top:5mm;padding-top:0}
      body.layout-enterprise .overview-page:after{height:12mm}
      /* Cover imagery is intentionally conservative: charts and flowcharts stay inside their chapters. */
      /* Round-8 pagination pass: keep labels with their content and prevent headings stranded at page bottoms. */
      body.layout-enterprise .overview-story,body.layout-enterprise .overview-info,body.layout-enterprise .quality-note{break-inside:avoid-page}
      body.layout-enterprise .item-copy p{text-wrap:pretty}
      body.layout-enterprise .overview-info div{min-width:0}
      body.layout-enterprise .overview-info span{overflow-wrap:anywhere}
      @media print{
        body.layout-enterprise .topic-section{break-inside:avoid-page}
        body.layout-enterprise .topic-head,body.layout-enterprise .item-head{break-after:avoid;page-break-after:avoid}
        body.layout-enterprise .report-table-block:not(.is-long),body.layout-enterprise .report-figure{break-inside:avoid-page}
      }
      @media screen and (max-width:1200px){
        body.layout-enterprise{padding:0;background:#fff}
        body.layout-enterprise .report-shell{width:100%;margin:0;box-shadow:none}
        body.layout-enterprise .cover-page,body.layout-enterprise .overview-page,body.layout-enterprise .toc-page,body.layout-enterprise .chapter-opener{width:100%;min-height:0}
        body.layout-enterprise .cover-page,body.layout-enterprise .overview-page,body.layout-enterprise .toc-page,body.layout-enterprise .chapter-opener{padding-left:8vw;padding-right:8vw}
        body.layout-enterprise .cover-map{left:8vw;right:8vw}
        body.layout-enterprise .cover-bottom{left:8vw;right:8vw}
      }
      /* Round-9 publication pass: preserve visual blocks in print and keep the chapter footer usable on small screens. */
      body.layout-enterprise .summary-card,body.layout-enterprise .toc-row,body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight,body.layout-enterprise .report-table-block,body.layout-enterprise .report-figure{break-inside:avoid}
      @media print{
        body.layout-enterprise .summary-card,body.layout-enterprise .toc-row,body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight,body.layout-enterprise .report-table-block:not(.is-long),body.layout-enterprise .report-figure{box-shadow:none!important}
      }
      @media (prefers-reduced-motion: reduce){body.layout-enterprise .toc-row{transition:none}}
      @media screen and (max-width:1200px){
        body.layout-enterprise .chapter-signal{position:relative;left:auto;right:auto;bottom:auto;margin-top:6mm}
        body.layout-enterprise .chapter-meta{position:relative;right:auto;bottom:auto;margin-top:4mm;align-self:flex-end}
        body.layout-enterprise .chapter-opener:after{left:8vw;right:8vw;bottom:8mm}
      }
      /* Round-10 case-study language: introduce a restrained running ribbon and larger chapter numerals. */
      .chapter-ribbon{display:flex;align-items:center;justify-content:space-between;gap:4mm;margin:0 0 5mm;padding:0 0 2.5mm;border-bottom:1px solid var(--line);color:var(--chapter);font-size:9px;letter-spacing:.1em}
      .chapter-ribbon span{font-weight:800}.chapter-ribbon small{margin-left:2mm;color:var(--muted);font-size:7px;letter-spacing:.18em;font-weight:600}.chapter-ribbon em{color:var(--muted);font-size:8px;font-style:normal;letter-spacing:.02em}
      body.layout-enterprise .chapter-ribbon{margin:0 4mm 4mm;padding-bottom:3mm;border-bottom:2px solid color-mix(in srgb,var(--chapter) 22%,var(--line));font-size:10px}
      body.layout-enterprise .chapter-ribbon span{display:flex;align-items:center;gap:2mm;color:var(--deep);letter-spacing:.06em}
      body.layout-enterprise .chapter-ribbon span:before{content:"";width:6mm;height:2px;background:var(--chapter)}
      body.layout-enterprise .chapter-ribbon em{font-size:9px}
      body.layout-enterprise .toc-row{border-top:0;border-left:3px solid var(--toc-color);background:linear-gradient(90deg,color-mix(in srgb,var(--toc-color) 6%,white),#fff 54%)}
      body.layout-enterprise .toc-row>span{font-size:29px;line-height:.92;font-weight:800;letter-spacing:-.02em}
      body.layout-enterprise .toc-row:before{content:"";position:absolute;left:4.5mm;top:4.5mm;width:9mm;height:1px;background:color-mix(in srgb,var(--toc-color) 45%,transparent)}
      body.layout-enterprise .feature-item .item-copy p.lead{border:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line));border-left:4px solid var(--chapter);background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 7%,white),#fff 72%);box-shadow:none}
      body.layout-enterprise .disclosure-item:not(.feature-item) .item-copy>p.lead{padding-top:2mm;padding-bottom:2mm;background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 4%,white),transparent 72%)}
      .cover-map span.is-missing{opacity:.42}
      .standards-rail{display:grid;grid-template-columns:30mm minmax(0,1fr);gap:2mm 6mm;align-items:start;margin-top:5mm;padding:4mm 6mm;border:1px solid var(--line);border-top:3px solid var(--brand);background:linear-gradient(90deg,#f5faf8,#fff)}.standards-rail>div:first-child span{display:block;color:var(--brand);font-size:8px;font-weight:800;letter-spacing:.12em}.standards-rail>div:first-child b{display:block;margin-top:1.2mm;color:var(--ink);font-size:13px}.standards-rail p{margin:0;color:var(--muted);font-size:9px;line-height:1.45}.standards-pills{display:flex;flex-wrap:wrap;gap:1.5mm;margin-top:2mm}.standards-pills span{display:inline-flex;align-items:center;padding:1mm 2mm;border:1px solid #d8e6e1;border-radius:999px;color:#477067;background:#fff;font-size:8px;line-height:1.2}.standards-pills span:before{content:"";width:1.5mm;height:1.5mm;margin-right:1.2mm;border-radius:50%;background:#a7bcb5}.standards-pills span.pending{color:#8a6a2a;border-color:#e7d5a8;background:#fffaf0}.standards-pills span.pending:before{background:#c8932c}.assurance-path{grid-column:1/-1;margin-top:3mm;padding-top:3mm;border-top:1px solid #d8e6e1}.assurance-kicker{display:block;color:var(--brand);font-size:8px;font-weight:800;letter-spacing:.12em}.assurance-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3mm;margin-top:2mm}.assurance-step{position:relative;display:grid;grid-template-columns:6mm minmax(0,1fr);gap:2mm;align-items:center;min-height:8mm;padding:2mm 2.5mm;border:1px solid #d8e6e1;border-radius:2mm;background:#fff}.assurance-step:not(:last-child):after{content:"";position:absolute;right:-3mm;top:50%;width:3mm;height:1px;background:#c7d9d3}.assurance-step i{display:grid;place-items:center;width:5mm;height:5mm;border-radius:50%;color:#fff;background:var(--brand);font-size:7px;font-style:normal;font-weight:800}.assurance-step b{display:block;color:var(--ink);font-size:9px;line-height:1.15}.assurance-step small{display:block;margin-top:.8mm;color:var(--muted);font-size:7.5px;line-height:1.15}.assurance-step.pending{border-color:#e7d5a8;background:#fffaf0}.assurance-step.pending i{background:#c8932c}.assurance-step.pending b{color:#8a6a2a}
      /* Content QA cues: concise, non-blocking signals keep data review visible without overpowering the report. */
      .quality-note-body{min-width:0}.quality-chips{display:flex;flex-wrap:wrap;gap:1.5mm;margin-top:2.5mm}.quality-chip{display:inline-flex;align-items:center;min-height:5.5mm;padding:1mm 2.2mm;border:1px solid var(--line);border-radius:999px;color:var(--muted);background:#fff;font-size:8.5px;line-height:1.25;white-space:nowrap}.quality-chip.warn{border-color:#e7c98f;color:#8b5b12;background:#fff8e8}.quality-chip.info{border-color:#cfe2dc;color:#2f6b60;background:#f1f8f5}
      body.layout-enterprise .quality-note{grid-template-columns:31mm minmax(0,1fr);align-items:start}.quality-note-body p{margin:0}
      body.layout-enterprise .quality-chip{font-size:9px}
      .cell-empty{color:#a47732;font-style:italic;letter-spacing:.02em}.empty-cell{background:#fffaf0!important;color:#a47732}.empty-cell.numeric-column{text-align:right}
      .quality-task-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2mm;margin-top:3mm;padding-top:3mm;border-top:1px solid color-mix(in srgb,var(--quality-color,var(--brand)) 18%,var(--line));break-inside:avoid}.quality-task{min-width:0;padding:2.5mm 3mm;border-left:2px solid var(--quality-color,var(--brand));background:rgba(255,255,255,.72)}.quality-task b{display:flex;align-items:baseline;gap:2mm;color:var(--ink);font-size:9.5px;line-height:1.35}.quality-task b span{color:var(--quality-color,var(--brand));font-size:8.5px;letter-spacing:.08em}.quality-task small{display:block;margin-top:1.2mm;color:var(--muted);font-size:8.5px;line-height:1.45}.layout-enterprise .quality-task b{font-size:10px}.layout-enterprise .quality-task small{font-size:9px}
      .quality-metric-strip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2mm;margin-top:3mm}.quality-metric{min-width:0;padding:2.5mm 3mm;border:1px solid var(--line);border-radius:2.5mm;background:rgba(255,255,255,.82)}.quality-metric span{display:block;color:var(--muted);font-size:8px;letter-spacing:.04em}.quality-metric b{display:block;margin-top:1mm;color:var(--quality-color,var(--brand));font-size:14px;line-height:1.1;font-variant-numeric:tabular-nums}.quality-metric small{display:block;margin-top:1mm;color:var(--muted);font-size:7.5px;line-height:1.25}.quality-metric.warn{border-color:#e7c98f;background:#fffaf0}.quality-metric.warn b{color:#9a691b}.quality-metric.info{border-color:#cfe2dc;background:#f6fbf8}.quality-metric.info b{color:#2f6b60}
      .chapter-coverage{display:flex;flex-wrap:wrap;align-items:center;gap:1.5mm;margin-top:2.5mm;padding-top:2.5mm;border-top:1px solid color-mix(in srgb,var(--quality-color,var(--brand)) 14%,var(--line))}.chapter-coverage>span{margin-right:.5mm;color:var(--muted);font-size:8px;font-weight:800;letter-spacing:.08em}.chapter-coverage b{display:inline-flex;align-items:center;gap:1.2mm;padding:1.1mm 2mm;border:1px solid color-mix(in srgb,var(--coverage) 24%,var(--line));border-radius:999px;color:var(--coverage);background:color-mix(in srgb,var(--coverage) 6%,#fff);font-size:8px;font-weight:700;line-height:1.2}.chapter-coverage b i{font-style:normal;font-variant-numeric:tabular-nums}.chapter-coverage b small{font-size:7px;font-weight:500;opacity:.78}.chapter-coverage b.missing{color:#7c8581;border-color:#d9e1de;background:#f7faf8}.chapter-coverage b.missing i{color:#a1aaa6}
      @media screen and (max-width:1200px){.quality-task-list{grid-template-columns:1fr 1fr}.quality-task:last-child:nth-child(odd){grid-column:1/-1}}
      @media screen and (max-width:1200px){.quality-metric-strip{grid-template-columns:1fr 1fr}}
      .item-head h3{min-width:0}.item-quality-note{display:block;margin-top:1.5mm;color:var(--muted);font-size:9px;font-weight:500;line-height:1.35;letter-spacing:.03em}.item-status{display:inline-flex;align-items:center;gap:1.3mm;padding:1.2mm 2.5mm;border:1px solid #e7c98f;border-radius:999px;color:#8a5d14;background:#fff6e3;font-size:9px;font-style:normal;white-space:nowrap}.item-status:before{content:"";width:1.6mm;height:1.6mm;border-radius:50%;background:currentColor}.item-status.pending{border-color:#d9c591;color:#846b2a;background:#fff9e9}.item-status.draft{border-color:#d7b8b2;color:#92564d;background:#fff4f1}.item-status.warn{border-color:#e7c98f;color:#8a5d14;background:#fff6e3}.chapter-quality{display:grid;grid-template-columns:auto auto 1fr;gap:2.5mm;align-items:baseline;margin-top:3.5mm;padding-top:3mm;border-top:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line));font-size:9px}.chapter-quality span{color:var(--muted);letter-spacing:.06em}.chapter-quality b{font-size:11px;color:var(--chapter)}.chapter-quality small{color:var(--muted);font-size:9px;line-height:1.4;text-align:right}.chapter-quality.warn b{color:#9a691b}.chapter-quality.ok b{color:var(--chapter)}
      body.layout-enterprise .item-quality-note{font-size:10px;line-height:1.3}.layout-enterprise .item-status{font-size:10px}.layout-enterprise .chapter-quality{margin-top:3mm;padding-top:2.5mm}.layout-enterprise .chapter-quality b{font-size:12px}.layout-enterprise .chapter-quality small{font-size:9.5px}
      @media screen and (max-width:1200px){body.layout-enterprise .chapter-quality{grid-template-columns:auto auto;row-gap:1mm}.chapter-quality small{text-align:left;grid-column:1/-1}.item-status{justify-self:start}}
      @media print{body.layout-enterprise .chapter-ribbon{break-after:avoid;page-break-after:avoid}}
      @media print{html,body{background:#fff}.report-shell,body.layout-enterprise .report-shell{width:auto;margin:0;box-shadow:none}.screen-only{display:none!important}.print-only{display:block}.cover-page,.overview-page,.toc-page,.chapter-opener{margin:0}.chapter-content{padding:0}.topic-section:last-child,.disclosure-item:last-child{margin-bottom:0}.table-scroll{overflow:visible;border-radius:0}.report-table-block.is-long{break-inside:auto}table{page-break-inside:auto}tr{page-break-inside:avoid}}
      @media screen{.overview-page,.toc-page,.chapter-opener,.cover-page,.back-cover{border-bottom:12px solid var(--ground)}.chapter-content{padding:18mm 16mm}.report-shell{overflow:hidden}body.layout-enterprise .chapter-content{padding:14mm 17mm}}
       /* Round-11 print flow: keep sparse chapter shells from producing footer-only or header-only pages. */
       @media print{body.layout-enterprise .topic-section{break-inside:auto;margin-bottom:0}body.layout-enterprise .page-footer{margin-top:0;break-before:avoid;page-break-before:avoid;break-inside:auto;page-break-inside:auto}}
       /* Round-12 TOC flow: move the disclosure-count badge out of the title line so it cannot collide with long chapter names. */
       body.layout-enterprise .toc-row>em{top:auto;right:4.5mm;bottom:4.5mm;padding:1mm 2mm;border-radius:999px;color:var(--toc-color);background:color-mix(in srgb,var(--toc-color) 8%,#fff);font-size:8px}
       /* Case-44 editorial TOC: use a full-width reading rail so the guide reads like an executive summary, not a fourth narrow card. */
       body.layout-enterprise .toc-list{grid-template-columns:repeat(3,minmax(0,1fr));gap:5mm}
       body.layout-enterprise .toc-guide{grid-column:1/-1;display:grid;grid-template-columns:42mm minmax(0,1fr) 58mm 28mm;gap:2mm 6mm;align-items:center;min-height:27mm;padding:4.5mm 6mm;border:1px solid #cfe2dc;border-top:3px solid var(--brand);border-radius:0 0 3mm 3mm;background:linear-gradient(110deg,#f3faf7 0%,#fff 62%,#fffaf0 100%);box-shadow:0 7px 18px rgba(27,69,61,.04)}
       body.layout-enterprise .toc-guide>span{grid-column:1;grid-row:1 / span 2;align-self:start;margin-top:1mm;color:var(--brand);font-size:9px;line-height:1.35;letter-spacing:.1em;white-space:nowrap}
       body.layout-enterprise .toc-guide>b{grid-column:2;grid-row:1;margin:0;color:var(--ink);font-size:17px;line-height:1.35}
       body.layout-enterprise .toc-guide>p{grid-column:2;grid-row:2;margin:0;max-width:none;color:#536b65;font-size:10.5px;line-height:1.55}
       body.layout-enterprise .toc-guide-metrics{grid-column:3;grid-row:1 / span 2;align-self:stretch;display:grid;grid-template-columns:1fr 1fr;gap:3mm;margin:0;padding-left:4mm;border-left:1px solid #d8e6e1}
       body.layout-enterprise .toc-guide-metrics div{display:flex;flex-direction:column;justify-content:center;padding:0;border-top:0}
       body.layout-enterprise .toc-guide-metrics b{font-size:18px;line-height:1.1}
       body.layout-enterprise .toc-guide-metrics span{margin-top:1.2mm;font-size:9px;line-height:1.35}
       body.layout-enterprise .toc-guide-key{grid-column:4;grid-row:1 / span 2;flex-direction:column;align-items:flex-start;gap:2mm;margin:0;padding-left:2mm;border-left:1px solid #e8dfc9}
       body.layout-enterprise .toc-guide-key span{font-size:9.5px}
       /* Case-45 status accent: make the publication state visible through a small color cue and not text alone. */
       body.layout-enterprise .cover-status{grid-template-columns:auto;position:absolute;overflow:hidden;padding:2.5mm 4mm 2.5mm 6mm;background:rgba(7,57,52,.28);box-shadow:0 6px 16px rgba(5,46,42,.12)}
       body.layout-enterprise .cover-status:before{content:"";position:absolute;left:2.5mm;top:2.8mm;width:2mm;height:2mm;border-radius:50%;background:#8fe0ce;box-shadow:0 0 0 1px rgba(255,255,255,.24)}
       body.layout-enterprise .cover-status.needs-review{border-color:rgba(247,205,123,.78);background:rgba(104,71,19,.28)}
       body.layout-enterprise .cover-status.needs-review:before{background:#f0b84f}
       body.layout-enterprise .cover-status.ready{border-color:rgba(143,224,206,.72)}
       body.layout-enterprise .cover-status b{letter-spacing:.04em}
       /* Case-46 chapter QA cue: repeat the same status language inside each chapter opener. */
       body.layout-enterprise .chapter-quality span{display:inline-flex;align-items:center;gap:1.5mm}
       body.layout-enterprise .chapter-quality span:before{content:"";width:2mm;height:2mm;border-radius:50%;background:var(--chapter);box-shadow:0 0 0 1px color-mix(in srgb,var(--chapter) 30%,white)}
       body.layout-enterprise .chapter-quality.warn span:before{background:#c48a28;box-shadow:0 0 0 1px #e7c98f}
       body.layout-enterprise .chapter-quality.warn{background:linear-gradient(90deg,#fffaf0,transparent 70%)}
       body.layout-enterprise .chapter-quality.ok{background:linear-gradient(90deg,#f1f8f5,transparent 70%)}
       /* Case-48 assurance meter: expose pathway readiness without inventing a report score. */
       .assurance-head{display:flex;align-items:baseline;justify-content:space-between;gap:4mm}
       .assurance-head>b{display:inline-flex;align-items:baseline;gap:1.5mm;color:var(--brand);font-size:13px;font-variant-numeric:tabular-nums}
       .assurance-head>b small{color:var(--muted);font-size:8px;font-weight:500}
       .assurance-progress{height:2mm;margin-top:2mm;overflow:hidden;border-radius:99px;background:#e8efec}
       .assurance-progress i{display:block;width:var(--assurance-share,0%);height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--brand),#83cdbb)}
       body.layout-enterprise .assurance-head>b{font-size:14px}
       body.layout-enterprise .assurance-progress{height:2.2mm;margin-top:2.5mm}
      /* Case-47 trace rail: show structured industry, standard, KPI and evidence links as compact editorial tags. */
       .coverage-tags{display:flex;flex-wrap:wrap;gap:1.5mm;margin:-1mm 0 4mm;padding:2mm 0;border-top:1px solid color-mix(in srgb,var(--chapter) 14%,var(--line));border-bottom:1px solid color-mix(in srgb,var(--chapter) 10%,var(--line))}
       .coverage-tag{display:inline-flex;align-items:center;min-width:0;max-width:100%;gap:1.2mm;padding:1mm 2mm;border:1px solid #d8e6e1;border-radius:999px;background:#fbfdfc;color:#476b63;font-size:8.5px;line-height:1.3}
       .coverage-tag i{flex:none;color:var(--chapter);font-size:7px;font-style:normal;font-weight:800;letter-spacing:.05em}
       .coverage-tag b{flex:none;color:var(--ink);font-size:8px;font-weight:700}
       .coverage-tag em{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:8px;font-style:normal}
       .coverage-tag.coverage-evd{border-color:#e7d5a8;background:#fffaf0}.coverage-tag.coverage-evd i{color:#a06b19}.coverage-tag.coverage-std i{color:#546db2}.coverage-tag.coverage-kpi i{color:#188060}
       body.layout-enterprise .coverage-tags{gap:1.8mm;margin:-1mm 0 5mm;padding:2.5mm 0}
       body.layout-enterprise .coverage-tag{font-size:9px;padding:1.1mm 2.2mm}
       body.layout-enterprise .coverage-tag i{font-size:7.5px}.layout-enterprise .coverage-tag b{font-size:8.5px}.layout-enterprise .coverage-tag em{font-size:8.5px}
       /* Case-49 table context rail: surface only the metadata that actually exists for a table. */
       .table-meta{display:flex;flex-wrap:wrap;gap:1.5mm 4mm;margin:-1mm 0 3mm;padding:1.8mm 0;border-top:1px solid color-mix(in srgb,var(--chapter) 12%,var(--line));border-bottom:1px solid color-mix(in srgb,var(--chapter) 10%,var(--line));color:var(--muted)}
       .table-meta span{display:inline-flex;align-items:baseline;gap:1.2mm;min-width:0;max-width:100%;font-size:8px;line-height:1.35}
       .table-meta b{flex:none;color:var(--chapter);font-size:8px;font-weight:700}
       .table-meta em{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-style:normal}
       body.layout-enterprise .table-meta{gap:1.8mm 5mm;margin:-1mm 0 3.5mm;padding:2mm 0}
       body.layout-enterprise .table-meta span{font-size:9px}.layout-enterprise .table-meta b{font-size:8.5px}.layout-enterprise .table-meta em{font-size:8.5px}
       /* Case-50 review hierarchy: distinguish urgent, next and information-only tasks using the established status palette. */
       .quality-task.priority-high{border-left-color:#a34e42;background:#fff5f2}.quality-task.priority-high b span{color:#a34e42}
       .quality-task.priority-mid{border-left-color:#c48a28;background:#fffaf0}.quality-task.priority-mid b span{color:#a06b19}
       .quality-task.priority-info{border-left-color:#2f786b;background:#f1f8f5}.quality-task.priority-info b span{color:#2f786b}
       /* Case-51 empty-state card: turn missing narrative into a calm, actionable editorial note. */
       body.layout-enterprise .empty-copy{position:relative;display:flex;align-items:baseline;gap:2mm;padding:4.5mm 5mm 4.5mm 11mm;border:1px dashed #e7c98f;border-left:3px solid #c48a28;border-radius:0 2mm 2mm 0;background:linear-gradient(105deg,#fffaf0 0%,#fff 72%);color:#6f6859;font-size:14px;line-height:1.65}
       body.layout-enterprise .empty-copy:before{content:"!";position:absolute;left:4mm;top:50%;display:grid;place-items:center;width:4.5mm;height:4.5mm;transform:translateY(-50%);border-radius:50%;color:#fff;background:#c48a28;font-size:10px;font-weight:800;line-height:1}
       body.layout-enterprise .empty-copy span{flex:none;margin:0;color:#9a691b;font-size:14px;font-weight:700;letter-spacing:.02em}
       /* Case-52 formal disclosure mode: a cleaner cover, TOC and chapter opener for external audiences. */
       body.layout-enterprise.formal{--ink:#17302e;--muted:#667a75;--line:#d5e0dc;--paper:#f4f7f5;--brand:#0c5b50;--steel:#1d5f8a;--gold:#c58c35}
       body.layout-enterprise.formal .cover-page{page:wide-cover;position:relative;display:flex;flex-direction:column;justify-content:space-between;padding:22mm 24mm 16mm;color:#fff;background:linear-gradient(125deg,#0a3f3a 0%,#0c5b50 55%,#143d4d 100%)}
       body.layout-enterprise.formal .cover-page.has-photo{background:linear-gradient(90deg,rgba(10,63,58,.94) 0%,rgba(10,63,58,.72) 52%,rgba(20,61,77,.30) 100%)}
       body.layout-enterprise.formal .cover-page .cover-photo{position:absolute;inset:0;z-index:0;clip-path:none;background:#0a3f3a}
       body.layout-enterprise.formal .cover-page .cover-photo img{width:100%;height:100%;object-fit:cover;opacity:.32}
       body.layout-enterprise.formal .cover-page>*{position:relative;z-index:1}
       body.layout-enterprise.formal .cover-brand{font-size:16px;letter-spacing:.06em;opacity:.78}
       body.layout-enterprise.formal .cover-main{max-width:172mm;margin-top:16mm}
       body.layout-enterprise.formal .cover-kicker{display:block;margin-bottom:6mm;color:#aee0d5;font-size:11px;font-weight:700;letter-spacing:.22em}
       body.layout-enterprise.formal .cover-main h1{font-size:46px;line-height:1.16;letter-spacing:.01em}
       body.layout-enterprise.formal .cover-company{margin-top:8mm;font-size:20px;font-weight:500;opacity:.92}
       body.layout-enterprise.formal .cover-rule{width:34mm;height:2px;margin:10mm 0 7mm;background:#c58c35}
       body.layout-enterprise.formal .cover-year{font-size:38px;font-weight:700;letter-spacing:.04em}
       body.layout-enterprise.formal .cover-year small{display:block;margin-top:3mm;font-size:11px;letter-spacing:.12em;opacity:.75;font-weight:400}
       body.layout-enterprise.formal .cover-footer{display:flex;justify-content:space-between;align-items:end;padding-top:5mm;border-top:1px solid rgba(255,255,255,.22);font-size:10px;letter-spacing:.08em;opacity:.72}
       body.layout-enterprise.formal .overview-page{display:none}
       body.layout-enterprise.formal .toc-page{page:wide-front;background:#f4f7f5;padding:14mm 24mm 13mm}
       body.layout-enterprise.formal .toc-hero{height:38mm;margin:0 0 4mm}
       body.layout-enterprise.formal .toc-intro{font-size:11px;line-height:1.45}
       body.layout-enterprise.formal .formal-toc-list{display:flex;flex-direction:column;gap:0;margin-top:5mm;break-inside:auto}
       body.layout-enterprise.formal .formal-toc-list .toc-row{display:grid;grid-template-columns:14mm minmax(0,1fr) auto;gap:5mm;align-items:center;padding:4mm 0;border-bottom:1px solid var(--line);min-height:auto;background:transparent;border-radius:0;break-inside:avoid;page-break-inside:avoid}
       body.layout-enterprise.formal .formal-toc-list .toc-row>span{color:var(--toc-color);font-size:26px;font-weight:800}
       body.layout-enterprise.formal .formal-toc-list .toc-row b{font-size:18px;font-weight:600}
       body.layout-enterprise.formal .formal-toc-list .toc-row small{display:block;font-size:10px;letter-spacing:.12em;color:var(--muted);text-transform:uppercase}
       body.layout-enterprise.formal .formal-toc-list .toc-row .toc-slogan{display:block;margin-top:1mm;font-size:12px;color:var(--muted);font-weight:400;letter-spacing:0}
       body.layout-enterprise.formal .formal-toc-list .toc-row p{margin-top:1.5mm;font-size:11px;line-height:1.4;color:var(--muted)}
       body.layout-enterprise.formal .formal-toc-list .toc-row em{align-self:start;font-size:11px;color:var(--muted)}
       body.layout-enterprise.formal .chapter-opener.formal-opener{page:wide-chapter;background:linear-gradient(150deg,#f9fcfb 0%,#fff 62%,#f4f7f5 100%)}
       body.layout-enterprise.formal .formal-opener .chapter-orbit{display:none}
       body.layout-enterprise.formal .formal-opener .chapter-copy h1{color:#17302e}
       body.layout-enterprise.formal .formal-opener .chapter-deck b{color:#0c5b50}
       body.layout-enterprise.formal .chapter-content.formal-content .item-quality-note,
       body.layout-enterprise.formal .chapter-content.formal-content .item-status,
       body.layout-enterprise.formal .chapter-content.formal-content .coverage-tags{display:none}
       body.layout-enterprise.formal .chapter-content.formal-content .disclosure-item.has-missing{border-left:1px solid var(--line)}
       body.layout-enterprise.formal .chapter-content.formal-content .disclosure-item.has-missing .item-head h3{color:inherit}
       body.layout-enterprise.formal .back-cover.formal-back-cover{background:linear-gradient(160deg,#0b4b45 0%,#0c5b50 55%,#143d4d 100%)}
       body.layout-enterprise.formal .back-cover.formal-back-cover .back-note{opacity:.55}
       /* Case-54 cover fallback: a restrained topographic mark keeps image-free covers intentional. */
       body.layout-enterprise.formal .formal-cover:before{content:"";position:absolute;right:-36mm;top:-58mm;width:178mm;height:178mm;border:1px solid rgba(174,224,213,.22);border-radius:50%;box-shadow:0 0 0 15mm rgba(174,224,213,.035),0 0 0 30mm rgba(174,224,213,.028),0 0 0 45mm rgba(174,224,213,.02);pointer-events:none}
       body.layout-enterprise.formal .formal-cover:after{content:"";position:absolute;left:24mm;bottom:31mm;width:54mm;height:22mm;border-left:1px solid rgba(197,140,53,.65);border-bottom:1px solid rgba(197,140,53,.65);opacity:.85;pointer-events:none}
       body.layout-enterprise.formal .formal-cover.has-photo:before{opacity:.45}
       body.layout-enterprise.formal .formal-cover.has-photo:after{opacity:.6}
       body.layout-enterprise .report-table-block.is-long .table-scroll{overflow:visible}
       body.layout-enterprise .report-table-block.is-long table{table-layout:fixed}
       body.layout-enterprise .report-table-block.is-long th,body.layout-enterprise .report-table-block.is-long td{padding-top:2.2mm;padding-bottom:2.2mm}
       body.layout-enterprise .report-table-block.is-long .table-title{break-after:avoid;page-break-after:avoid}
       body.layout-enterprise .report-table-block.is-long thead th{box-shadow:inset 0 -2px color-mix(in srgb,var(--chapter) 26%,var(--line))}
       .report-table-block.is-continuation{margin-top:5mm;break-before:auto;page-break-before:auto}
       .report-table-block.is-continuation .table-title{margin-bottom:2mm;padding-top:1mm}
       .report-table-block.is-continuation .table-title span{font-size:8px;opacity:.8}
       .report-table-block.is-continuation .table-title b{font-size:12px;font-weight:600}
       .report-table-block.is-continuation .table-title em{font-size:8px}
       @media print{.report-table-block.is-continuation{break-inside:auto}.report-table-block.is-continuation .table-title{break-after:avoid;page-break-after:avoid}}
       /* Citation layer: readable superscripts in the sentence and a compact footnote block below each item. */
       .citation-marker{font-size:.68em;line-height:0;vertical-align:super;margin-left:.3mm}
       .citation-marker a{color:var(--chapter);text-decoration:none;font-weight:800}
       .citation-missing{color:#a34e42}
       .item-footnotes{margin:6mm 0 0;padding:3mm 0 0;border-top:1px solid var(--line);color:var(--muted);font-size:9px;line-height:1.55;break-before:avoid;page-break-before:avoid;break-inside:avoid;page-break-inside:avoid;orphans:3;widows:3}
       .item-footnotes .footnote-title{margin-bottom:1.5mm;color:var(--chapter);font-weight:800;letter-spacing:.06em}
       .item-footnotes ol{margin:0;padding-left:5mm}.item-footnotes li{padding:.6mm 0}.item-footnotes .footnote-number{color:var(--chapter);font-weight:800}
       @media print{.item-footnotes{break-inside:avoid;page-break-inside:avoid}}
     `;
  }

  function build(payload = {}, options = {}) {
    const mode = String(options?.mode || payload.reportMode || payload.report_mode || "review").toLowerCase().trim();
    const isDisclosure = mode === "disclosure";
    const report = payload.report || {};
    const rows = (payload.rows || payload.data || []).filter(rowHasData);
    const chapters = groupRows(rows);
    const company = report.company_name || report.companyName || "企业名称待完善";
    const year = report.report_year || report.reportYear || new Date().getFullYear();
    const period = report.report_period || report.reportPeriod || "年度";
    const title = report.name || `${year} 年 ESG 报告`;
    const compilation = payload.compilation || [];
    const coverage = payload.coverage_matrix
      || payload.coverageMatrix
      || report.coverage_matrix
      || report.coverageMatrix
      || report.industry_coverage_matrix
      || report.industryCoverageMatrix;
    const coverageEntries = coverageRows(coverage);
    const coverageEvidenceCount = coverageEntries.filter(entry => String(entry.evidence || "").trim()).length;
    const sourceRegistry = payload.report_sources
      || payload.reportSources
      || report.report_sources
      || report.reportSources
      || [];
    const sourceItems = Array.isArray(sourceRegistry)
      ? sourceRegistry
      : (Array.isArray(sourceRegistry?.rows) ? sourceRegistry.rows : (sourceRegistry ? [sourceRegistry] : []));
    const sourceCount = sourceItems.filter(source => source && (typeof source !== "object" || Object.values(source).some(value => String(value ?? "").trim()))).length;
    const brandColor = String(report.brand_color || report.brandColor || "").trim();
    const safeBrand = /^#[0-9a-f]{6}$/i.test(brandColor) ? brandColor : palette.brand;
    const coverCandidates = rows.flatMap(row => row.assets || []).filter(asset => String(asset?.data_url || asset?.dataUrl || "").trim());
    const coverAsset = payload.coverAsset
      || coverCandidates.find(asset => /^(cover|photo|image)$/i.test(asset?.asset_type || asset?.assetType || ""));
    const coverImage = String(report.cover_image || report.coverImage || coverAsset?.data_url || coverAsset?.dataUrl || "").trim();
    const coverMedia = coverImage ? `<div class="cover-photo"><img src="${escapeHtml(coverImage)}" alt="报告封面视觉"></div>` : "";
    const tocHero = `<div class="toc-hero${coverImage ? " has-image" : ""}">${coverImage ? `<img src="${escapeHtml(coverImage)}" alt="报告视觉">` : ""}<div><b>目录</b><span>CONTENTS</span></div><i class="toc-seal"><b>澄</b><b>见</b></i></div>`;
    const companyMissing = !String(report.company_name || report.companyName || "").trim() || /未填写|待补充|待完善/.test(company);
    const missingCount = rows.filter(rowHasMissing).length + (companyMissing ? 1 : 0);
    const placeholderTokenCount = rows.reduce((total, row) => total + ((String(row.content || "").match(placeholderPattern) || []).length), 0);
    const reviewCounts = rows.reduce((counts, row) => {
      const key = String(row.review_status || row.reviewStatus || "draft").trim() || "draft";
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {});
    const pendingReviewCount = reviewCounts.pending_review || reviewCounts.pending || 0;
    const draftCount = reviewCounts.draft || 0;
    const approvedCount = reviewCounts.approved || 0;
    const reportYearText = String(year);
    const yearMismatchCount = rows.reduce((total, row) => {
      const mentions = String(row.content || "").match(/20\d{2}年(?:度)?/g) || [];
      return total + mentions.filter(mention => !mention.startsWith(`${reportYearText}年`)).length;
    }, 0);
    const emptyMetricValueCount = rows.reduce((total, row) => total + (rowHasEmptyMetric(row) ? tableList(row).reduce((count, table) => count + meaningfulRows(table).filter(tableRow => tableRowLabel(tableRow) && !tableRowValue(tableRow)).length, 0) : 0), 0);
    const genericDraftCount = rows.filter(row => /(模板快速生成|只反映当前已填写资料|按模板快速填写|示例数据|版式测试|建议形成)/.test(String(row.content || ""))).length;
    const expectedChapterNames = Object.keys(chapterThemes);
    const uncoveredChapterCount = expectedChapterNames.filter(name => !chapters.some(chapter => chapter.name === name)).length;
    const chapterCoverageHtml = `<div class="chapter-coverage"><span>章节覆盖</span>${expectedChapterNames.map((name, index) => { const theme = themeFor(name, index); const covered = chapters.some(chapter => chapter.name === name); return `<b class="${covered ? "covered" : "missing"}" style="--coverage:${theme.color}"><i>${theme.code}</i>${escapeHtml(name)}<small>${covered ? "已覆盖" : "待确认"}</small></b>`; }).join("")}</div>`;
    const visualCount = rows.reduce((total, row) => total + (row.assets || []).length, 0);
    const tableCount = rows.reduce((total, row) => {
      const data = row.table_data || row.table || {};
      const tables = data.tables?.length ? data.tables : (data.columns ? [data] : []);
      return total + tables.filter(table => meaningfulRows(table).length).length;
    }, 0);
    const needsReview = Boolean(missingCount || pendingReviewCount || draftCount || yearMismatchCount || emptyMetricValueCount || genericDraftCount);
    const qualityLabel = needsReview ? "内部审核稿" : "报告预览稿";
    const qualityColor = needsReview ? palette.amber : palette.brand;
    const coverStatusDetail = needsReview ? `${pendingReviewCount + draftCount || missingCount || 0} 项待处理` : "基础检查通过";
    const coverStatusTone = needsReview ? "needs-review" : "ready";
    const qualitySignals = [];
    if (placeholderTokenCount) qualitySignals.push({ tone: "warn", text: `占位符 ${placeholderTokenCount} 处` });
    if (pendingReviewCount) qualitySignals.push({ tone: "warn", text: `待审核 ${pendingReviewCount} 项` });
    if (draftCount) qualitySignals.push({ tone: "warn", text: `草稿 ${draftCount} 项` });
    if (yearMismatchCount) qualitySignals.push({ tone: "warn", text: `年份表述疑似不一致 ${yearMismatchCount} 处` });
    if (emptyMetricValueCount) qualitySignals.push({ tone: "warn", text: `指标空值 ${emptyMetricValueCount} 项` });
    if (genericDraftCount) qualitySignals.push({ tone: "warn", text: `模板化语句 ${genericDraftCount} 项` });
    if (uncoveredChapterCount) qualitySignals.push({ tone: "info", text: `未覆盖标准章节 ${uncoveredChapterCount} 个` });
    if (!coverageEntries.length) qualitySignals.push({ tone: "info", text: "行业/标准映射未填" });
    else if (coverageEvidenceCount < coverageEntries.length) qualitySignals.push({ tone: "info", text: `证据回链不完整 ${coverageEntries.length - coverageEvidenceCount} 条` });
    if (!sourceCount) qualitySignals.push({ tone: "info", text: "来源文档登记未填" });
    if (!compilation.length) qualitySignals.push({ tone: "info", text: "编制依据未填" });
    if (!visualCount) qualitySignals.push({ tone: "info", text: "暂无图表/配图" });
    const qualitySignalHtml = qualitySignals.map(signal => `<span class="quality-chip ${signal.tone}">${escapeHtml(signal.text)}</span>`).join("");
    const qualitySummary = qualitySignals.length
      ? "自动核查发现以下事项，建议在正式发布前完成业务复核、管理层审阅和适用的鉴证程序。"
      : "自动核查未发现明显占位或审核状态问题，正式发布前仍应完成业务复核和适用的鉴证程序。";
    const approvedPlaceholderItemCount = rows.filter(row => rowReviewStatus(row) === "approved" && rowHasMissing(row)).length;
    const qualityTasks = [];
    if (placeholderTokenCount || pendingReviewCount || draftCount) qualityTasks.push({ title: "先闭环内容审核", detail: `${placeholderTokenCount || 0} 处占位符 · ${approvedPlaceholderItemCount} 项需退回复核` });
    if (yearMismatchCount || !compilation.length) qualityTasks.push({ title: "统一年度与编制口径", detail: `${yearMismatchCount || 0} 处年份疑点 · 编制依据${compilation.length ? "已填" : "待补"}` });
    if (uncoveredChapterCount) qualityTasks.push({ title: "确认章节适用性", detail: `还有 ${uncoveredChapterCount} 个标准章节未覆盖，需标注适用或不适用理由` });
    if (emptyMetricValueCount || !visualCount) qualityTasks.push({ title: "补齐数据与证据", detail: `${emptyMetricValueCount || 0} 项指标空值 · ${visualCount || 0} 项视觉资料` });
    if (!coverageEntries.length || coverageEvidenceCount < coverageEntries.length) qualityTasks.push({ title: "补充行业与标准映射", detail: coverageEntries.length ? `${coverageEntries.length - coverageEvidenceCount} 条映射缺少证据回链` : "建立行业、适用标准、关键指标与证据回链" });
    if (!sourceCount) qualityTasks.push({ title: "登记来源文档", detail: "补充文件名称、版本/日期、页码或段落定位，保证内容可追溯" });
    const qualityMetricHtml = `<div class="quality-metric-strip"><div class="quality-metric"><span>审核完成</span><b>${approvedCount}/${rows.length}</b><small>已标记 approved</small></div><div class="quality-metric ${pendingReviewCount || draftCount ? "warn" : ""}"><span>待处理</span><b>${pendingReviewCount + draftCount}</b><small>待审核 / 草稿</small></div><div class="quality-metric ${placeholderTokenCount ? "warn" : ""}"><span>占位符</span><b>${placeholderTokenCount}</b><small>需替换或说明</small></div><div class="quality-metric ${sourceCount ? "" : "info"}"><span>来源文档</span><b>${sourceCount}</b><small>已登记文件</small></div></div>`;
    const qualityTaskHtml = qualityTasks.length ? `<div class="quality-task-list">${qualityTasks.map((task, index) => { const priority = index === 0 ? "priority-high" : index < 3 ? "priority-mid" : "priority-info"; return `<div class="quality-task ${priority}"><b><span>${String(index + 1).padStart(2, "0")}</span>${escapeHtml(task.title)}</b><small>${escapeHtml(task.detail)}</small></div>`; }).join("")}</div>` : "";
    const chapterBars = chapters.map((chapter, index) => {
      const theme = themeFor(chapter.name, index);
      const count = chapter.topics.reduce((sum, topic) => sum + topic.items.length, 0);
      const percent = rows.length ? Math.max(8, Math.round(count / rows.length * 100)) : 0;
      return `<div class="chapter-bar" style="--bar:${theme.color};--share:${percent}%"><span>${theme.code}</span><b>${escapeHtml(chapter.name)}</b><i></i><em>${count} · ${percent}%</em></div>`;
    }).join("");
    const coverMap = Object.keys(chapterThemes).map((name, index) => {
      const theme = themeFor(name, index);
      const covered = chapters.some(chapter => chapter.name === name);
      return `<span class="${covered ? "" : "is-missing"}" style="--cover-chapter:${theme.color}"><b>${theme.code}</b>${escapeHtml(name)}</span>`;
    }).join("");
    const toc = chapters.map((chapter, index) => {
      const theme = themeFor(chapter.name, index);
      const count = chapter.topics.reduce((sum, topic) => sum + topic.items.length, 0);
      const topicLabels = chapter.topics.map(topic => escapeHtml(topic.name));
      const topics = topicLabels.slice(0, 4).join(" · ") + (topicLabels.length > 4 ? ` · 等 ${topicLabels.length} 个专题` : "");
      return `<div class="toc-row" style="--toc-color:${theme.color}"><span>${theme.code}</span><div><b>${escapeHtml(chapter.name)}</b><small>${theme.en}</small><strong class="toc-slogan">${escapeHtml(theme.slogan || "把行动转化为可持续价值")}</strong><p>${topics}</p></div><em>${count} 项披露</em></div>`;
    }).join("");
    const compilationText = compilation.map(row => `${row.field_label || row.label || "编制信息"}：${row.content || ""}`).join("；");
    const frameworkRegistry = ["上市公司治理准则", "央企社会责任报告编制指南", "TCFD", "IFRS S1", "IFRS S2", "GRI", "SASB"];
    const frameworkStatus = compilation.length ? "已填写编制依据" : "待确认适用范围";
    const frameworkNote = compilationText || "请按企业身份、上市地、行业属性和报告目的，逐项确认适用框架；此处仅作登记提示，不代表企业已经采用。";
    const assuranceSteps = [
      { number: "01", label: "资料", value: sourceCount ? `${sourceCount} 份已登记` : "待建立", tone: sourceCount ? "ready" : "pending" },
      { number: "02", label: "标准", value: compilation.length ? "已填写依据" : "待确认适用", tone: compilation.length ? "ready" : "pending" },
      { number: "03", label: "证据", value: coverageEvidenceCount ? `${coverageEvidenceCount} 条已回链` : "待补证据", tone: coverageEvidenceCount ? "ready" : "pending" },
      { number: "04", label: "审核", value: `${approvedCount}/${rows.length} 已完成`, tone: pendingReviewCount || draftCount ? "pending" : "ready" },
    ];
    const assuranceReadyCount = assuranceSteps.filter(step => step.tone === "ready").length;
    const assuranceShare = Math.round(assuranceReadyCount / assuranceSteps.length * 100);
    const assuranceHtml = `<div class="assurance-path"><div class="assurance-head"><span class="assurance-kicker">CONTENT ASSURANCE · 内容可信度路径</span><b>${assuranceReadyCount}/${assuranceSteps.length}<small>就绪节点</small></b></div><div class="assurance-progress" aria-label="内容可信度路径就绪进度"><i style="--assurance-share:${assuranceShare}%"></i></div><div class="assurance-steps">${assuranceSteps.map(step => `<div class="assurance-step ${step.tone}"><i>${step.number}</i><div><b>${escapeHtml(step.label)}</b><small>${escapeHtml(step.value)}</small></div></div>`).join("")}</div></div>`;
    const frameworkRail = `<section class="standards-rail"><div><span>FRAMEWORK REGISTER</span><b>${escapeHtml(frameworkStatus)}</b></div><div><p>${escapeHtml(frameworkNote)}</p><div class="standards-pills">${frameworkRegistry.map(label => `<span class="${compilation.length ? "" : "pending"}">${escapeHtml(label)}</span>`).join("")}</div></div>${assuranceHtml}</section>`;

    const formalCover = `<section class="cover-page formal-cover${coverImage ? " has-photo" : ""}">
      ${coverMedia}
      <div class="cover-brand">澄见 ESG <small>CHENGJIAN ESG</small></div>
      <div class="cover-main"><span class="cover-kicker">SUSTAINABILITY REPORT</span><h1>${escapeHtml(title)}</h1><p class="cover-company">${escapeHtml(company)}</p><div class="cover-rule"></div><div class="cover-year">${escapeHtml(year)}<small>${escapeHtml(period)} · 可持续发展信息披露</small></div></div>
      <div class="cover-footer"><span>${escapeHtml(company)} · ${escapeHtml(year)} · ${escapeHtml(period)}</span><span>SUSTAINABILITY REPORT</span></div>
    </section>`;
    const reviewCover = `<section class="cover-page">
      ${coverMedia}
      <div class="cover-grid"></div><div class="cover-poster"><span>IMPACT</span><span>PEOPLE</span><span>PLANET</span><span>GOVERNANCE</span></div><div class="cover-brand">澄见 ESG <small>CHENGJIAN ESG</small></div><div class="cover-status ${coverStatusTone}"><b>${qualityLabel}</b><small>${escapeHtml(coverStatusDetail)}</small></div>
      <div class="cover-main"><span class="cover-kicker">SUSTAINABILITY REPORT</span><h1>${escapeHtml(title)}</h1><p class="cover-company">${escapeHtml(company)}</p><div class="cover-rule"></div><div class="cover-year">${escapeHtml(year)}<small>${escapeHtml(period)} · 可持续发展信息披露</small></div></div>
      <div class="cover-map">${coverMap}</div><div class="cover-legend"><span><i></i>已覆盖</span><span><i class="pending"></i>待确认</span></div><div class="cover-bottom"><span><b>报告期间</b>${escapeHtml(year)} · ${escapeHtml(period)}</span><span><b>生成状态</b>${needsReview ? "存在待核查内容" : "已完成基础内容检查"}</span></div>
    </section>`;
    const coverSection = isDisclosure ? formalCover : reviewCover;
    const overviewSection = isDisclosure ? "" : `<section class="overview-page">
      <div class="front-label">REPORT OVERVIEW</div><h1 class="front-title">报告概览</h1><p class="front-intro">本页根据已确认的填报内容自动生成，用于快速了解报告覆盖范围和当前质量状态。</p>
      <div class="summary-grid"><div class="summary-card"><b>${chapters.length}/${expectedChapterNames.length}</b><span>章节覆盖</span></div><div class="summary-card"><b>${rows.length}</b><span>已填披露项</span></div><div class="summary-card"><b>${visualCount}</b><span>图表与配图</span></div><div class="summary-card"><b>${tableCount}</b><span>结构化数据表</span></div></div>
      <div class="quality-note" style="--quality-color:${qualityColor}"><strong>${qualityLabel}</strong><div class="quality-note-body"><p>${qualitySummary}</p><div class="quality-chips">${qualitySignalHtml}</div>${qualityMetricHtml}${chapterCoverageHtml}${qualityTaskHtml}</div></div>
      <div class="overview-story"><div class="overview-bars"><label>披露内容构成 · REPORT COMPOSITION</label>${chapterBars}</div><div class="overview-lens"><span>CONTENT LENS</span><b>${rows.length}</b><small>项已填披露</small><p>${chapters.length} 个章节 · ${tableCount} 张数据表 · ${visualCount} 项视觉内容<br>来源文档 ${sourceCount || "待建立"} · 证据回链 ${coverageEvidenceCount || "待建立"}</p></div></div>
      ${frameworkRail}
      <div class="overview-info"><div><b>报告主体</b><span>${escapeHtml(company)}</span></div><div><b>报告期间</b><span>${escapeHtml(year)} · ${escapeHtml(period)}</span></div><div><b>编制依据</b><span>${escapeHtml(compilationText || "依据适用监管规则、披露准则及企业内部资料编制")}</span></div><div><b>数据责任</b><span>企业对填报数据的真实性、准确性和完整性负责</span></div></div>
    </section>`;
    const formalToc = `<section class="toc-page formal-toc-page">${tocHero}<p class="front-intro toc-intro">章节按企业已填写内容动态生成。</p><div class="toc-list formal-toc-list">${toc || '<p class="front-intro">尚未填写可生成的报告内容。</p>'}</div></section>`;
    const reviewToc = `<section class="toc-page">${tocHero}<p class="front-intro toc-intro">章节按企业已填写内容动态生成；未填写章节不会进入本次预览。</p><div class="toc-list">${toc || '<p class="front-intro">尚未填写可生成的报告内容。</p>'}${chapters.length < 6 ? `<div class="toc-guide"><span>READING GUIDE · 阅读提示</span><b>先看质量状态，再看章节内容</b><p>本报告当前覆盖 ${chapters.length}/${expectedChapterNames.length} 个标准章节，共 ${rows.length} 项披露；未覆盖章节不会进入本次预览。</p><div class="toc-guide-metrics"><div><b>${chapters.length}/${expectedChapterNames.length}</b><span>章节覆盖</span></div><div><b>${rows.length}</b><span>已填披露项</span></div></div><div class="toc-guide-key"><span><i></i>已覆盖</span><span><i class="pending"></i>待确认</span></div></div>` : ''}</div></section>`;
    const tocSection = isDisclosure ? formalToc : reviewToc;
    const coverageSection = isDisclosure ? "" : renderCoverageMatrix(coverage, { company, year });
    const formalBackCover = `<section class="back-cover formal-back-cover"><div class="cover-grid"></div><div class="back-brand">澄见 ESG <small>CHENGJIAN ESG</small></div><div class="back-center"><i class="back-seal"><b>澄</b><b>见</b></i><b>以行动回答未来</b><span>SUSTAINABILITY REPORT · ${escapeHtml(year)}</span></div><p class="back-note">${escapeHtml(company)} · ${escapeHtml(year)} ${escapeHtml(period)}</p></section>`;
    const reviewBackCover = `<section class="back-cover"><div class="cover-grid"></div><div class="back-brand">澄见 ESG <small>CHENGJIAN ESG</small></div><div class="back-center"><i class="back-seal"><b>澄</b><b>见</b></i><b>以行动回答未来</b><span>SUSTAINABILITY REPORT · ${escapeHtml(year)}</span></div><p class="back-note">澄见 ESG 自动排版模板 · 本报告由企业填报数据生成，正式发布前须完成人工复核与适用的鉴证程序。</p></section>`;
    const backCoverSection = isDisclosure ? formalBackCover : reviewBackCover;

    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${reportCss(isDisclosure)}</style></head><body class="layout-enterprise${isDisclosure ? " formal" : ""}" style="--brand:${safeBrand}">
      <main class="report-shell">
        ${coverSection}
        ${overviewSection}
        ${tocSection}
        ${coverageSection}
        ${chapters.map((chapter, index) => renderChapter(chapter, index, chapters, { company, year, totalRows: rows.length }, isDisclosure)).join("") || '<section class="chapter-content"><p>尚未填写正文。</p></section>'}
        ${backCoverSection}
      </main>
    </body></html>`;
  }

  window.ChengjianReportTemplate = { build, hasMissing, version: "2026.08.31-case-56" };
})();
