(() => {
  let mode = "text", generationMode = localStorage.getItem("chengjian_generation_mode") === "deep" ? "deep" : "quick";
  const $ = (s, r = document) => r.querySelector(s);
  const request = async (url, method = "GET", body) => {
    const token = localStorage.getItem("chengjian_token") || "";
    const response = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent("chengjian-auth-expired"));
      throw new Error("登录状态已过期，请重新登录");
    }
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const api = (url, body) => request(url, "POST", body);
  const escape = value => String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
  const toast = (text, type = "info") => { const node = document.createElement("div"); node.className = `toast ${type}`; node.textContent = text; document.body.append(node); const timer = setTimeout(() => node.remove(), type === "error" ? 6000 : 3000); node.onclick = () => { clearTimeout(timer); node.remove(); }; };
  const getItem = () => window.CHENGJIAN_ITEMS?.find(item => String(item.id) === $(".tree-item.active")?.dataset.id);
  const current = () => ({ reportId: $("#reportSelect")?.value, item: getItem() });
  const assetLabel = type => ({ chart: "统计图", flowchart: "流程图", visual: "图片" })[type] || "候选内容";
  function paintGenerationMode() {
    const options = $("#textOptions"); if (!options) return;
    const chosen = $("#textMode")?.value || generationMode;
    options.querySelectorAll("[data-text-mode]").forEach(button => {
      const active = button.dataset.textMode === chosen;
      button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active));
      button.style.cssText = `display:block;width:100%;min-height:40px;margin:0;padding:6px 10px;border:1px solid ${active ? "#126b63" : "#cfdfda"};border-radius:10px;background:${active ? "#126b63" : "#fff"};color:${active ? "#fff" : "#355a53"};font:750 14px/1.2 \"PingFang SC\",\"Microsoft YaHei\",sans-serif;box-shadow:${active ? "0 4px 10px rgba(18,107,99,.24)" : "none"};cursor:pointer`;
    });
  }
  const assetCard = asset => `<article class="asset-candidate" data-asset="${asset.id}"><div class="asset-thumb"><img src="${asset.dataUrl}" alt="候选${assetLabel(asset.assetType)}" title="点击放大预览"><span>点击放大</span></div><div class="asset-copy"><b>${assetLabel(asset.assetType)}候选</b><span class="source-badge">${asset.sourceType === "system" ? "系统生成" : "AI 生成"}${asset.model ? ` · ${escape(asset.model)}` : ""}</span><span>等待你确认插入当前报告项</span></div><div class="asset-actions"><button class="btn primary" data-adopt>确认插入</button><button class="btn reject" data-reject>拒绝</button></div></article>`;
  function renderAssets() {
    const { reportId, item } = current(); if (!reportId || !item) return;
    const token = localStorage.getItem("chengjian_token") || "";
    fetch(`/api/filing/reports/${reportId}/items/${encodeURIComponent(item.id)}/assets`, { headers: { Authorization: `Bearer ${token}` } }).then(r => { if (r.status === 401) { window.dispatchEvent(new CustomEvent("chengjian-auth-expired")); throw new Error("登录状态已过期，请重新登录"); } return r.json(); }).then(data => {
      if (!data.ok) return;
      document.querySelectorAll(".confirmed-assets").forEach(n => n.remove());
      const accepted = data.data.filter(asset => asset.status === "adopted"); if (!accepted.length) return;
      const anchor = $(".main .card"); if (!anchor) return;
      const box = document.createElement("section"); box.className = "card confirmed-assets";
      box.innerHTML = `<div class="card-head">已确认内容 <span class="chip">${accepted.length} 项</span></div><div class="asset-gallery">${accepted.map(asset => `<figure><img src="${asset.data_url}" alt="已确认${assetLabel(asset.asset_type)}"><figcaption>${assetLabel(asset.asset_type)} · ${asset.source_type === "system" ? "系统生成" : "AI 生成"}${asset.model ? ` · ${escape(asset.model)}` : ""}</figcaption></figure>`).join("")}</div>`;
      anchor.insertAdjacentElement("afterend", box);
    }).catch(() => {});
  }
  async function reportDocument() {
    const reportId = $("#reportSelect")?.value, token = localStorage.getItem("chengjian_token") || "";
    if (!reportId) throw new Error("请先选择报告");
    const result = await fetch(`/api/filing/reports/${encodeURIComponent(reportId)}/preview`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
    if (!result.ok) throw new Error(result.error || "无法读取报告");
    if (!window.ChengjianReportTemplate?.build) throw new Error("专业导出模板尚未加载，请刷新页面后重试");
    return window.ChengjianReportTemplate.build(result.data);
  }
  function wireExport() {
    const preview = $("#preview"), print = $("#printPdf"); if (!preview || preview.dataset.assets) return;
    [preview, print].forEach(node => node.dataset.assets = "1");
    preview.onclick = async () => { try { window.chengjianShowReportPreview(await reportDocument()); } catch (e) { toast(e.message, "error"); } };
    print.onclick = async () => { try { window.chengjianShowReportPreview(await reportDocument(), true); } catch (e) { toast(e.message, "error"); } };
  }
  const buttonText = kind => ({ chart: "生成统计图", flowchart: "生成流程图", image: "生成图片" })[kind];
  async function generate(kind) {
    const { reportId, item } = current(); if (!reportId || !item) return toast("请先选择一个披露项");
    const context = { reportId: String(reportId), itemId: String(item.id) }, prompt = $("#prompt"), instruction = prompt?.value.trim() || "";
    const rows = [...document.querySelectorAll("#tableRows tr")].map(row => Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.dataset.column, input.value.trim()])));
    const send = $("#send"), started = Date.now(); let timer;
    try {
      if (kind === "chart" && !rows.some(row => String(row.value || "").trim() && Number.isFinite(Number(String(row.value).replace(/,/g, ""))))) { $(".data-table")?.scrollIntoView({ behavior: "smooth", block: "center" }); return toast("请先在数据表填写至少一项数值，再生成统计图。", "error"); }
      if (send) { send.disabled = true; send.textContent = `${buttonText(kind)}中 · 0 秒`; timer = setInterval(() => { if (send) send.textContent = `${buttonText(kind)}中 · ${Math.round((Date.now() - started) / 1000)} 秒`; }, 1000); }
      if (kind === "image") toast("图片生成通常需要 20–50 秒，请勿重复提交。", "info");
      const url = { chart: "/api/filing/generate-chart", flowchart: "/api/filing/generate-flowchart", image: "/api/filing/generate-image" }[kind];
      const result = await api(url, { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, instruction, rows, chartTheme: $("#chartTheme")?.value, flowTheme: $("#flowTheme")?.value, flowLayout: $("#flowLayout")?.value, flowStyle: $("#flowStyle")?.value, reportMode: localStorage.getItem("chengjian_report_mode") || "review", mode: $("#textMode")?.value || "quick", imageSize: $("#imageSize")?.value, imageStyle: $("#imageStyle")?.value });
      const latest = current();
      if (String(latest.reportId) !== context.reportId || String(latest.item?.id) !== context.itemId || String(result.asset?.reportId) !== context.reportId || String(result.asset?.itemId) !== context.itemId) return toast("生成已完成，但当前已切换报告或披露项；候选内容不会显示在错误位置。", "info");
      if (prompt) prompt.value = "";
      const chat = $("#chat"); chat.insertAdjacentHTML("beforeend", assetCard(result.asset)); const node = chat.lastElementChild;
      node.querySelector("[data-adopt]").onclick = async () => { try { await api(`/api/filing/reports/${context.reportId}/items/${encodeURIComponent(context.itemId)}/assets/${result.asset.id}/adopt`, {}); node.remove(); renderAssets(); toast("已确认插入当前报告项"); } catch (e) { toast(e.message, "error"); } };
      node.querySelector("[data-reject]").onclick = async () => { try { await api(`/api/filing/reports/${context.reportId}/items/${encodeURIComponent(context.itemId)}/assets/${result.asset.id}/reject`, {}); node.remove(); toast("已拒绝该候选内容"); } catch (e) { toast(e.message, "error"); } };
      if (result.warning) toast(result.warning, "info"); chat.scrollTop = chat.scrollHeight;
    } catch (e) { toast(e.message, "error"); }
    finally { clearInterval(timer); if (send) { send.disabled = false; send.textContent = buttonText(kind); } }
  }
  function timedTextSend(originalSend) {
    return async () => {
      const deep = $("#textMode")?.value === "deep", send = $("#send"), started = Date.now();
      const timer = deep ? setInterval(() => { if (send?.disabled) send.textContent = `深度生成中 · ${Math.round((Date.now() - started) / 1000)} 秒`; }, 1000) : null;
      try { await originalSend(); } finally { clearInterval(timer); }
    };
  }
  function setMode(next, originalSend) {
    mode = next; document.querySelectorAll(".ai-mode").forEach(button => button.classList.toggle("active", button.dataset.mode === next));
    const prompt = $("#prompt"), send = $("#send"); if (!prompt || !send) return;
    placeModeControl(next !== "table");
    $("#flowOptions")?.classList.add("hidden");
    $("#textOptions")?.classList.toggle("hidden", next === "table"); $(".quick")?.querySelectorAll("button[data-q]").forEach(button => button.classList.toggle("context-hidden", next !== "text"));
    paintGenerationMode();
    if (next === "text") { $("#textMode").disabled = false; const textMode = $("#textMode")?.value || "quick"; prompt.placeholder = ""; send.textContent = textMode === "quick" ? "生成候选稿" : "生成候选稿"; send.onclick = timedTextSend(originalSend); }
    if (next === "table") { prompt.placeholder = ""; send.textContent = "套用表格模板"; send.onclick = () => { const result = window.chengjianApplyTableTemplate?.(); if (!result?.ok) return toast(result?.reason || "当前项暂无可用的表格模板", "error"); const card = $("#tableSection") || $(".data-table")?.closest(".card") || $(".data-table")?.closest("details"); if (card) { if (card.tagName === "DETAILS") card.open = true; card.scrollIntoView({ behavior: "smooth", block: "start" }); $("#tableRows input")?.focus(); } toast(`已写入 ${result.count} 行表格结构，请补充或核实数据`, "success"); }; }
    if (next === "flow") syncFlowAction();
  }
  function syncFlowAction() {
    const prompt = $("#prompt"), send = $("#send"); if (!prompt || !send) return;
    placeModeControl(true); $("#flowOptions")?.classList.remove("hidden"); $("#textMode").disabled = false;
    prompt.placeholder = ""; send.textContent = "生成流程图"; send.onclick = () => generate("flowchart");
  }
  function placeModeControl(visible) {
    const options = $("#textOptions"), prompt = $(".prompt"); if (!options || !prompt) return;
    if (options.parentElement !== prompt.parentElement) prompt.insertAdjacentElement("beforebegin", options);
    options.classList.toggle("hidden", !visible); options.style.display = visible ? "block" : "none";
  }
  function decorateChoice(selectId) {
    const select = $(`#${selectId}`); if (!select || select.dataset.decorated) return;
    select.dataset.decorated = "1"; select.classList.add("native-choice-source");
    const control = document.createElement("div"); control.className = "choice-control";
    const label = () => select.selectedOptions?.[0]?.textContent || "请选择";
    control.innerHTML = `<button type="button" class="choice-trigger" aria-haspopup="listbox"><span>${escape(label())}</span><i>⌄</i></button><div class="choice-menu" role="listbox">${[...select.options].map(option => `<button type="button" role="option" data-value="${escape(option.value)}">${escape(option.textContent)}</button>`).join("")}</div>`;
    const trigger = $(".choice-trigger", control), menu = $(".choice-menu", control), sync = () => { $("span", trigger).textContent = label(); menu.querySelectorAll("button").forEach(button => button.classList.toggle("selected", button.dataset.value === select.value)); };
    trigger.onclick = event => { event.stopPropagation(); document.querySelectorAll(".choice-control.open").forEach(node => { if (node !== control) node.classList.remove("open"); }); control.classList.toggle("open"); };
    menu.querySelectorAll("button").forEach(button => button.onclick = () => { select.value = button.dataset.value; sync(); control.classList.remove("open"); select.dispatchEvent(new Event("change")); });
    select.insertAdjacentElement("afterend", control); sync();
  }
  async function openCompilation() {
    const reportId = $("#reportSelect")?.value; if (!reportId) return toast("请先选择报告");
    try {
      const result = await request(`/api/filing/reports/${reportId}/compilation`), mask = document.createElement("div");
      mask.className = "report-preview-mask compilation-mask";
      mask.innerHTML = `<section class="report-preview compilation-dialog" role="dialog" aria-modal="true"><header><div><b>报告编制说明</b><span>17 项前置资料，不计入 192 个披露项</span></div><div><button class="btn" data-save>保存</button><button class="btn" data-close>关闭</button></div></header><div class="compilation-fields">${result.data.map(field => `<label><b>${escape(field.label)}</b><textarea data-key="${escape(field.key)}" placeholder="${escape(field.placeholder)}">${escape(field.content)}</textarea></label>`).join("")}</div></section>`;
      document.body.append(mask); const close = () => mask.remove(); mask.onclick = event => { if (event.target === mask) close(); }; $("[data-close]", mask).onclick = close;
      $("[data-save]", mask).onclick = async () => { const button = $("[data-save]", mask); button.disabled = true; try { const fields = [...mask.querySelectorAll("textarea")].map(node => ({ key: node.dataset.key, content: node.value.trim() })); await request(`/api/filing/reports/${reportId}/compilation`, "PUT", { fields }); toast("报告编制说明已保存", "success"); close(); } catch (e) { button.disabled = false; toast(e.message, "error"); } };
    } catch (e) { toast(e.message, "error"); }
  }
  function install() {
    const quick = $(".quick"), send = $("#send"); if (!quick || !send || quick.dataset.modes) return;
    quick.dataset.modes = "1"; const originalSend = send.onclick, templateTag = $(".template-tag"); if (templateTag) templateTag.textContent = `澄见 ESG 2026 通用填报模板 ${window.CHENGJIAN_TEMPLATE_VERSION || "v0.2"}`;
    const readability = document.createElement("style"); readability.textContent = ".quick .ai-mode-tabs{grid-template-columns:repeat(3,1fr)}.quick .ai-mode,.quick .ai-mode-hint{font-size:12px}.quick .ai-mode-hint{color:#3f5c56}.quick .visual-options label,.quick .visual-options small{font-size:12px;color:#3f5c56}.quick .visual-options select,.quick .source-badge{font-size:12px}.quick>#textOptions{display:block!important;width:100%!important;margin:10px 0!important;padding:0!important;border:0!important;background:transparent!important;box-shadow:none!important}.quick>#textOptions.hidden{display:none!important}.quick>#textOptions .mode-segment{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;width:100%!important;min-height:48px!important;gap:5px!important;padding:4px!important;border:1px solid #c7ddd6!important;border-radius:13px!important;background:#eef6f3!important}.quick>#textOptions .mode-segment button{display:block!important;width:100%!important;min-height:38px!important;margin:0!important;padding:6px 10px!important;border:1px solid #cfdfda!important;border-radius:9px!important;background:#fff!important;color:#355a53!important;font:750 13px/1.2 inherit!important;box-shadow:none!important}.quick>#textOptions .mode-segment button.active{border-color:#126b63!important;background:#126b63!important;color:#fff!important;box-shadow:0 4px 10px rgba(18,107,99,.24)!important}"; quick.append(readability);
    if (!$("#compilationStyles")) { const style = document.createElement("style"); style.id = "compilationStyles"; style.textContent = `.compilation-button{width:100%;margin-top:10px}.compilation-dialog{width:min(760px,94vw);max-height:88vh}.compilation-fields{overflow:auto;padding:18px 24px 24px}.compilation-fields label{display:block;margin:0 0 14px;color:#31544d;font-size:13px}.compilation-fields b{display:block;margin-bottom:6px}.compilation-fields textarea{width:100%;min-height:92px;box-sizing:border-box;padding:10px;border:1px solid #d5e5df;border-radius:8px;resize:vertical;font:13px/1.6 inherit}`; document.head.append(style); }
    const reportCard = $(".report-card"); if (reportCard && !$("#compilationButton")) { const button = document.createElement("button"); button.className = "btn compilation-button"; button.id = "compilationButton"; button.textContent = "报告编制说明 · 17 项"; button.onclick = openCompilation; reportCard.insertAdjacentElement("beforeend", button); }
    quick.insertAdjacentHTML("afterbegin", `<style>.source-badge{display:inline-flex;align-items:center;width:max-content;margin:5px 0;padding:2px 7px;border-radius:999px;background:#edf4f1;color:#40655d;font-size:10px;line-height:1.5}.asset-copy{display:flex;flex-direction:column;gap:2px}.visual-options{display:flex;gap:8px;align-items:end;margin:0 0 9px;padding:9px;border:1px solid #e3eae8;border-radius:9px;background:#f8fbfa}.visual-options.hidden{display:none}.visual-options label{display:flex;flex:1;flex-direction:column;gap:3px;color:#4a5d58;font-size:10px}.visual-options select{padding:5px 6px;font-size:11px}.visual-options small{color:#4a5d58;font-size:10px;line-height:1.5}</style><div class="ai-mode-tabs"><button class="ai-mode active" data-mode="text">文本候选稿</button><button class="ai-mode" data-mode="flow">流程图</button><button class="ai-mode" data-mode="chart">统计图</button><button class="ai-mode" data-mode="image">章节配图（可选）</button></div><p class="ai-mode-hint">文本和流程图可按快速或深度模式生成；统计图只使用数值数据；章节配图为可选插图，均需确认后插入。</p><div class="visual-options hidden" id="flowOptions"><label>流程布局<select id="flowLayout"><option value="horizontal">横向流程</option><option value="vertical">纵向步骤</option></select></label><label>流程主题<select id="flowTheme"><option value="corporate">企业矿物绿</option><option value="jade">澄见青绿</option><option value="ocean">深海蓝</option><option value="earth">大地棕</option></select></label><small>正式报告建议选择“企业矿物绿 + 正式企业报告”；流程图包含文字节点，快速模式不调用 API。</small></div><div class="visual-options hidden" id="chartOptions"><label>图表主题<select id="chartTheme"><option value="jade">澄见青绿</option><option value="ocean">深海蓝</option><option value="earth">大地棕</option></select></label><small>单位自动显示；填写数据表“系列”后自动生成图例与多系列对比。</small></div><div class="visual-options hidden" id="imageOptions"><label>版式<select id="imageSize"><option value="landscape">横版报告插图</option><option value="square">方版信息插图</option></select></label><label>风格<select id="imageStyle"><option value="report">报告图形</option><option value="scene">业务场景插画</option></select></label><small>章节配图为可选能力，不替代流程图或统计图。</small></div>`);
    $("#chartOptions")?.remove(); $("#imageOptions")?.remove(); $("#flowOptions small")?.remove();
    const flowOptions = $("#flowOptions");
    if (flowOptions && !$("#flowStyle")) {
      const styleLabel = document.createElement("label");
      styleLabel.innerHTML = `<span>视觉风格</span><select id="flowStyle"><option value="auto">按披露项自动匹配</option><option value="formal">正式企业报告</option><option value="flat">清晰卡片</option><option value="clean">企业蓝图</option><option value="editorial">杂志叙事</option><option value="nature">自然生态</option><option value="impact">影响网络</option><option value="timeline">时间轴</option><option value="dashboard">经营仪表盘</option><option value="ledger">审计台账</option><option value="compliance">合规盾牌</option><option value="signal">风险信号</option><option value="dataflow">数据流</option><option value="systems">系统电路</option><option value="paper">纸张档案</option><option value="terminal">深色终端</option><option value="blueprint">网格蓝图</option><option value="minimal">极简线稿</option><option value="matrix">四象矩阵</option><option value="orbit">影响轨道</option><option value="ribbon">进展丝带</option><option value="seal">治理印章</option><option value="poster">信息海报</option><option value="glass">透光玻璃</option><option value="monochrome">墨线报告</option><option value="radial">辐射协同</option><option value="swimlane">泳道协作</option></select>`;
      const hint = document.createElement("small"); hint.textContent = "风格默认按披露项自动匹配；手动指定后，本次流程图使用所选视觉风格。";
      flowOptions.append(styleLabel, hint);
      const style = document.createElement("style"); style.textContent = ".quick .visual-options{flex-wrap:wrap}.quick .visual-options label{min-width:calc(33.333% - 8px)}.quick .visual-options small{flex:1 0 100%}"; quick.append(style);
    }
    const tabs = quick.querySelector(".ai-mode-tabs"); tabs.innerHTML = '<button class="ai-mode active" data-mode="text">文本</button><button class="ai-mode" data-mode="table">表格</button><button class="ai-mode" data-mode="flow">流程图</button>';
    quick.querySelector(".ai-mode-hint")?.remove();
    const textOptions = document.createElement("div"); textOptions.className = "generation-mode-control"; textOptions.id = "textOptions"; textOptions.style.cssText = "display:block;width:100%;margin:10px 0;padding:0"; textOptions.innerHTML = `<div class="mode-segment" role="group" aria-label="生成模式"><button type="button" aria-pressed="false" data-text-mode="quick">快速生成</button><button type="button" aria-pressed="false" data-text-mode="deep">深度思考</button></div><input id="textMode" type="hidden" value="${generationMode}">`; tabs.insertAdjacentElement("afterend", textOptions);
    $(".mode-segment", textOptions).style.cssText = "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;min-height:52px;gap:5px;padding:5px;border:1px solid #c7ddd6;border-radius:14px;background:#eef6f3";
    quick.querySelectorAll("button[data-q]").forEach(button => button.remove());
    quick.querySelectorAll("[data-text-mode]").forEach(button => button.onclick = event => { event.preventDefault(); event.stopPropagation(); generationMode = button.dataset.textMode; localStorage.setItem("chengjian_generation_mode", generationMode); $("#textMode").value = generationMode; paintGenerationMode(); if (mode === "flow") syncFlowAction(); else setMode("text", originalSend); });
    paintGenerationMode();
    decorateChoice("flowLayout"); decorateChoice("flowTheme"); decorateChoice("flowStyle");
    quick.querySelectorAll(".ai-mode").forEach(button => button.onclick = () => setMode(button.dataset.mode, originalSend));
    setMode(mode, originalSend); renderAssets(); wireExport();
  }
  let installTimer; const scheduleInstall = () => { clearTimeout(installTimer); installTimer = setTimeout(install, 120); }; new MutationObserver(scheduleInstall).observe($("#app"), { childList: true, subtree: true }); window.addEventListener("load", () => setTimeout(install, 50));
})();
