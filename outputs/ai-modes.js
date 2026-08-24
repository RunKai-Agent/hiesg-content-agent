(() => {
  let mode = "text";
  const $ = (s, r = document) => r.querySelector(s);
  const request = async (url, method = "GET", body) => {
    const token = localStorage.getItem("chengjian_token") || "";
    const response = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const api = (url, body) => request(url, "POST", body);
  const escape = value => String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
  const toast = (text, type = "info") => { const node = document.createElement("div"); node.className = `toast ${type}`; node.textContent = text; document.body.append(node); const timer = setTimeout(() => node.remove(), type === "error" ? 6000 : 3000); node.onclick = () => { clearTimeout(timer); node.remove(); }; };
  const getItem = () => window.CHENGJIAN_ITEMS?.find(item => String(item.id) === $(".tree-item.active")?.dataset.id);
  const current = () => ({ reportId: $("#reportSelect")?.value, item: getItem() });
  const assetLabel = type => ({ chart: "统计图", flowchart: "流程图", visual: "图片" })[type] || "候选内容";
  const assetCard = asset => `<article class="asset-candidate" data-asset="${asset.id}"><div class="asset-thumb"><img src="${asset.dataUrl}" alt="候选${assetLabel(asset.assetType)}" title="点击放大预览"><span>点击放大</span></div><div class="asset-copy"><b>${assetLabel(asset.assetType)}候选</b><span class="source-badge">${asset.sourceType === "system" ? "系统生成" : "AI 生成"}${asset.model ? ` · ${escape(asset.model)}` : ""}</span><span>等待你确认插入当前报告项</span></div><div class="asset-actions"><button class="btn primary" data-adopt>确认插入</button><button class="btn reject" data-reject>拒绝</button></div></article>`;
  function renderAssets() {
    const { reportId, item } = current(); if (!reportId || !item) return;
    const token = localStorage.getItem("chengjian_token") || "";
    fetch(`/api/filing/reports/${reportId}/items/${encodeURIComponent(item.id)}/assets`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).then(data => {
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
    const filing = await fetch(`/api/filing/?reportId=${reportId}`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
    if (!filing.ok) throw new Error(filing.error || "无法读取报告");
    const blocks = await Promise.all(filing.data.filter(row => row.content?.trim()).map(async row => {
      const assets = await fetch(`/api/filing/reports/${reportId}/items/${encodeURIComponent(row.item_id)}/assets`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => ({ data: [] }));
      const images = (assets.data || []).filter(asset => asset.status === "adopted").map(asset => `<figure><img src="${asset.data_url}" alt="${assetLabel(asset.asset_type)}"><figcaption>${assetLabel(asset.asset_type)}</figcaption></figure>`).join("");
      return `<h2>${escape(row.l1)} · ${escape(row.l2)}</h2><h3>${escape(row.item_title)}</h3><p>${escape(row.content)}</p>${images}`;
    }));
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(filing.report.name)}</title><style>body{font-family:"PingFang SC",Arial,sans-serif;color:#17332f;max-width:820px;margin:48px auto;line-height:1.8}h1{font-size:28px;border-bottom:2px solid #126b63;padding-bottom:14px}h2{font-size:20px;margin-top:34px;color:#126b63}h3{font-size:16px;margin-top:22px}p{white-space:pre-wrap}figure{margin:18px 0}img{max-width:100%;max-height:520px;border:1px solid #d9e7e1;border-radius:8px}figcaption{font-size:12px;color:#6e817c}</style></head><body><h1>${escape(filing.report.name)}</h1><p>企业：${escape(filing.report.company_name || "未填写")}　年度：${escape(filing.report.report_year || "2026")}　期间：${escape(filing.report.report_period || "")}</p>${blocks.join("") || "<p>尚未填写正文。</p>"}</body></html>`;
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
      const result = await api(url, { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, instruction, rows, chartTheme: $("#chartTheme")?.value, flowTheme: $("#flowTheme")?.value, flowLayout: $("#flowLayout")?.value, mode: $("#textMode")?.value || "quick", imageSize: $("#imageSize")?.value, imageStyle: $("#imageStyle")?.value });
      const latest = current();
      if (String(latest.reportId) !== context.reportId || String(latest.item?.id) !== context.itemId || String(result.asset?.reportId) !== context.reportId || String(result.asset?.itemId) !== context.itemId) return toast("生成已完成，但当前已切换报告或披露项；候选内容不会显示在错误位置。", "info");
      if (prompt) prompt.value = "";
      const chat = $("#chat"); chat.insertAdjacentHTML("beforeend", assetCard(result.asset)); const node = chat.lastElementChild;
      node.querySelector("[data-adopt]").onclick = async () => { try { await api(`/api/filing/reports/${context.reportId}/items/${encodeURIComponent(context.itemId)}/assets/${result.asset.id}/adopt`, {}); node.remove(); renderAssets(); toast("已确认插入当前报告项"); } catch (e) { toast(e.message, "error"); } };
      node.querySelector("[data-reject]").onclick = async () => { try { await api(`/api/filing/reports/${context.reportId}/items/${encodeURIComponent(context.itemId)}/assets/${result.asset.id}/reject`, {}); node.remove(); toast("已拒绝该候选内容"); } catch (e) { toast(e.message, "error"); } };
      chat.scrollTop = chat.scrollHeight;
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
    ["flow", "chart", "image"].forEach(name => $(`#${name}Options`)?.classList.add("hidden"));
    $("#textOptions")?.classList.remove("hidden"); $(".quick")?.querySelectorAll("button[data-q]").forEach(button => button.classList.toggle("context-hidden", next !== "text"));
    $("#visualPicker")?.classList.toggle("hidden", next !== "visual");
    if (next === "text") { $("#textMode").disabled = false; const textMode = $("#textMode")?.value || "quick"; prompt.placeholder = textMode === "quick" ? "可补充本项资料；快速模式不会调用外部模型…" : "补充说明或告诉 AI 如何深度处理…"; send.textContent = textMode === "quick" ? "模板快速生成" : "深度生成候选稿"; send.onclick = timedTextSend(originalSend); }
    if (next === "table") { $("#textMode").disabled = true; $("#textModeHint").textContent = "表格使用模板套用与手工编辑，不调用文本模型。"; prompt.placeholder = "表格按当前披露项的顾问模板套用；你可以再回到左侧数据表编辑列和内容。"; send.textContent = "打开表格模板"; send.onclick = () => { const card = $("#templateCard"), tab = card?.querySelector("[data-template-tab=table]"); if (card && tab) { card.open = true; tab.click(); card.scrollIntoView({ behavior: "smooth", block: "start" }); } else toast("当前项暂无可用的顾问表格模板"); }; }
    if (next === "visual") syncVisualAction();
  }
  function syncVisualAction() {
    const type = $("#visualType")?.value || "flow", prompt = $("#prompt"), send = $("#send"); if (!prompt || !send) return;
    ["flow", "chart", "image"].forEach(name => $(`#${name}Options`)?.classList.toggle("hidden", name !== type));
    const copy = { flow: ["可补充流程需要强调的环节；快速模式使用模板逻辑，深度模式调用文本模型。", "生成流程图", "flowchart"], chart: ["统计图只使用本项数据表中的数值。未填写数值时会提示并定位到数据表。", "生成统计图", "chart"], image: ["例如：绿色制造、水资源管理，商务简洁的报告图片…", "生成图片", "image"] }[type];
    prompt.placeholder = copy[0]; send.textContent = copy[1]; send.onclick = () => generate(copy[2]); $("#textMode").disabled = type !== "flow" && mode === "visual"; $("#textModeHint").textContent = type === "flow" ? "流程图可选择快速模板生成或深度生成。" : "快速 / 深度仅用于文本和流程图；当前功能按固定规则执行。";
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
    const readability = document.createElement("style"); readability.textContent = ".quick .ai-mode-tabs{grid-template-columns:repeat(3,1fr)}.quick .ai-mode,.quick .ai-mode-hint{font-size:12px}.quick .ai-mode-hint{color:#3f5c56}.quick .visual-options label,.quick .visual-options small{font-size:12px;color:#3f5c56}.quick .visual-options select,.quick .source-badge{font-size:12px}"; quick.append(readability);
    if (!$("#compilationStyles")) { const style = document.createElement("style"); style.id = "compilationStyles"; style.textContent = `.compilation-button{width:100%;margin-top:10px}.compilation-dialog{width:min(760px,94vw);max-height:88vh}.compilation-fields{overflow:auto;padding:18px 24px 24px}.compilation-fields label{display:block;margin:0 0 14px;color:#31544d;font-size:13px}.compilation-fields b{display:block;margin-bottom:6px}.compilation-fields textarea{width:100%;min-height:92px;box-sizing:border-box;padding:10px;border:1px solid #d5e5df;border-radius:8px;resize:vertical;font:13px/1.6 inherit}`; document.head.append(style); }
    const reportCard = $(".report-card"); if (reportCard && !$("#compilationButton")) { const button = document.createElement("button"); button.className = "btn compilation-button"; button.id = "compilationButton"; button.textContent = "报告编制说明 · 17 项"; button.onclick = openCompilation; reportCard.insertAdjacentElement("beforeend", button); }
    quick.insertAdjacentHTML("afterbegin", `<style>.source-badge{display:inline-flex;align-items:center;width:max-content;margin:5px 0;padding:2px 7px;border-radius:999px;background:#edf4f1;color:#40655d;font-size:10px;line-height:1.5}.asset-copy{display:flex;flex-direction:column;gap:2px}.visual-options{display:flex;gap:8px;align-items:end;margin:0 0 9px;padding:9px;border:1px solid #e3eae8;border-radius:9px;background:#f8fbfa}.visual-options.hidden{display:none}.visual-options label{display:flex;flex:1;flex-direction:column;gap:3px;color:#4a5d58;font-size:10px}.visual-options select{padding:5px 6px;font-size:11px}.visual-options small{color:#4a5d58;font-size:10px;line-height:1.5}</style><div class="ai-mode-tabs"><button class="ai-mode active" data-mode="text">文本候选稿</button><button class="ai-mode" data-mode="flow">流程图</button><button class="ai-mode" data-mode="chart">统计图</button><button class="ai-mode" data-mode="image">章节配图（可选）</button></div><p class="ai-mode-hint">文本和流程图可按快速或深度模式生成；统计图只使用数值数据；章节配图为可选插图，均需确认后插入。</p><div class="visual-options hidden" id="flowOptions"><label>流程布局<select id="flowLayout"><option value="horizontal">横向流程</option><option value="vertical">纵向步骤</option></select></label><label>流程主题<select id="flowTheme"><option value="jade">澄见青绿</option><option value="ocean">深海蓝</option><option value="earth">大地棕</option></select></label><small>流程图包含文字节点；快速模式不调用 API，深度模式只调用文本模型。</small></div><div class="visual-options hidden" id="chartOptions"><label>图表主题<select id="chartTheme"><option value="jade">澄见青绿</option><option value="ocean">深海蓝</option><option value="earth">大地棕</option></select></label><small>单位自动显示；填写数据表“系列”后自动生成图例与多系列对比。</small></div><div class="visual-options hidden" id="imageOptions"><label>版式<select id="imageSize"><option value="landscape">横版报告插图</option><option value="square">方版信息插图</option></select></label><label>风格<select id="imageStyle"><option value="report">报告图形</option><option value="scene">业务场景插画</option></select></label><small>章节配图为可选能力，不替代流程图或统计图。</small></div>`);
    $("#imageOptions small").textContent = "图片生成用于报告插图，不替代流程图或统计图。";
    const tabs = quick.querySelector(".ai-mode-tabs"); tabs.innerHTML = '<button class="ai-mode active" data-mode="text">文本</button><button class="ai-mode" data-mode="table">表格</button><button class="ai-mode" data-mode="visual">流程与图表</button>';
    quick.querySelector(".ai-mode-hint").textContent = "文本生成、表格套用与流程/统计图/图片生成分开操作，生成结果均需确认后插入。";
    const textOptions = document.createElement("div"); textOptions.className = "visual-options"; textOptions.id = "textOptions"; textOptions.innerHTML = `<label>生成方式<select id="textMode"><option value="quick">快速 · 模板生成</option><option value="deep">深度 · 调用文本模型</option></select></label><small id="textModeHint">快速 / 深度适用于文本和流程图。</small>`; tabs.insertAdjacentElement("afterend", textOptions);
    const visualPicker = document.createElement("div"); visualPicker.className = "visual-options hidden"; visualPicker.id = "visualPicker"; visualPicker.innerHTML = `<label>功能类型<select id="visualType"><option value="flow">流程图</option><option value="chart">统计图</option><option value="image">图片生成</option></select></label><small>流程图表达带文字的步骤逻辑；统计图仅使用数值；图片生成用于按提示创建图片。</small>`; textOptions.insertAdjacentElement("afterend", visualPicker);
    $("#textMode").onchange = event => { const deep = event.target.value === "deep"; $("#textModeHint").textContent = deep ? "深度生成会调用已配置的文本模型，结果仍需人工确认。" : "快速模式只依据当前填写资料与固定模板生成，不调用外部 API。"; if (mode === "visual") syncVisualAction(); else setMode("text", originalSend); };
    $("#visualType").onchange = syncVisualAction;
    quick.querySelectorAll(".ai-mode").forEach(button => button.onclick = () => setMode(button.dataset.mode, originalSend));
    setMode(mode, originalSend); renderAssets(); wireExport();
  }
  let installTimer; const scheduleInstall = () => { clearTimeout(installTimer); installTimer = setTimeout(install, 120); }; new MutationObserver(scheduleInstall).observe($("#app"), { childList: true, subtree: true }); window.addEventListener("load", () => setTimeout(install, 50));
})();
