(() => {
  const palette = {
    ink: "#17332f",
    muted: "#637b75",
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
    "报告编制说明": { code: "00", en: "REPORT PROFILE", color: "#176b63", intro: "界定报告主体、期间、边界与编制基础，为后续披露提供统一口径。" },
    "议题重要性评估": { code: "01", en: "MATERIALITY", color: "#c78d2d", intro: "识别利益相关方关注重点，评估可持续发展影响、风险和机遇。" },
    "公司ESG治理安排": { code: "02", en: "ESG GOVERNANCE", color: "#4d6fba", intro: "建立由董事会监督、管理层推进、职能部门协同的可持续发展治理机制。" },
    "环境维度议题": { code: "03", en: "ENVIRONMENT", color: "#17815f", intro: "围绕能源、资源、排放、气候与循环经济，呈现环境管理行动与绩效。" },
    "社会维度议题": { code: "04", en: "SOCIAL", color: "#c66d4b", intro: "关注员工权益、健康安全、人才发展、产品责任、供应链与社区影响。" },
    "可持续发展治理": { code: "05", en: "BUSINESS CONDUCT", color: "#765f8f", intro: "通过商业道德、反腐败、公平竞争与内部控制，夯实负责任经营基础。" },
    "ESG数据表和附注": { code: "06", en: "ESG DATA", color: "#4c7180", intro: "集中呈现可比较、可追溯的关键绩效数据及其统计口径。" },
    "指标索引与鉴证": { code: "07", en: "INDEX & ASSURANCE", color: "#56616f", intro: "映射适用披露框架，并说明数据审阅、鉴证和质量控制情况。" },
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

  function citationBundleFor(row) {
    if (!VISIBLE_CITATIONS) return null;
    const raw = row?.citation_bundle ?? row?.citationBundle ?? row?.citation_payload ?? row?.citationPayload;
    if (!raw) return null;
    if (typeof raw === "string") { try { return JSON.parse(raw); } catch { return null; } }
    return raw && typeof raw === "object" ? raw : null;
  }
  function renderCitationContent(row) {
    const bundle = citationBundleFor(row);
    if (!bundle) return { html: "", footnotes: "" };
    const body = String(bundle.body ?? bundle.content ?? bundle.text ?? row?.content ?? "").replace(/\r/gu, "").trim();
    const entries = Array.isArray(bundle.citations || bundle.citation_registry || bundle.references) ? (bundle.citations || bundle.citation_registry || bundle.references) : [];
    const byId = new Map(entries.map(entry => [String(entry?.id ?? entry?.citation_id ?? entry?.reference_id ?? "").trim(), entry]).filter(([id]) => id));
    const numbers = new Map();
    const markerPattern = /\{\{\s*cite\s*:\s*([^{}\s]+)\s*\}\}/giu;
    for (const match of body.matchAll(markerPattern)) { const id = String(match[1] || "").trim(); if (byId.has(id) && byId.get(id)?.visible !== false && !numbers.has(id)) numbers.set(id, numbers.size + 1); }
    const renderInline = value => {
      markerPattern.lastIndex = 0; let cursor = 0; let output = "";
      for (const match of String(value).matchAll(markerPattern)) {
        output += highlightMissing(String(value).slice(cursor, match.index));
        const id = String(match[1] || "").trim(), number = numbers.get(id);
        output += number ? `<sup class="citation-marker"><a href="#citation-fn-${number}">${number}</a></sup>` : (byId.has(id) ? "" : `<sup class="citation-marker citation-missing">?</sup>`);
        cursor = match.index + match[0].length;
      }
      return output + highlightMissing(String(value).slice(cursor));
    };
    let index = 0;
    const html = paragraphBlocks(body).map(text => `<p${index++ === 0 ? ' class="lead"' : ""}>${renderInline(text)}</p>`).join("");
    const footnotes = [...numbers.entries()].map(([id, number]) => { const entry = byId.get(id) || {}; const label = entry.label || entry.title || entry.name || "引用资料"; const page = entry.page || entry.page_no || entry.page_number; return `<li id="citation-fn-${number}"><span class="footnote-number">${number}</span> ${escapeHtml(label)}${page ? `，第${escapeHtml(page)}页` : ""}</li>`; }).join("");
    return { html, footnotes: footnotes ? `<aside class="item-footnotes"><div class="footnote-title">注释</div><ol>${footnotes}</ol></aside>` : "" };
  }

  function meaningfulRows(table) {
    return (table?.rows || []).filter(row => Object.values(row || {}).some(value => String(value ?? "").trim()));
  }

  function tableList(row) {
    const payload = row?.table_data || row?.table || {};
    return Array.isArray(payload?.tables) && payload.tables.length ? payload.tables : (payload?.columns ? [payload] : []);
  }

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

  function renderTable(table) {
    const columns = Array.isArray(table?.columns) ? table.columns : [];
    const rows = meaningfulRows(table);
    if (!columns.length || !rows.length) return "";
    const metrics = metricsFromTable(table);
    return `<section class="report-table-block${rows.length > 10 ? " is-long" : ""}">
      <div class="table-title"><span>DATA TABLE</span><b>${escapeHtml(table.name || "数据表")}</b></div>
      ${renderMetricCards(metrics, "table-kpis")}
      <div class="table-scroll"><table><thead><tr>${columns.map(column => `<th>${escapeHtml(column.label || column.key)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(row => `<tr>${columns.map(column => `<td>${highlightMissing(row?.[column.key] || "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    </section>`;
  }

  function renderTables(row) {
    return tableList(row).map(renderTable).join("");
  }

  const assetName = type => ({ chart: "统计图", flowchart: "流程图", visual: "章节配图" })[type] || "章节视觉";
  function renderAssets(row) {
    const assets = row.assets || [];
    if (!assets.length) return "";
    return `<div class="visual-gallery visual-count-${Math.min(assets.length, 3)}">${assets.map(asset => `<figure class="report-figure">
      <div class="figure-frame"><img src="${escapeHtml(asset.data_url || asset.dataUrl || "")}" alt="${escapeHtml(assetName(asset.asset_type || asset.assetType))}"></div>
      <figcaption><span>${escapeHtml(assetName(asset.asset_type || asset.assetType))}</span><small>来源：企业填报系统已确认内容</small></figcaption>
    </figure>`).join("")}</div>`;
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
    return chapterThemes[name] || { code: String(index + 1).padStart(2, "0"), en: "SUSTAINABILITY", color: palette.brand, intro: "围绕企业可持续发展管理与绩效，呈现本章节的重要信息。" };
  }

  function renderItem(row, chapterCode, topicIndex, itemIndex) {
    const itemNumber = `${chapterCode}.${String(topicIndex + 1).padStart(2, "0")}.${String(itemIndex + 1).padStart(2, "0")}`;
    const missing = rowHasMissing(row);
    const visuals = renderAssets(row);
    const tables = renderTables(row);
    const layout = visuals ? " visual-story" : tables ? " data-story" : String(row.content || "").length > 760 ? " long-read" : "";
    const citationContent = renderCitationContent(row);
    const copy = citationContent.html || renderParagraphs(row.content);
    return `<article class="disclosure-item${missing ? " has-missing" : ""}${itemIndex === 0 ? " feature-item" : ""}${layout}">
      <header class="item-head"><span>${itemNumber}</span><h3>${escapeHtml(row.item_title || row.item || "披露事项")}</h3>${missing ? '<em>待完善</em>' : ""}</header>
      <div class="item-layout"><div class="item-copy">${copy}${citationContent.footnotes}</div>${visuals}</div>
      ${tables}
    </article>`;
  }

  function renderChapter(chapter, chapterIndex) {
    const theme = themeFor(chapter.name, chapterIndex);
    const itemCount = chapter.topics.reduce((count, topic) => count + topic.items.length, 0);
    const chapterRows = chapter.topics.flatMap(topic => topic.items);
    const metrics = metricsFromRows(chapterRows);
    const chapterVisual = chapterRows.flatMap(row => row.assets || []).find(asset => (asset.asset_type || asset.assetType) === "visual");
    const agenda = chapter.topics.slice(0, 6).map((topic, index) => `<div><span>${String(index + 1).padStart(2, "0")}</span><b>${escapeHtml(topic.name)}</b><small>${topic.items.length} 项披露</small></div>`).join("");
    const focusItems = chapterRows.slice(0, 4).map((row, index) => `<div><span>${String(index + 1).padStart(2, "0")}</span><p>${escapeHtml(row.item_title || row.item || "披露事项")}</p></div>`).join("");
    const spotlight = metrics.length ? renderMetricCards(metrics, "chapter-metrics") : chapterVisual ? `<figure class="chapter-visual"><img src="${escapeHtml(chapterVisual.data_url || chapterVisual.dataUrl || "")}" alt="章节视觉"><figcaption>本章视觉 · 企业已确认内容</figcaption></figure>` : `<div class="focus-list">${focusItems}</div>`;
    return `<section class="chapter-opener" style="--chapter:${theme.color}">
      <div class="chapter-orbit"></div>
      <div class="chapter-brand">澄见 ESG <small>CHENGJIAN ESG</small></div>
      <div class="chapter-code">${theme.code}</div>
      <div class="chapter-copy"><span>${theme.en}</span><h1>${escapeHtml(chapter.name)}</h1><p>${escapeHtml(theme.intro)}</p></div>
      <div class="chapter-editorial"><div class="chapter-agenda"><label>本章导览 · CHAPTER MAP</label>${agenda}</div><div class="chapter-spotlight"><label>${metrics.length ? "关键数字 · AT A GLANCE" : chapterVisual ? "本章视觉 · CHAPTER VIEW" : "重点内容 · HIGHLIGHTS"}</label>${spotlight}</div></div>
      <div class="chapter-meta"><b>${chapter.topics.length}</b><span>专题</span><b>${itemCount}</b><span>披露项</span></div>
    </section>
    <section class="chapter-content" style="--chapter:${theme.color}">
      <header class="running-chapter"><span>${theme.code}</span><b>${escapeHtml(chapter.name)}</b><small>${theme.en}</small></header>
      ${chapter.topics.map((topic, topicIndex) => `<section class="topic-section">
        <header class="topic-head"><span>${theme.code}.${String(topicIndex + 1).padStart(2, "0")}</span><h2>${escapeHtml(topic.name)}</h2></header>
        ${topic.items.map((row, itemIndex) => renderItem(row, theme.code, topicIndex, itemIndex)).join("")}
      </section>`).join("")}
    </section>`;
  }

  function reportCss() {
    return `
      @font-face{font-family:"CJ Noto Sans SC";src:url("/assets/fonts/NotoSansSC-Regular.otf") format("opentype");font-weight:400;font-style:normal;font-display:block}
      :root{--ink:${palette.ink};--muted:${palette.muted};--line:${palette.line};--brand:${palette.brand};--deep:${palette.deep};--pale:${palette.pale};--paper:${palette.paper};--ground:${palette.ground};color-scheme:light}
      *{box-sizing:border-box}html{background:var(--ground)}body{margin:0;color:var(--ink);background:var(--ground);font-family:"CJ Noto Sans SC","Noto Sans SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.82;font-synthesis:weight;text-rendering:optimizeLegibility}
      .report-shell{width:210mm;margin:24px auto;background:#fff;box-shadow:0 18px 55px rgba(22,58,52,.16)}
      .cover-page,.overview-page,.toc-page,.chapter-opener{position:relative;width:210mm;min-height:297mm;overflow:hidden;break-after:page;background:#fff}
      .cover-page{page:cover;padding:25mm 20mm 18mm;color:#fff;background:linear-gradient(145deg,#0b4b45 0%,#0d675d 58%,#168572 100%)}
      .cover-page:before,.cover-page:after{content:"";position:absolute;border:1px solid rgba(255,255,255,.18);border-radius:50%}.cover-page:before{width:145mm;height:145mm;right:-58mm;top:-35mm}.cover-page:after{width:95mm;height:95mm;right:-24mm;top:-10mm}
      .cover-grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);background-size:14mm 14mm;mask-image:linear-gradient(to bottom,black,transparent 86%)}
      .cover-brand,.chapter-brand{position:relative;display:flex;align-items:baseline;gap:9px;font-size:18px;font-weight:800;letter-spacing:.04em}.cover-brand small,.chapter-brand small{font-size:8px;letter-spacing:.2em;font-weight:600;opacity:.68}
      .cover-status{position:absolute;top:25mm;right:20mm;padding:6px 12px;border:1px solid rgba(255,255,255,.34);border-radius:999px;font-size:10px;letter-spacing:.1em}
      .cover-poster{position:absolute;right:-13mm;top:59mm;width:89mm;height:121mm;padding:13mm 17mm;border:1px solid rgba(255,255,255,.15);border-radius:42mm 0 0 42mm;background:linear-gradient(145deg,rgba(255,255,255,.14),rgba(255,255,255,.025));transform:rotate(-4deg);display:flex;flex-direction:column;justify-content:center;gap:1mm}.cover-poster span{color:rgba(255,255,255,.12);font-size:25px;font-weight:900;line-height:1.03;letter-spacing:.02em}.cover-poster span:nth-child(2){color:rgba(165,229,214,.2)}.cover-main{position:relative;margin-top:52mm;max-width:128mm}.cover-kicker{display:block;margin-bottom:8mm;color:#a9e2d5;font-size:11px;font-weight:700;letter-spacing:.2em}.cover-main h1{max-width:122mm;margin:0;font-size:32px;line-height:1.3;letter-spacing:.02em}.cover-company{margin:10mm 0 0;font-size:17px;font-weight:600}.cover-rule{width:32mm;height:2px;margin:12mm 0 7mm;background:#87d7c5}.cover-year{font-size:38px;font-weight:800;letter-spacing:.04em}.cover-year small{display:block;margin-top:2mm;font-size:10px;font-weight:500;letter-spacing:.15em;opacity:.75}.cover-map{position:absolute;left:20mm;right:20mm;bottom:36mm;display:grid;grid-template-columns:repeat(4,1fr);gap:2mm 4mm}.cover-map span{display:flex;align-items:center;gap:2mm;color:rgba(255,255,255,.72);font-size:7px;white-space:nowrap}.cover-map b{display:grid;place-items:center;width:6mm;height:6mm;border-radius:50%;background:var(--cover-chapter);color:#fff;font-size:6px}.cover-bottom{position:absolute;left:20mm;right:20mm;bottom:12mm;display:flex;justify-content:space-between;align-items:end;padding-top:5mm;border-top:1px solid rgba(255,255,255,.25);font-size:9px;letter-spacing:.08em}.cover-bottom b{display:block;margin-bottom:1mm;font-size:11px}.cover-bottom span:last-child{text-align:right}
      .overview-page,.toc-page{page:front;padding:20mm 18mm}.front-label{display:flex;align-items:center;gap:9px;color:var(--brand);font-size:9px;font-weight:800;letter-spacing:.16em}.front-label:before{content:"";width:18mm;height:2px;background:var(--brand)}.front-title{margin:6mm 0 2mm;font-size:27px;line-height:1.3}.front-intro{max-width:150mm;margin:0;color:var(--muted);font-size:11px}.summary-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:10mm 0 7mm}.summary-card{min-height:25mm;padding:5mm;border:1px solid var(--line);border-radius:3mm;background:linear-gradient(145deg,#fff,#f4faf7)}.summary-card b{display:block;color:var(--brand);font-size:23px;line-height:1.1}.summary-card span{display:block;margin-top:2mm;color:var(--muted);font-size:9px}.quality-note{display:grid;grid-template-columns:28mm 1fr;gap:6mm;padding:6mm;border-left:3px solid var(--quality-color,var(--brand));background:#f6faf8}.quality-note strong{color:var(--quality-color,var(--brand));font-size:14px}.quality-note p{margin:0;color:var(--muted);font-size:10px}.overview-story{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(42mm,.6fr);gap:7mm;align-items:stretch;margin:9mm 0 6mm}.overview-bars,.overview-lens{padding:6mm;border:1px solid var(--line);border-radius:4mm}.overview-bars>label,.chapter-agenda>label,.chapter-spotlight>label{display:block;margin-bottom:4mm;color:var(--muted);font-size:7px;font-weight:800;letter-spacing:.12em}.chapter-bar{display:grid;grid-template-columns:7mm 33mm 1fr 7mm;gap:2mm;align-items:center;margin:2.2mm 0;font-size:8px}.chapter-bar span{color:var(--bar);font-weight:900}.chapter-bar b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.chapter-bar i{height:2.3mm;border-radius:99px;background:linear-gradient(90deg,var(--bar) var(--share),#e8efec var(--share))}.chapter-bar em{color:var(--muted);font-style:normal;text-align:right}.overview-lens{display:flex;flex-direction:column;justify-content:center;text-align:center;background:radial-gradient(circle at 50% 42%,color-mix(in srgb,var(--brand) 10%,white),#fff 64%)}.overview-lens>span{color:var(--brand);font-size:7px;font-weight:800;letter-spacing:.14em}.overview-lens>b{color:var(--brand);font-size:34px;line-height:1.2}.overview-lens>small{font-size:9px}.overview-lens>p{margin:4mm 0 0;color:var(--muted);font-size:8px}.overview-info{display:grid;grid-template-columns:1fr 1fr;gap:3mm;margin-top:4mm}.overview-info div{padding:4mm 5mm;border-top:1px solid var(--line)}.overview-info b,.overview-info span{display:block}.overview-info b{font-size:9px}.overview-info span{margin-top:1mm;color:var(--muted);font-size:8px;line-height:1.55}.toc-list{display:grid;grid-template-columns:1fr 1fr;gap:5mm;margin-top:12mm}.toc-row{position:relative;display:grid;grid-template-columns:14mm 1fr;gap:4mm;align-items:start;min-height:38mm;padding:6mm;border:1px solid var(--line);border-top:3px solid var(--toc-color);border-radius:0 0 3mm 3mm;background:linear-gradient(145deg,#fff,color-mix(in srgb,var(--toc-color) 5%,white))}.toc-row>span{font-size:25px;font-weight:900;line-height:1;color:var(--toc-color,var(--brand))}.toc-row b{display:block;font-size:13px}.toc-row small{display:block;margin-top:1mm;color:var(--muted);font-size:7px;letter-spacing:.12em}.toc-row p{margin:3mm 0 0;color:var(--muted);font-size:8px;line-height:1.55}.toc-row em{position:absolute;right:5mm;top:5mm;color:var(--muted);font-size:7px;font-style:normal}
      .chapter-opener{page:chapter;padding:21mm 20mm;background:linear-gradient(150deg,#f9fcfb 0%,#fff 54%,color-mix(in srgb,var(--chapter) 11%,white) 100%)}.chapter-opener:before{content:"";position:absolute;left:-36mm;bottom:-28mm;width:150mm;height:72mm;border-radius:50%;background:radial-gradient(ellipse at center,color-mix(in srgb,var(--chapter) 9%,transparent) 0 36%,transparent 37% 48%,color-mix(in srgb,var(--chapter) 7%,transparent) 49% 62%,transparent 63%)}.chapter-opener:after{content:"";position:absolute;left:20mm;right:20mm;bottom:18mm;height:3px;background:var(--chapter)}.chapter-brand{color:var(--deep)}.chapter-orbit{position:absolute;width:148mm;height:148mm;right:-65mm;top:-50mm;border-radius:50%;border:22mm solid color-mix(in srgb,var(--chapter) 9%,transparent);box-shadow:0 0 0 1px color-mix(in srgb,var(--chapter) 24%,transparent)}.chapter-code{position:absolute;left:20mm;top:52mm;color:color-mix(in srgb,var(--chapter) 14%,white);font-size:100px;font-weight:900;line-height:1}.chapter-copy{position:relative;margin-top:57mm;max-width:145mm}.chapter-copy>span{color:var(--chapter);font-size:9px;font-weight:800;letter-spacing:.2em}.chapter-copy h1{margin:3mm 0 4mm;font-size:32px;line-height:1.25}.chapter-copy p{max-width:145mm;margin:0;color:var(--muted);font-size:12px}.chapter-editorial{position:relative;display:grid;grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr);gap:7mm;margin-top:13mm}.chapter-agenda,.chapter-spotlight{min-height:65mm;padding:6mm;border:1px solid color-mix(in srgb,var(--chapter) 18%,var(--line));border-radius:4mm;background:rgba(255,255,255,.72)}.chapter-agenda>div{display:grid;grid-template-columns:8mm 1fr auto;gap:2mm;align-items:center;padding:2.3mm 0;border-bottom:1px solid var(--line)}.chapter-agenda>div:last-child{border-bottom:0}.chapter-agenda span,.focus-list span{color:var(--chapter);font-size:8px;font-weight:900}.chapter-agenda b{font-size:9px}.chapter-agenda small{color:var(--muted);font-size:7px}.chapter-metrics{display:grid;grid-template-columns:1fr 1fr;gap:3mm}.metric-card{min-height:24mm;padding:4mm;border-radius:3mm;background:color-mix(in srgb,var(--chapter,var(--brand)) 7%,white)}.metric-card span{display:block;color:var(--muted);font-size:7px;line-height:1.45}.metric-card b{display:inline-block;margin-top:2mm;color:var(--chapter,var(--brand));font-size:19px;line-height:1.15}.metric-card small{margin-left:1mm;color:var(--muted);font-size:7px}.chapter-visual{height:51mm;margin:0;overflow:hidden;border-radius:3mm;background:#f1f6f4}.chapter-visual img{width:100%;height:43mm;object-fit:cover}.chapter-visual figcaption{padding:2mm 3mm;color:var(--muted);font-size:7px}.focus-list>div{display:grid;grid-template-columns:7mm 1fr;gap:3mm;padding:3mm 0;border-bottom:1px solid var(--line)}.focus-list>div:last-child{border-bottom:0}.focus-list p{margin:0;font-size:9px;line-height:1.55}.chapter-meta{position:absolute;right:20mm;bottom:23mm;display:grid;grid-template-columns:auto auto;gap:1mm 3mm;align-items:baseline}.chapter-meta b{color:var(--chapter);font-size:20px}.chapter-meta span{color:var(--muted);font-size:8px}
      .chapter-content{page:content;padding:0;background:#fff}.running-chapter{display:grid;grid-template-columns:13mm auto 1fr;gap:4mm;align-items:center;margin:0 0 10mm;padding:0 0 4mm;border-bottom:1px solid var(--line);box-shadow:inset 0 -1px color-mix(in srgb,var(--chapter) 15%,transparent)}.running-chapter>span{color:var(--chapter);font-size:20px;font-weight:900}.running-chapter>b{font-size:13px}.running-chapter>small{justify-self:end;color:var(--muted);font-size:8px;letter-spacing:.14em}.topic-section{margin-bottom:13mm}.topic-head{display:flex;align-items:center;gap:5mm;margin:0 0 7mm;break-after:avoid}.topic-head span{padding:2mm 3mm;border-radius:2mm;color:#fff;background:var(--chapter);font-size:9px;font-weight:800}.topic-head h2{margin:0;font-size:21px;line-height:1.35}.disclosure-item{position:relative;margin:0 0 11mm;padding-left:7mm;border-left:1px solid var(--line)}.disclosure-item.has-missing{border-left:3px solid #d9a13e}.item-head{display:grid;grid-template-columns:auto 1fr auto;gap:4mm;align-items:start;margin-bottom:4mm;break-after:avoid;page-break-after:avoid;break-inside:avoid;page-break-inside:avoid}.item-head>span{padding-top:1mm;color:var(--chapter);font-size:9px;font-weight:800;letter-spacing:.06em}.item-head h3{margin:0;font-size:15px;line-height:1.55}.item-head em{padding:1mm 2.5mm;border-radius:99px;color:#8a5d14;background:#fff3d5;font-size:8px;font-style:normal;white-space:nowrap}.item-copy{color:#314642}.item-copy p{margin:0 0 4mm;text-align:justify;orphans:3;widows:3}.item-copy p.lead{color:#203d38;font-weight:500}.point-row{display:grid;grid-template-columns:5mm 1fr;gap:2mm;margin:3mm 0;padding:3mm 4mm;border-radius:2mm;background:#f7faf9;break-inside:avoid}.point-row>span{width:3mm;height:3mm;margin-top:2.1mm;border-radius:50%;background:var(--chapter);box-shadow:0 0 0 1.5mm color-mix(in srgb,var(--chapter) 10%,transparent)}.point-row p{margin:0!important;text-align:left!important}.feature-item .item-copy p.lead{margin-bottom:5mm;padding:4mm 5mm;border-radius:0 3mm 3mm 0;background:linear-gradient(90deg,color-mix(in srgb,var(--chapter) 9%,white),#fff);box-shadow:inset 2px 0 var(--chapter);font-size:14px;line-height:1.85}.visual-story .item-layout{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:7mm;align-items:start}.item-layout{break-before:avoid;page-break-before:avoid}.missing-token{padding:0 .8mm;color:#8b5612;background:#fff0bd;border-radius:1mm}.visual-gallery{display:grid;grid-template-columns:1fr;gap:4mm}.visual-gallery.visual-count-2,.visual-gallery.visual-count-3{grid-template-columns:1fr 1fr}.visual-count-3 .report-figure:first-child{grid-column:1/-1}.report-figure,.report-table-block{margin:7mm 0;break-inside:avoid-page}.visual-story .report-figure{margin:0}.figure-frame{display:grid;place-items:center;min-height:42mm;padding:3mm;border:1px solid var(--line);border-radius:3mm;background:linear-gradient(145deg,#f4f9f7,#fff)}.figure-frame img{display:block;max-width:100%;max-height:158mm;object-fit:contain}.report-figure figcaption{display:flex;justify-content:space-between;gap:5mm;margin-top:2mm;color:var(--muted);font-size:7px}.report-figure figcaption span{color:var(--chapter);font-weight:700}.report-table-block.is-long{break-inside:auto}.table-title{display:flex;align-items:baseline;gap:4mm;margin-bottom:3mm}.table-title span{color:var(--chapter);font-size:8px;font-weight:800;letter-spacing:.12em}.table-title b{font-size:12px}.table-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:3mm;margin:0 0 4mm}.table-kpis .metric-card{min-height:22mm;border:1px solid color-mix(in srgb,var(--chapter) 15%,var(--line))}.table-kpis .metric-card b{font-size:17px}.table-scroll{overflow:hidden;border:1px solid var(--line);border-radius:2mm}table{width:100%;border-collapse:collapse;table-layout:auto;font-size:9px}thead{display:table-header-group}tr{break-inside:avoid}th,td{padding:2.6mm 3mm;border-right:1px solid var(--line);border-bottom:1px solid var(--line);text-align:left;vertical-align:top;word-break:break-word}th{color:#274c45;background:color-mix(in srgb,var(--chapter) 8%,#eef6f3);font-weight:700}th:last-child,td:last-child{border-right:0}tbody tr:last-child td{border-bottom:0}tbody tr:nth-child(even){background:#f9fbfa}
      .report-footer-note{margin-top:15mm;padding-top:4mm;border-top:1px solid var(--line);color:var(--muted);font-size:8px}.screen-only{display:block}.print-only{display:none}
      @page{size:A4;margin:18mm 16mm 18mm}@page cover{size:A4;margin:0}@page front{size:A4;margin:0}@page chapter{size:A4;margin:0}@page content{size:A4;margin:18mm 16mm 18mm}@page wide-cover{size:A4 landscape;margin:0}@page wide-front{size:A4 landscape;margin:0}@page wide-chapter{size:A4 landscape;margin:0}@page wide-content{size:A4 landscape;margin:14mm 17mm 15mm}
      body.layout-enterprise .report-shell{width:297mm}body.layout-enterprise .cover-page,body.layout-enterprise .overview-page,body.layout-enterprise .toc-page,body.layout-enterprise .chapter-opener{width:297mm;min-height:210mm}body.layout-enterprise .cover-page{page:wide-cover;padding:18mm 22mm 14mm}body.layout-enterprise .overview-page,body.layout-enterprise .toc-page{page:wide-front;padding:16mm 18mm}body.layout-enterprise .chapter-opener{page:wide-chapter;padding:16mm 20mm}body.layout-enterprise .chapter-content{page:wide-content}
      body.layout-enterprise .cover-page:before{width:150mm;height:150mm;right:-45mm;top:-68mm}body.layout-enterprise .cover-page:after{width:95mm;height:95mm;right:-8mm;top:-38mm}body.layout-enterprise .cover-status{top:18mm;right:22mm}body.layout-enterprise .cover-main{margin-top:28mm;max-width:174mm}body.layout-enterprise .cover-main h1{max-width:170mm;font-size:34px}body.layout-enterprise .cover-company{margin-top:7mm}body.layout-enterprise .cover-rule{margin:8mm 0 5mm}body.layout-enterprise .cover-year{font-size:31px}body.layout-enterprise .cover-poster{right:-7mm;top:45mm;width:118mm;height:92mm;border-radius:46mm 0 0 46mm}body.layout-enterprise .cover-poster span{font-size:25px}body.layout-enterprise .cover-map{left:22mm;right:22mm;bottom:32mm;grid-template-columns:repeat(6,1fr)}body.layout-enterprise .cover-bottom{left:22mm;right:22mm;bottom:10mm}
      body.layout-enterprise .front-title{margin-top:4mm;font-size:25px}body.layout-enterprise .summary-grid{gap:4mm;margin:7mm 0 5mm}body.layout-enterprise .summary-card{min-height:20mm;padding:4mm 5mm}body.layout-enterprise .summary-card b{font-size:21px}body.layout-enterprise .quality-note{grid-template-columns:27mm 1fr;padding:4mm 6mm}body.layout-enterprise .overview-story{grid-template-columns:minmax(0,1.65fr) minmax(46mm,.35fr);margin:6mm 0 4mm}body.layout-enterprise .overview-bars,body.layout-enterprise .overview-lens{padding:4mm 6mm}body.layout-enterprise .chapter-bar{margin:1.4mm 0}body.layout-enterprise .overview-info{grid-template-columns:repeat(4,1fr);gap:4mm;margin-top:3mm}body.layout-enterprise .overview-info div{padding:3mm 4mm}body.layout-enterprise .toc-list{grid-template-columns:repeat(3,1fr);gap:5mm;margin-top:8mm}body.layout-enterprise .toc-row{min-height:36mm;padding:5mm}
      body.layout-enterprise .chapter-orbit{width:128mm;height:128mm;right:-42mm;top:-58mm;border-width:19mm}body.layout-enterprise .chapter-code{top:42mm;font-size:80px}body.layout-enterprise .chapter-copy{margin-top:30mm;max-width:210mm}body.layout-enterprise .chapter-copy h1{font-size:31px}body.layout-enterprise .chapter-copy p{max-width:205mm;font-size:11px}body.layout-enterprise .chapter-editorial{grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:8mm;margin-top:8mm}body.layout-enterprise .chapter-agenda,body.layout-enterprise .chapter-spotlight{min-height:48mm;padding:4mm 6mm}body.layout-enterprise .chapter-agenda>label,body.layout-enterprise .chapter-spotlight>label{margin-bottom:2mm}body.layout-enterprise .chapter-agenda>div{padding:1.4mm 0}body.layout-enterprise .chapter-metrics{grid-template-columns:repeat(4,1fr);gap:3mm}body.layout-enterprise .metric-card{min-height:19mm;padding:3mm}body.layout-enterprise .metric-card b{font-size:17px}body.layout-enterprise .chapter-visual{height:36mm}body.layout-enterprise .chapter-visual img{height:29mm}body.layout-enterprise .focus-list{display:grid;grid-template-columns:1fr 1fr;gap:0 5mm}body.layout-enterprise .focus-list>div{padding:2mm 0}body.layout-enterprise .chapter-meta{bottom:19mm}body.layout-enterprise .chapter-opener:after{bottom:14mm}
      body.layout-enterprise .running-chapter{margin-bottom:7mm}body.layout-enterprise .topic-section{margin-bottom:9mm}body.layout-enterprise .topic-head{margin-bottom:5mm}body.layout-enterprise .topic-head h2{font-size:19px}body.layout-enterprise .disclosure-item{margin-bottom:8mm}body.layout-enterprise .long-read .item-copy{column-count:2;column-gap:9mm;column-rule:1px solid var(--line)}body.layout-enterprise .long-read .item-copy p,body.layout-enterprise .long-read .point-row{break-inside:avoid-column}body.layout-enterprise .visual-story .item-layout{grid-template-columns:minmax(0,.82fr) minmax(0,1.18fr);gap:9mm}body.layout-enterprise .feature-item .item-copy p.lead{font-size:13px}body.layout-enterprise .table-kpis{grid-template-columns:repeat(4,1fr)}body.layout-enterprise .figure-frame{min-height:36mm}body.layout-enterprise table{font-size:8px}body.layout-enterprise th,body.layout-enterprise td{padding:2mm 2.5mm}
      @media print{html,body{background:#fff}.report-shell,body.layout-enterprise .report-shell{width:auto;margin:0;box-shadow:none}.screen-only{display:none!important}.print-only{display:block}.cover-page,.overview-page,.toc-page,.chapter-opener{margin:0}.chapter-content{padding:0}.topic-section:last-child,.disclosure-item:last-child{margin-bottom:0}}
      @media screen{.overview-page,.toc-page,.chapter-opener,.cover-page{border-bottom:12px solid var(--ground)}.chapter-content{padding:18mm 16mm}.report-shell{overflow:hidden}body.layout-enterprise .chapter-content{padding:14mm 17mm}}
      .citation-marker{font-size:.68em;line-height:0;vertical-align:super;margin-left:.3mm}.citation-marker a{color:var(--chapter);text-decoration:none;font-weight:800}.citation-missing{color:#a34e42}.item-footnotes{margin:6mm 0 0;padding:3mm 0 0;border-top:1px solid var(--line);color:var(--muted);font-size:8px;line-height:1.55;break-before:avoid;page-break-before:avoid;break-inside:avoid;page-break-inside:avoid;orphans:3;widows:3}.item-footnotes .footnote-title{margin-bottom:1.5mm;color:var(--chapter);font-weight:800}.item-footnotes ol{margin:0;padding-left:5mm}.item-footnotes li{padding:.6mm 0}.item-footnotes .footnote-number{color:var(--chapter);font-weight:800}@media print{.item-footnotes{break-before:avoid;page-break-before:avoid;break-inside:avoid;page-break-inside:avoid}}
    `;
  }

  function build(payload = {}) {
    const report = payload.report || {};
    const rows = (payload.rows || payload.data || []).filter(row => String(row.content || "").trim() || String(citationBundleFor(row)?.body || "").trim());
    const chapters = groupRows(rows);
    const company = report.company_name || report.companyName || "企业名称待完善";
    const year = report.report_year || report.reportYear || new Date().getFullYear();
    const period = report.report_period || report.reportPeriod || "年度";
    const title = report.name || `${year} 年 ESG 报告`;
    const compilation = payload.compilation || [];
    const companyMissing = !String(report.company_name || report.companyName || "").trim() || /未填写|待补充|待完善/.test(company);
    const missingCount = rows.filter(rowHasMissing).length + (companyMissing ? 1 : 0);
    const visualCount = rows.reduce((total, row) => total + (row.assets || []).length, 0);
    const tableCount = rows.reduce((total, row) => {
      const data = row.table_data || row.table || {};
      const tables = data.tables?.length ? data.tables : (data.columns ? [data] : []);
      return total + tables.filter(table => meaningfulRows(table).length).length;
    }, 0);
    const qualityLabel = missingCount ? "内部审核稿" : "报告预览稿";
    const qualityColor = missingCount ? palette.amber : palette.brand;
    const chapterBars = chapters.map((chapter, index) => {
      const theme = themeFor(chapter.name, index);
      const count = chapter.topics.reduce((sum, topic) => sum + topic.items.length, 0);
      const percent = rows.length ? Math.max(8, Math.round(count / rows.length * 100)) : 0;
      return `<div class="chapter-bar" style="--bar:${theme.color};--share:${percent}%"><span>${theme.code}</span><b>${escapeHtml(chapter.name)}</b><i></i><em>${count}</em></div>`;
    }).join("");
    const coverMap = chapters.slice(0, 8).map((chapter, index) => {
      const theme = themeFor(chapter.name, index);
      return `<span style="--cover-chapter:${theme.color}"><b>${theme.code}</b>${escapeHtml(chapter.name)}</span>`;
    }).join("");
    const toc = chapters.map((chapter, index) => {
      const theme = themeFor(chapter.name, index);
      const count = chapter.topics.reduce((sum, topic) => sum + topic.items.length, 0);
      const topics = chapter.topics.slice(0, 3).map(topic => escapeHtml(topic.name)).join(" · ");
      return `<div class="toc-row" style="--toc-color:${theme.color}"><span>${theme.code}</span><div><b>${escapeHtml(chapter.name)}</b><small>${theme.en}</small><p>${topics}</p></div><em>${count} 项披露</em></div>`;
    }).join("");
    const compilationText = compilation.map(row => `${row.field_label || row.label || "编制信息"}：${row.content || ""}`).join("；");

    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${reportCss()}</style></head><body class="layout-enterprise">
      <main class="report-shell">
        <section class="cover-page">
          <div class="cover-grid"></div><div class="cover-poster"><span>IMPACT</span><span>PEOPLE</span><span>PLANET</span><span>GOVERNANCE</span></div><div class="cover-brand">澄见 ESG <small>CHENGJIAN ESG</small></div><div class="cover-status">${qualityLabel}</div>
          <div class="cover-main"><span class="cover-kicker">SUSTAINABILITY REPORT</span><h1>${escapeHtml(title)}</h1><p class="cover-company">${escapeHtml(company)}</p><div class="cover-rule"></div><div class="cover-year">${escapeHtml(year)}<small>${escapeHtml(period)} · 可持续发展信息披露</small></div></div>
          <div class="cover-map">${coverMap}</div><div class="cover-bottom"><span><b>报告期间</b>${escapeHtml(year)} · ${escapeHtml(period)}</span><span><b>生成状态</b>${missingCount ? `仍有 ${missingCount} 项内容待完善` : "已完成基础内容检查"}</span></div>
        </section>
        <section class="overview-page">
          <div class="front-label">REPORT OVERVIEW</div><h1 class="front-title">报告概览</h1><p class="front-intro">本页根据已确认的填报内容自动生成，用于快速了解报告覆盖范围和当前质量状态。</p>
          <div class="summary-grid"><div class="summary-card"><b>${chapters.length}</b><span>已覆盖章节</span></div><div class="summary-card"><b>${rows.length}</b><span>已填披露项</span></div><div class="summary-card"><b>${visualCount}</b><span>图表与配图</span></div><div class="summary-card"><b>${tableCount}</b><span>结构化数据表</span></div></div>
          <div class="quality-note" style="--quality-color:${qualityColor}"><strong>${qualityLabel}</strong><p>${missingCount ? `检测到 ${missingCount} 项包含“待补充”或企业名称缺失。建议在正式发布前完成核验并清除占位内容。` : "未在已填正文中发现明显占位标记。正式发布前仍需完成业务复核、管理层审阅和适用的第三方鉴证。"}</p></div>
          <div class="overview-story"><div class="overview-bars"><label>披露内容构成 · REPORT COMPOSITION</label>${chapterBars}</div><div class="overview-lens"><span>CONTENT LENS</span><b>${rows.length}</b><small>项已填披露</small><p>${chapters.length} 个章节 · ${tableCount} 张数据表 · ${visualCount} 项视觉内容</p></div></div>
          <div class="overview-info"><div><b>报告主体</b><span>${escapeHtml(company)}</span></div><div><b>报告期间</b><span>${escapeHtml(year)} · ${escapeHtml(period)}</span></div><div><b>编制依据</b><span>${escapeHtml(compilationText || "依据适用监管规则、披露准则及企业内部资料编制")}</span></div><div><b>数据责任</b><span>企业对填报数据的真实性、准确性和完整性负责</span></div></div>
        </section>
        <section class="toc-page"><div class="front-label">CONTENTS</div><h1 class="front-title">目录</h1><p class="front-intro">章节按企业已填写内容动态生成；未填写章节不会进入本次预览。</p><div class="toc-list">${toc || '<p class="front-intro">尚未填写可生成的报告内容。</p>'}</div></section>
        ${chapters.map(renderChapter).join("") || '<section class="chapter-content"><p>尚未填写正文。</p></section>'}
        <section class="chapter-content"><div class="report-footer-note">澄见 ESG 自动排版模板 · 本报告由企业填报数据生成，正式发布前须完成人工复核与适用的鉴证程序。</div></section>
      </main>
    </body></html>`;
  }

  window.ChengjianSimpleReportTemplate = { build, hasMissing, version: "2026.08.29-enterprise-1" };
  // Backward compatibility for a page that still has the previous app.js cached.
  if (!window.ChengjianReportTemplate) window.ChengjianReportTemplate = window.ChengjianSimpleReportTemplate;
})();
