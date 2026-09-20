(() => {
  const mount = () => {
    const app = document.querySelector("#app");
    const gateway = app?.querySelector(".mode-gateway-card");
    if (!gateway || gateway.querySelector("[data-model-diagnostic]")) return;
    const token = sessionStorage.getItem("chengjian_token") || "";
    if (!token) return;
    const card = document.createElement("section");
    card.className = "model-runtime-diagnostic";
    card.dataset.modelDiagnostic = "1";
    card.innerHTML = '<div><span>模型连接状态</span><b data-model-status>正在检查…</b></div><button type="button" data-model-test>测试真实 API</button><p>这里只发起一次最小连接测试，不生成报告内容。</p><small data-model-detail></small>';
    gateway.querySelector(".mode-options")?.after(card);
    const status = card.querySelector("[data-model-status]");
    const detail = card.querySelector("[data-model-detail]");
    const button = card.querySelector("[data-model-test]");
    const request = async (url, options = {}) => {
      const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options.headers || {}) } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new Error(body.error || "模型诊断失败");
      return body.data || {};
    };
    const render = data => {
      const draft = data.tasks?.draft || {};
      status.textContent = data.textModelConfigured ? `已加载 ${draft.model || "文本模型"} · ${draft.reasoningEffort || "low"} 推理` : "模型配置未完整加载";
      card.classList.toggle("is-ready", Boolean(data.textModelConfigured));
      card.classList.toggle("is-error", !data.textModelConfigured);
    };
    const refresh = async () => {
      try { render(await request("/api/filing/model-status")); }
      catch (error) { status.textContent = "无法读取模型状态"; detail.textContent = error.message; card.classList.add("is-error"); }
    };
    button.onclick = async () => {
      button.disabled = true; card.classList.remove("is-ready", "is-error"); card.classList.add("is-testing"); status.textContent = "正在调用真实 API…"; detail.textContent = "";
      try { const data = await request("/api/filing/model-test", { method: "POST", body: JSON.stringify({ task: "draft" }) }); render(data); detail.textContent = `真实调用成功，耗时 ${data.elapsedMs || 0} ms。`; }
      catch (error) { status.textContent = "真实 API 调用失败"; detail.textContent = error.message; card.classList.add("is-error"); }
      finally { card.classList.remove("is-testing"); button.disabled = false; }
    };
    refresh();
  };
  const start = () => { mount(); const app = document.querySelector("#app"); if (app && window.MutationObserver) new MutationObserver(mount).observe(app, { childList: true, subtree: true }); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true }); else start();
})();
