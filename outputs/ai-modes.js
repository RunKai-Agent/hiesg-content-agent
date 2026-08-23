(() => {
  let mode = "text";
  const $ = (s, r = document) => r.querySelector(s);
  const api = async (url, body) => {
    const token = localStorage.getItem("chengjian_token") || "";
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!r.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const request = async (url, method = "GET", body) => {
    const token = localStorage.getItem("chengjian_token") || "";
    const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await r.json().catch(() => ({ ok: false, error: "服务返回无效数据" }));
    if (!r.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  };
  const escape = value => String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
  const toast = (text, type = "info") => { const n = document.createElement("div"); n.className = `toast ${type}`; n.textContent = text; document.body.append(n); const timer = setTimeout(() => n.remove(), type === "error" ? 6000 : type === "success" ? 3000 : 2600); n.onclick = () => { clearTimeout(timer); n.remove(); }; };
  const getItem = () => window.CHENGJIAN_ITEMS?.find(item => String(item.id) === $(".tree-item.active")?.dataset.id);
  const current = () => ({ reportId: $("#reportSelect")?.value, item: getItem() });
  const assetCard = asset => `<article class="asset-candidate" data-asset="${asset.id}"><img src="${asset.dataUrl}" alt="候选${asset.assetType === "chart" ? "图表" : "配图"}"><div class="asset-copy"><b>${asset.assetType === "chart" ? "数据图表候选" : "视觉配图候选"}</b><span class="source-badge">${asset.sourceType === "system" ? "系统生成" : "AI 生成"}${asset.model ? ` · ${asset.model}` : ""}</span><span>等待你确认插入当前报告项</span></div><div class="asset-actions"><button class="btn primary" data-adopt>确认插入</button><button class="btn reject" data-reject>拒绝</button></div></article>`;
  function renderAssets() {
    const { reportId, item } = current(); if (!reportId || !item) return;
    const token = localStorage.getItem("chengjian_token") || "";
    fetch(`/api/filing/reports/${reportId}/items/${encodeURIComponent(item.id)}/assets`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).then(data => {
      if (!data.ok) return;
      document.querySelectorAll(".confirmed-assets").forEach(n => n.remove());
      const accepted = data.data.filter(asset => asset.status === "adopted");
      if (!accepted.length) return;
      const anchor = $(".main .card");
      if (!anchor) return;
      const box = document.createElement("section"); box.className = "card confirmed-assets";
      box.innerHTML = `<div class="card-head">已确认视觉内容 <span class="chip">${accepted.length} 项</span></div><div class="asset-gallery">${accepted.map(asset => `<figure><img src="${asset.data_url}" alt="已确认视觉内容"><figcaption>${asset.asset_type === "chart" ? "数据图表" : "视觉配图"} · ${asset.source_type === "system" ? "系统生成" : "AI 生成"}${asset.model ? ` · ${asset.model}` : ""}</figcaption></figure>`).join("")}</div>`;
      anchor.insertAdjacentElement("afterend", box);
    }).catch(() => {});
  }
  async function reportDocument() {
    const reportId = $("#reportSelect")?.value; const token = localStorage.getItem("chengjian_token") || "";
    const filing = await fetch(`/api/filing/?reportId=${reportId}`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
    if (!filing.ok) throw new Error(filing.error || "无法读取报告");
    const blocks = await Promise.all(filing.data.filter(row => row.content?.trim()).map(async row => {
      const assets = await fetch(`/api/filing/reports/${reportId}/items/${encodeURIComponent(row.item_id)}/assets`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => ({ data: [] }));
      const images = (assets.data || []).filter(asset => asset.status === "adopted").map(asset => `<figure><img src="${asset.data_url}" alt="${asset.asset_type === "chart" ? "数据图表" : "视觉配图"}"><figcaption>${asset.asset_type === "chart" ? "数据图表" : "视觉配图"}</figcaption></figure>`).join("");
      return `<h2>${row.l1} · ${row.l2}</h2><h3>${row.item_title}</h3><p>${String(row.content).replace(/[&<>]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;" })[c])}</p>${images}`;
    }));
    return `<!doctype html><html><head><meta charset="utf-8"><title>${filing.report.name}</title><style>body{font-family:"PingFang SC",Arial,sans-serif;color:#17332f;max-width:820px;margin:48px auto;line-height:1.8}h1{font-size:28px;border-bottom:2px solid #126b63;padding-bottom:14px}h2{font-size:20px;margin-top:34px;color:#126b63}h3{font-size:16px;margin-top:22px}p{white-space:pre-wrap}figure{margin:18px 0}img{max-width:100%;max-height:520px;border:1px solid #d9e7e1;border-radius:8px}figcaption{font-size:12px;color:#6e817c}</style></head><body><h1>${filing.report.name}</h1><p>企业：${filing.report.company_name || "未填写"}　年度：${filing.report.report_year || "2026"}　期间：${filing.report.report_period || ""}</p>${blocks.join("") || "<p>尚未填写正文。</p>"}</body></html>`;
  }
  function wireExport() {
    const preview = $("#preview"), print = $("#printPdf"); if (!preview || preview.dataset.assets) return;
    [preview, print].forEach(node => node.dataset.assets = "1");
    preview.onclick = async () => { try { window.chengjianShowReportPreview(await reportDocument()); } catch (e) { toast(e.message, "error"); } };
    print.onclick = async () => { try { window.chengjianShowReportPreview(await reportDocument(), true); } catch (e) { toast(e.message, "error"); } };
  }
  async function generate(kind) {
    const { reportId, item } = current(); if (!reportId || !item) return toast("请先选择一个披露项");
    const requestContext = { reportId: String(reportId), itemId: String(item.id) };
    const prompt = $("#prompt"); const instruction = prompt?.value.trim() || "";
    const rows = [...document.querySelectorAll("#tableRows tr")].map(row => Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.dataset.column, input.value.trim()])));
    const send = $("#send"); try { if (send) { send.disabled = true; send.textContent = "生成中…"; }
      const url = kind === "image" ? "/api/filing/generate-image" : "/api/filing/generate-chart";
      const result = await api(url, { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, instruction, rows, chartTheme: $("#chartTheme")?.value, imageSize: $("#imageSize")?.value, imageStyle: $("#imageStyle")?.value });
      const latest = current();
      if (String(latest.reportId) !== requestContext.reportId || String(latest.item?.id) !== requestContext.itemId || String(result.asset?.reportId) !== requestContext.reportId || String(result.asset?.itemId) !== requestContext.itemId) return toast("生成已完成，但当前已切换报告或披露项；候选内容不会显示在错误位置。", "info");
      if (prompt) prompt.value = "";
      const chat = $("#chat"); chat.insertAdjacentHTML("beforeend", assetCard(result.asset));
      const node = chat.lastElementChild;
      node.querySelector("[data-adopt]").onclick = async () => {
        try { await api(`/api/filing/reports/${requestContext.reportId}/items/${encodeURIComponent(requestContext.itemId)}/assets/${result.asset.id}/adopt`, {}); node.remove(); renderAssets(); toast("已确认插入当前报告项"); } catch (e) { toast(e.message); }
      };
      node.querySelector("[data-reject]").onclick = async () => {
        try { await api(`/api/filing/reports/${requestContext.reportId}/items/${encodeURIComponent(requestContext.itemId)}/assets/${result.asset.id}/reject`, {}); node.remove(); toast("已拒绝该候选内容"); } catch (e) { toast(e.message); }
      };
      chat.scrollTop = chat.scrollHeight;
    } catch (e) { toast(e.message, "error"); } finally { if (send) { send.disabled = false; send.textContent = kind === "image" ? "生成视觉配图" : "生成数据图表"; } }
  }
  function setMode(next, originalSend) {
    mode = next;
    document.querySelectorAll(".ai-mode").forEach(button => button.classList.toggle("active", button.dataset.mode === next));
    const prompt = $("#prompt"), send = $("#send");
    if (!prompt || !send) return;
    $("#textOptions")?.classList.toggle("hidden", next !== "text"); $("#chartOptions")?.classList.toggle("hidden", next !== "chart"); $("#imageOptions")?.classList.toggle("hidden", next !== "image");
    if (next === "text") { const textMode = $("#textMode")?.value || "quick"; prompt.placeholder = textMode === "quick" ? "可补充本项资料；快速模式不会调用外部模型…" : "补充说明或告诉 AI 如何深度处理…"; send.textContent = textMode === "quick" ? "模板快速生成" : "深度生成候选稿"; send.onclick = originalSend; }
    if (next === "chart") { prompt.placeholder = "图表将严格依据本项数据表中的数值绘制；填写“系列”可生成带图例的对比图。"; send.textContent = "生成数据图表"; send.onclick = () => generate("chart"); }
    if (next === "image") { prompt.placeholder = "例如：绿色制造、水资源管理，商务简洁的信息图风格…"; send.textContent = "生成视觉配图"; send.onclick = () => generate("image"); }
  }
  async function openCompilation() {
    const reportId = $("#reportSelect")?.value; if (!reportId) return toast("请先选择报告");
    try {
      const result = await request(`/api/filing/reports/${reportId}/compilation`);
      const mask = document.createElement("div"); mask.className = "report-preview-mask compilation-mask";
      mask.innerHTML = `<section class="report-preview compilation-dialog" role="dialog" aria-modal="true"><header><div><b>报告编制说明</b><span>17 项前置资料，不计入 192 个披露项</span></div><div><button class="btn" data-save>保存</button><button class="btn" data-close>关闭</button></div></header><div class="compilation-fields">${result.data.map(field => `<label><b>${escape(field.label)}</b><textarea data-key="${escape(field.key)}" placeholder="${escape(field.placeholder)}">${escape(field.content)}</textarea></label>`).join("")}</div></section>`;
      document.body.append(mask);
      const close = () => mask.remove(); mask.onclick = event => { if (event.target === mask) close(); }; $("[data-close]", mask).onclick = close;
      $("[data-save]", mask).onclick = async () => { const button = $("[data-save]", mask); button.disabled = true; try { const fields = [...mask.querySelectorAll("textarea")].map(node => ({ key: node.dataset.key, content: node.value.trim() })); await request(`/api/filing/reports/${reportId}/compilation`, "PUT", { fields }); toast("报告编制说明已保存", "success"); close(); } catch (e) { button.disabled = false; toast(e.message, "error"); } };
    } catch (e) { toast(e.message, "error"); }
  }
  function install() {
    const quick = $(".quick"), send = $("#send"); if (!quick || !send || quick.dataset.modes) return;
    quick.dataset.modes = "1"; const originalSend = send.onclick; const templateTag = $(".template-tag"); if (templateTag) templateTag.textContent = `澄见 ESG 2026 通用填报模板 ${window.CHENGJIAN_TEMPLATE_VERSION || "v0.2"}`;
    if (!$("#compilationStyles")) { const style = document.createElement("style"); style.id = "compilationStyles"; style.textContent = `.compilation-button{width:100%;margin-top:10px}.compilation-dialog{width:min(760px,94vw);max-height:88vh}.compilation-fields{overflow:auto;padding:18px 24px 24px}.compilation-fields label{display:block;margin:0 0 14px;color:#31544d;font-size:13px}.compilation-fields b{display:block;margin-bottom:6px}.compilation-fields textarea{width:100%;min-height:92px;box-sizing:border-box;padding:10px;border:1px solid #d5e5df;border-radius:8px;resize:vertical;font:13px/1.6 inherit}`; document.head.append(style); }
    const reportCard = $(".report-card"); if (reportCard && !$("#compilationButton")) { const button = document.createElement("button"); button.className = "btn compilation-button"; button.id = "compilationButton"; button.textContent = "报告编制说明 · 17 项"; button.onclick = openCompilation; reportCard.insertAdjacentElement("beforeend", button); }
    quick.insertAdjacentHTML("afterbegin", `<style>.table-note{margin:10px 0 0;color:#4a5d58;font-size:11px}.source-badge{display:inline-flex;align-items:center;width:max-content;margin:5px 0;padding:2px 7px;border-radius:999px;background:#edf4f1;color:#40655d;font-size:10px;line-height:1.5}.asset-copy{display:flex;flex-direction:column;gap:2px}.visual-options{display:flex;gap:8px;align-items:end;margin:0 0 9px;padding:9px;border:1px solid #e3eae8;border-radius:9px;background:#f8fbfa}.visual-options.hidden{display:none}.visual-options label{display:flex;flex:1;flex-direction:column;gap:3px;color:#4a5d58;font-size:10px}.visual-options select{padding:5px 6px;font-size:11px}.visual-options small{color:#4a5d58;font-size:10px;line-height:1.5}</style><div class="ai-mode-tabs"><button class="ai-mode active" data-mode="text">文本候选稿</button><button class="ai-mode" data-mode="chart">数据图表</button><button class="ai-mode" data-mode="image">视觉配图</button></div><p class="ai-mode-hint">文本依据资料与模板生成；图表只使用数据表数值；配图为无文字的章节视觉插图，均需确认后插入。</p><div class="visual-options hidden" id="chartOptions"><label>图表主题<select id="chartTheme"><option value="jade">澄见青绿</option><option value="ocean">深海蓝</option><option value="earth">大地棕</option></select></label><small>单位自动显示；填写数据表“系列”后自动生成图例与多系列对比。</small></div><div class="visual-options hidden" id="imageOptions"><label>版式<select id="imageSize"><option value="landscape">横版报告插图</option><option value="square">方版信息插图</option></select></label><label>风格<select id="imageStyle"><option value="report">报告图形</option><option value="process">流程信息图</option><option value="scene">业务场景插画</option></select></label></div>`);
    const textOptions = document.createElement("div"); textOptions.className = "visual-options"; textOptions.id = "textOptions"; textOptions.innerHTML = `<label>文本生成方式<select id="textMode"><option value="quick">快速模式 · 模板生成</option><option value="deep">深度生成 · 调用文本模型</option></select></label><small id="textModeHint">快速模式只依据当前填写资料与固定模板生成，不调用外部 API。</small>`; quick.querySelector(".ai-mode-tabs").insertAdjacentElement("afterend", textOptions);
    $("#textMode").onchange = event => { const deep = event.target.value === "deep"; $("#textModeHint").textContent = deep ? "深度生成会调用已配置的文本模型，生成结果仍需人工确认后写入。" : "快速模式只依据当前填写资料与固定模板生成，不调用外部 API。"; setMode("text", originalSend); };
    quick.querySelectorAll(".ai-mode").forEach(button => button.onclick = () => setMode(button.dataset.mode, originalSend));
    setMode(mode, originalSend); renderAssets(); wireExport();
  }
  let installTimer; const scheduleInstall = () => { clearTimeout(installTimer); installTimer = setTimeout(install, 120); }; new MutationObserver(scheduleInstall).observe($("#app"), { childList: true, subtree: true });
  window.addEventListener("load", () => setTimeout(install, 50));
})();
