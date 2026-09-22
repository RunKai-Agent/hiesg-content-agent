(() => {
  const batchId = new URLSearchParams(window.location.search).get("batch") || "mainline-20260905-rich-preview";
  const files = {
    sf: {name:"顺丰控股股份有限公司", short:"顺丰", file:"/mainline-20260904/sf-content-10.md", caseName:"顺丰 2025 年可持续发展报告"},
    byd: {name:"比亚迪股份有限公司", short:"比亚迪", file:"/mainline-20260904/byd-content-10.md", caseName:"比亚迪 2025 年可持续发展报告"},
    baosteel: {name:"宝山钢铁股份有限公司", short:"宝钢", file:"/mainline-20260904/baosteel-content-10.md", caseName:"宝钢股份 2025 年可持续发展报告"}
  };
  const itemOrder = ["ESG.BASE.001","ESG.BASE.002","ESG.BASE.008","ESG.BASE.023","ESG.BASE.108","ESG.BASE.127","ESG.BASE.141","ESG.BASE.174","ESG.BASE.181","ESG.BASE.182"];
  const itemLabels = {
    "ESG.BASE.001":"公司信息",
    "ESG.BASE.002":"公司识别及分析议题重要性的方法和过程",
    "ESG.BASE.008":"设置监督和管理可持续发展相关影响、风险和机遇的机构",
    "ESG.BASE.023":"能源利用方面的管理流程和措施",
    "ESG.BASE.108":"员工培训与发展方面的管理流程和措施",
    "ESG.BASE.127":"客户关系管理方面的行动措施及成果",
    "ESG.BASE.141":"供应链安全方面的管理流程和措施",
    "ESG.BASE.174":"能源利用数据表",
    "ESG.BASE.181":"职业健康与安全数据表",
    "ESG.BASE.182":"员工培训与发展数据表"
  };
  const state = {company:"sf", item:itemOrder[0], docs:{}, catalog:itemOrder.map(code => ({code,title:itemLabels[code] || code})), source:"云端样稿库", rowCount:0};
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
  const inline = value => esc(value).replace(/`([^`]+)`/g,"<code>$1</code>").replace(/\*\*([^*]+)\*\*/g,"<strong>$1</strong>");
  function parseDocument(markdown) {
    const lines = markdown.replace(/^\uFEFF/,"").split(/\r?\n/);
    const title = (lines.find(x => x.startsWith("# ")) || "").slice(2).trim();
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("## ")) {
        const raw = line.slice(3).trim();
        const match = raw.match(/^\[?(ESG\.BASE\.\d{3})\]?(?:\s+|｜)?(.*)$/);
        const code = match ? match[1] : raw.split(/\s|｜/)[0];
        const itemTitle = (match?.[2] || "").trim() || itemLabels[code] || code;
        blocks.push({code, title:itemTitle, lines:[]});
        i += 1;
        while (i < lines.length && !lines[i].startsWith("## ")) { blocks[blocks.length - 1].lines.push(lines[i]); i += 1; }
      } else i += 1;
    }
    return {title, blocks};
  }
  function renderTable(lines, start) {
    const rows = [];
    let i = start;
    while (i < lines.length && lines[i].trim().startsWith("|")) {
      const cells = lines[i].trim().replace(/^\||\|$/g,"").split("|").map(x => x.trim());
      if (!cells.every(x => /^:?-{3,}:?$/.test(x))) rows.push(cells);
      i += 1;
    }
    if (rows.length < 2) return {html:"", next:i};
    const head = rows[0];
    const body = rows.slice(1);
    return {html:`<div class="table-wrap"><table><thead><tr>${head.map(x=>`<th>${inline(x)}</th>`).join("")}</tr></thead><tbody>${body.map(row=>`<tr>${head.map((_,n)=>`<td>${inline(row[n] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,next:i};
  }
  function renderLines(lines) {
    let html = "", i = 0, paragraphs = [];
    const flush = () => { if (paragraphs.length) { html += `<div class="prose">${paragraphs.map(x=>`<p>${inline(x)}</p>`).join("")}</div>`; paragraphs=[]; } };
    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line) { flush(); i += 1; continue; }
      if (line.startsWith("### ")) {
        flush();
        html += `<div class="section"><h3>${inline(line.slice(4))}</h3>`;
        i += 1;
        while (i < lines.length && !lines[i].trim()) i += 1;
        if (i < lines.length && lines[i].trim().startsWith("|")) {
          const table = renderTable(lines, i);
          html += table.html;
          i = table.next;
        } else {
          const para = [];
          while (i < lines.length && lines[i].trim() && !lines[i].startsWith("### ")) {
            para.push(lines[i].trim());
            i += 1;
          }
          if (para.length) html += `<div class="prose">${para.map(x=>`<p>${inline(x)}</p>`).join("")}</div>`;
        }
        html += `</div>`;
        continue;
      }
      if (line.startsWith("---")) { flush(); i += 1; continue; }
      if (line.startsWith("企业：") || line.startsWith("报告期：") || line.startsWith("主案例：")) { flush(); i += 1; continue; }
      paragraphs.push(lines[i].trim()); i += 1;
    }
    flush(); return html;
  }
  function currentBlock() {
    const doc = state.docs[state.company];
    return doc?.blocks.find(x => x.code === state.item) || null;
  }
  function firstAvailableItem(companyKey) {
    const doc = state.docs[companyKey];
    return state.catalog.find(item => doc?.blocks.some(block => block.code === item.code))?.code || state.catalog[0]?.code || itemOrder[0];
  }
  function updateStats() {
    $("stats-companies").textContent = String(Object.keys(files).length);
    $("stats-items").textContent = String(state.catalog.length);
    $("stats-rows").textContent = String(state.rowCount || state.catalog.length * Object.keys(files).length);
  }
  function renderLists() {
    $("company-list").innerHTML = Object.entries(files).map(([key,v]) => `<button class="company-button ${key===state.company?"active":""}" data-company="${key}"><strong>${v.short}</strong><span>${v.name}</span></button>`).join("");
    const doc = state.docs[state.company];
    $("item-list").innerHTML = state.catalog.map(item => { const code=item.code; const b=doc?.blocks.find(x=>x.code===code); return `<button class="item-button ${code===state.item?"active":""}" data-item="${code}"><code>${code}</code><span>${esc(b?.title || item.title || itemLabels[code] || "正在读取…")}</span></button>`; }).join("");
    document.querySelectorAll("[data-company]").forEach(el => el.addEventListener("click",()=>{state.company=el.dataset.company;state.item=firstAvailableItem(state.company);renderLists();renderContent();}));
    document.querySelectorAll("[data-item]").forEach(el => el.addEventListener("click",()=>{state.item=el.dataset.item;renderLists();renderContent();}));
  }
  function renderContent() {
    const block = currentBlock(), company=files[state.company];
    if (!block) { $("content").hidden=true; $("loading").hidden=false; $("loading").textContent="该披露项正在读取……"; return; }
    const sourceLine = block.lines.find(x => x.startsWith("案例PDF")) || "依据与页码见样稿末尾核查说明。";
    $("loading").hidden=true; $("content").hidden=false;
    $("content").innerHTML = `<div class="content-head"><div class="content-kicker">${esc(block.code)} · 逐项训练输出</div><h2>${esc(block.title)}</h2><p>${esc(company.name)} · 2025年度 · 最终拟填文本预览</p></div><div class="source-bar"><span class="source-chip">${esc(state.source)}</span><span class="source-chip">正文：企业案例事实</span><span class="source-chip">表格：同一披露项数据</span><span class="source-chip">${esc(company.caseName)}</span></div>${renderLines(block.lines)}<div class="section"><div class="note"><strong>审阅提示</strong>${esc(sourceLine.replace(/^案例PDF/,"案例页码："))}</div></div>`;
  }
  async function loadFromDatabase() {
    const response = await fetch(`/api/training-samples?batch=${encodeURIComponent(batchId)}`, {cache:"no-store"});
    if (!response.ok) return false;
    const payload = await response.json();
    if (!payload.ok || !Array.isArray(payload.samples) || payload.samples.length < 3) return false;
    const catalogMap = new Map();
    for (const row of payload.samples) {
      if (!catalogMap.has(row.item_id)) catalogMap.set(row.item_id, {code:row.item_id, title:row.item_title || itemLabels[row.item_id] || row.item_id});
    }
    state.catalog = [...catalogMap.values()].sort((a,b)=>a.code.localeCompare(b.code));
    state.rowCount = payload.samples.length;
    for (const [key, company] of Object.entries(files)) {
      const rows = payload.samples.filter(row => row.company_key === key);
      if (!rows.length) return false;
      state.docs[key] = {title: company.name, blocks: rows.map(row => {
        const parsed = parseDocument(row.item_markdown);
        return parsed.blocks[0] || {code: row.item_id, title: row.item_title || itemLabels[row.item_id] || row.item_id, lines: []};
      })};
    }
    state.source = "云端数据库样稿库";
    state.item = firstAvailableItem(state.company);
    updateStats();
    return true;
  }
  async function load() {
    try {
      const loadedFromDatabase = await loadFromDatabase().catch(() => false);
      if (!loadedFromDatabase) {
        await Promise.all(Object.entries(files).map(async ([key,v]) => { const response=await fetch(v.file,{cache:"no-store"}); if(!response.ok) throw new Error(`${v.file} ${response.status}`); state.docs[key]=parseDocument(await response.text()); }));
        state.source = "静态样稿文件（数据库暂不可用）";
      }
      updateStats(); renderLists(); renderContent();
    } catch (error) { $("loading").textContent="样稿读取失败，请刷新页面重试。"; console.error(error); }
  }
  load();
})();
