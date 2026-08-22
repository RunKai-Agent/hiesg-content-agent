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
  const toast = text => { const n = document.createElement("div"); n.className = "toast"; n.textContent = text; document.body.append(n); setTimeout(() => n.remove(), 2600); };
  const getItem = () => window.CHENGJIAN_ITEMS?.find(item => String(item.id) === $(".tree-item.active")?.dataset.id);
  const current = () => ({ reportId: Number($("#reportSelect")?.value), item: getItem() });
  const assetCard = asset => `<article class="asset-candidate" data-asset="${asset.id}"><img src="${asset.dataUrl}" alt="候选${asset.assetType === "chart" ? "图表" : "配图"}"><div class="asset-copy"><b>${asset.assetType === "chart" ? "数据图表候选" : "视觉配图候选"}</b><span>等待你确认插入当前报告项</span></div><div class="asset-actions"><button class="btn primary" data-adopt>确认插入</button><button class="btn reject" data-reject>拒绝</button></div></article>`;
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
      box.innerHTML = `<div class="card-head">已确认视觉内容 <span class="chip">${accepted.length} 项</span></div><div class="asset-gallery">${accepted.map(asset => `<figure><img src="${asset.data_url}" alt="已确认视觉内容"><figcaption>${asset.asset_type === "chart" ? "数据图表" : "视觉配图"}</figcaption></figure>`).join("")}</div>`;
      anchor.insertAdjacentElement("afterend", box);
    }).catch(() => {});
  }
  async function generate(kind) {
    const { reportId, item } = current(); if (!reportId || !item) return toast("请先选择一个披露项");
    const prompt = $("#prompt"); const instruction = prompt?.value.trim() || "";
    const rows = [...document.querySelectorAll("#tableRows tr")].map(row => Object.fromEntries([...row.querySelectorAll("input")].map(input => [input.dataset.column, input.value.trim()])));
    try {
      const url = kind === "image" ? "/api/filing/generate-image" : "/api/filing/generate-chart";
      const result = await api(url, { reportId, itemId: item.id, itemTitle: item.item, guidance: item.guidance, pageIndex: item.pageIndex, l1: item.l1, l2: item.l2, instruction, rows });
      if (prompt) prompt.value = "";
      const chat = $("#chat"); chat.insertAdjacentHTML("beforeend", assetCard(result.asset));
      const node = chat.lastElementChild;
      node.querySelector("[data-adopt]").onclick = async () => {
        try { await api(`/api/filing/reports/${reportId}/items/${encodeURIComponent(item.id)}/assets/${result.asset.id}/adopt`, {}); node.remove(); renderAssets(); toast("已确认插入当前报告项"); } catch (e) { toast(e.message); }
      };
      node.querySelector("[data-reject]").onclick = async () => {
        try { await api(`/api/filing/reports/${reportId}/items/${encodeURIComponent(item.id)}/assets/${result.asset.id}/reject`, {}); node.remove(); toast("已拒绝该候选内容"); } catch (e) { toast(e.message); }
      };
      chat.scrollTop = chat.scrollHeight;
    } catch (e) { toast(e.message); }
  }
  function setMode(next, originalSend) {
    mode = next;
    document.querySelectorAll(".ai-mode").forEach(button => button.classList.toggle("active", button.dataset.mode === next));
    const prompt = $("#prompt"), send = $("#send");
    if (!prompt || !send) return;
    if (next === "text") { prompt.placeholder = "补充说明或告诉 AI 如何处理…"; send.textContent = "生成候选稿"; send.onclick = originalSend; }
    if (next === "chart") { prompt.placeholder = "图表将严格依据本项数据表中的数值绘制；可填写图表说明。"; send.textContent = "生成数据图表"; send.onclick = () => generate("chart"); }
    if (next === "image") { prompt.placeholder = "例如：绿色制造、水资源管理，商务简洁的信息图风格…"; send.textContent = "生成视觉配图"; send.onclick = () => generate("image"); }
  }
  function install() {
    const quick = $(".quick"), send = $("#send"); if (!quick || !send || quick.dataset.modes) return;
    quick.dataset.modes = "1"; const originalSend = send.onclick;
    quick.innerHTML = `<div class="ai-mode-tabs"><button class="ai-mode active" data-mode="text">文本候选稿</button><button class="ai-mode" data-mode="chart">数据图表</button><button class="ai-mode" data-mode="image">视觉配图</button></div><p class="ai-mode-hint">文本依据资料与模板生成；图表只使用数据表数值；配图为无文字的章节视觉插图，均需确认后插入。</p>`;
    quick.querySelectorAll(".ai-mode").forEach(button => button.onclick = () => setMode(button.dataset.mode, originalSend));
    setMode(mode, originalSend); renderAssets();
  }
  new MutationObserver(() => install()).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("load", () => setTimeout(install, 50));
})();
