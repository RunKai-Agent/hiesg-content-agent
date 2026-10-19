(() => {
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const text = value => String(value ?? "").trim();
  const sameHeading = (left, right) => text(left).replace(/[。．.：:]+$/u, "") === text(right).replace(/[。．.：:]+$/u, "");
  const itemTables = row => {
    const source = row.table_data || row.table || {};
    return (Array.isArray(source.tables) && source.tables.length ? source.tables : source.columns ? [source] : [])
      .map(table => ({ ...table, rows: (table.rows || []).filter(value => Object.entries(value || {}).some(([key, cell]) => !/^(metric|indicator|item|name|unit|label)$/iu.test(key) && text(cell))) }))
      .filter(table => table.rows.length);
  };
  const itemText = row => text(row.content).split(/\n+/u).map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph && !/【(?:待补充|待确认|待核验|请填写)[^】]*】/u.test(paragraph))
    .map(paragraph => paragraph.replace(/\{\{\s*cite\s*:\s*[^{}]+\s*\}\}/giu, "").trim()).filter(Boolean);
  const included = row => itemText(row).length || itemTables(row).length;
  const group = rows => {
    const chapters = new Map();
    rows.forEach(row => {
      const name = text(row.l1) || "其他披露";
      const topic = text(row.l2) || "专题披露";
      if (!chapters.has(name)) chapters.set(name, new Map());
      if (!chapters.get(name).has(topic)) chapters.get(name).set(topic, []);
      chapters.get(name).get(topic).push(row);
    });
    return [...chapters].map(([name, topics]) => ({ name, topics: [...topics].map(([label, items]) => ({ label, items })) }));
  };
  const renderTable = (table, index) => {
    const columns = Array.isArray(table.columns) ? table.columns : [];
    if (!columns.length || !table.rows.length) return "";
    return `<section class="data-table"><h4>${escape(table.name || `数据表 ${index + 1}`)}</h4><table><thead><tr>${columns.map(column => `<th>${escape(column.label || column.key)}</th>`).join("")}</tr></thead><tbody>${table.rows.map(row => `<tr>${columns.map(column => {
      const value = row[column.key];
      const numeric = /^(value|number|amount)$/iu.test(column.key) || /数值|金额|数量|比例|本年|报告期|20\d{2}/u.test(column.label || "");
      return `<td${numeric ? ' class="numeric"' : ""}>${escape(value ?? "")}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></section>`;
  };
  const renderItem = (row, parentTitle = "") => {
    const paragraphs = itemText(row);
    const tables = itemTables(row);
    const assets = (row.assets || []).filter(asset => text(asset.data_url || asset.dataUrl));
    const figure = asset => `<figure class="report-figure"><img src="${escape(asset.data_url || asset.dataUrl)}" alt="${escape(asset.asset_type === "chart" ? "统计图" : asset.asset_type === "flowchart" ? "流程图" : "配图")}"><figcaption>${escape(asset.asset_type === "chart" ? "统计图" : asset.asset_type === "flowchart" ? "流程图" : "项目配图")}</figcaption></figure>`;
    const contextFigures = assets.filter(asset => asset.asset_type !== "chart").map(figure).join("");
    const chartFigures = assets.filter(asset => asset.asset_type === "chart").map(figure).join("");
    const title = text(row.item_title || row.item || "披露事项");
    return `<section class="disclosure">${sameHeading(title, parentTitle) ? "" : `<h3>${escape(title)}</h3>`}${paragraphs.map(paragraph => `<p>${escape(paragraph)}</p>`).join("")}${contextFigures}${tables.map(renderTable).join("")}${chartFigures}</section>`;
  };
  const css = `
    @font-face{font-family:CJ;src:url('/assets/fonts/NotoSansSC-Regular.otf') format('opentype');font-weight:400;font-display:swap}
    @page{size:A4 portrait;margin:18mm 18mm 19mm;@bottom-left{content:'金言玉策 ESG';font:8pt CJ,'PingFang SC',sans-serif;color:#758682}@bottom-right{content:counter(page);font:8pt CJ,'PingFang SC',sans-serif;color:#758682}}
    *{box-sizing:border-box}html,body{margin:0;padding:0;background:#e9efec;color:#213b36;font-family:CJ,'PingFang SC','Microsoft YaHei',sans-serif}body{font-size:11pt;line-height:1.65}
    .page{width:210mm;min-height:297mm;margin:18px auto;padding:18mm;background:#fff;box-shadow:0 8px 32px #263d3518}
    .cover{display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;break-after:page;page-break-after:always;background:linear-gradient(150deg,#fff 54%,#f0f7f3 100%)}
    .brand{display:flex;align-items:center;gap:8px;color:#376c5d;font-size:9pt;letter-spacing:.08em}.brand img{width:25mm;max-height:17mm;object-fit:contain;object-position:left center}
    .cover-main{border-top:2px solid #287565;padding-top:18mm}.cover-kicker,.eyebrow{display:block;color:#4a8b77;font-size:9pt;font-weight:700;letter-spacing:.18em}.cover h1{max-width:160mm;margin:8mm 0 5mm;color:#173f36;font-size:30pt;line-height:1.33;overflow-wrap:anywhere}.cover-company{max-width:160mm;font-size:17pt;line-height:1.5;overflow-wrap:anywhere}.cover-year{font-size:30pt;color:#287565;font-weight:700}.cover-period{font-size:10pt;color:#5d756d}
    .cover-foot{border-top:1px solid #c9ddd3;padding-top:5mm;color:#62756e;font-size:9pt}.section-kicker{color:#2b7867;font-size:9pt;letter-spacing:.14em}
    .contents{min-height:0;break-after:page;page-break-after:always}.contents h1{font-size:25pt;margin:1mm 0 16mm;color:#173f36}.toc-chapter{display:grid;grid-template-columns:11mm 1fr;gap:5mm;margin:0 0 8mm;padding-bottom:6mm;border-bottom:1px solid #dce8e2;break-inside:avoid}.toc-number{color:#2b7867;font-size:16pt;font-weight:700}.toc-chapter b{font-size:13pt}.toc-topics{margin-top:2mm;color:#65766f;font-size:9.5pt;line-height:1.8}
    .chapter{margin:18px auto 12mm}.chapter-head{break-inside:avoid;page-break-inside:avoid;margin:0 0 8mm;border-top:2px solid #287565;padding-top:5mm;break-after:avoid}.chapter-head span{display:block;break-after:avoid;color:#2b7867;font-size:9pt;letter-spacing:.12em}.chapter-head h1{margin:1mm 0 0;font-size:21pt;line-height:1.35}.topic{margin:0 0 9mm}.topic>h2{margin:0 0 5mm;padding-bottom:2mm;border-bottom:1px solid #dce8e2;font-size:15pt;line-height:1.4;break-after:avoid}.disclosure{margin:0 0 7mm;min-width:0}.disclosure h3{margin:0 0 2mm;color:#205e51;font-size:11.5pt;line-height:1.45;break-after:avoid}.disclosure p{margin:0 0 3mm;text-align:justify;orphans:3;widows:3;white-space:pre-wrap;overflow-wrap:anywhere}
    .compilation{margin-bottom:12mm}.compilation-block{margin-bottom:6mm;break-inside:avoid}.compilation-block h2{font-size:11.5pt;color:#205e51;margin:0 0 2mm}.compilation-block p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
    .report-figure{margin:5mm auto;max-width:100%;break-inside:avoid;page-break-inside:avoid}.report-figure img{display:block;max-width:100%;max-height:145mm;margin:auto;object-fit:contain}.report-figure figcaption{margin-top:2mm;color:#71847b;text-align:center;font-size:8.5pt}
    .data-table{margin:6mm 0;break-inside:auto}.data-table h4{margin:0 0 2mm;color:#275f51;font-size:10pt;break-after:avoid}.data-table table{width:100%;border-collapse:collapse;font-size:8.5pt;table-layout:fixed}.data-table thead{display:table-header-group}.data-table tr{break-inside:avoid}.data-table th,.data-table td{padding:2mm;border-bottom:1px solid #d8e4de;text-align:left;vertical-align:top;overflow-wrap:anywhere}.data-table th{background:#eaf3ee;color:#245747}.data-table td.numeric{text-align:right;font-variant-numeric:tabular-nums}
    .empty{padding:20mm 0;color:#677d73}.report-note{margin-top:12mm;padding-top:4mm;border-top:1px solid #dce8e2;color:#62756e;font-size:9pt}
    @media print{html,body{background:#fff;print-color-adjust:exact;-webkit-print-color-adjust:exact}.page{width:auto;min-height:0;margin:0;padding:0;box-shadow:none}.cover{height:260mm;min-height:260mm}.contents{min-height:0}.chapter-head,.topic>h2,.disclosure h3{break-after:avoid}.report-figure{break-inside:avoid}}
  `;
  function build(payload = {}) {
    const report = payload.report || {};
    const rows = (payload.rows || payload.data || []).filter(included);
    const compilation = (Array.isArray(payload.compilation) ? payload.compilation : []).filter(entry => text(entry.content));
    const chapters = group(rows);
    const basis = chapters.find(chapter => chapter.name === "报告编制说明");
    if (compilation.length && basis) {
      basis.compilation = compilation.splice(0);
    }
    const name = text(report.name) || `${report.report_year || new Date().getFullYear()} 年 ESG 报告`;
    const company = text(report.company_name || report.companyName) || "企业名称";
    const year = text(report.report_year || report.reportYear) || String(new Date().getFullYear());
    const period = text(report.report_period || report.reportPeriod) || "年度";
    const coverImage = text(report.cover_image || report.coverImage);
    const contents = chapters.length || compilation.length ? `<section class="page contents"><span class="section-kicker">CONTENTS</span><h1>目录</h1>${compilation.length ? '<div class="toc-chapter"><span class="toc-number">00</span><div><b>报告编制说明</b></div></div>' : ""}${chapters.map((chapter, index) => `<div class="toc-chapter"><span class="toc-number">${String(index + 1).padStart(2, "0")}</span><div><b>${escape(chapter.name)}</b><div class="toc-topics">${chapter.topics.map(topic => escape(topic.label)).join("　·　")}</div></div></div>`).join("")}</section>` : "";
    const compilationHtml = compilation.length ? `<section class="page compilation"><header class="chapter-head"><span>REPORT BASIS</span><h1>报告编制说明</h1></header>${compilation.map(entry => `<section class="compilation-block"><h2>${escape(entry.field_label || entry.label || "编制说明")}</h2><p>${escape(entry.content)}</p></section>`).join("")}</section>` : "";
    const body = chapters.map((chapter, index) => `<section class="page chapter"><header class="chapter-head"><span>CHAPTER ${String(index + 1).padStart(2, "0")}</span><h1>${escape(chapter.name)}</h1></header>${(chapter.compilation || []).map(entry => `<section class="compilation-block"><h2>${escape(entry.field_label || entry.label)}</h2><p>${escape(entry.content)}</p></section>`).join("")}${chapter.topics.map(topic => `<section class="topic">${topic.label === chapter.name ? "" : `<h2>${escape(topic.label)}</h2>`}${topic.items.map(row => renderItem(row, topic.label === chapter.name ? chapter.name : topic.label)).join("")}</section>`).join("")}</section>`).join("");
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)}</title><style>${css}</style></head><body><main><section class="page cover"><div class="brand"><img src="/brand-logo.png" alt="金言玉策 ESG"><span>ESG REPORTING</span></div><div class="cover-main"><span class="cover-kicker">SUSTAINABILITY REPORT</span><h1>${escape(name)}</h1><p class="cover-company">${escape(company)}</p></div><div><div class="cover-year">${escape(year)}</div><div class="cover-period">${escape(period)}报告</div></div><div class="cover-foot">${coverImage ? `<img src="${escape(coverImage)}" alt="企业报告封面图" style="max-width:100%;max-height:50mm;object-fit:contain;display:block;margin-bottom:5mm">` : ""}企业可持续发展信息披露</div></section>${contents}${compilationHtml}${body || (!compilationHtml ? '<section class="page empty">当前报告尚无已填写的披露内容。</section>' : "")}</main></body></html>`;
  }
  window.ChengjianProfessionalReportTemplate = { build, version: "2026.09.30-final" };
  window.ChengjianReportTemplate = window.ChengjianProfessionalReportTemplate;
})();
