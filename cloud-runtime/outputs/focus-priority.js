(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const escape = value => String(value ?? "").replace(/[&<>\"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  const reportId = () => $("#reportSelect")?.value || "";
  const token = () => sessionStorage.getItem("chengjian_token") || "";
  const state = { data: null, selected: new Set(), status: "", note: "", saving: false };

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(token() ? { Authorization: `Bearer ${token()}` } : {}), ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw new Error(payload.error || `请求失败（HTTP ${response.status}）`);
    return payload;
  }

  function itemLabel(item) {
    const dimensions = item?.dimensions || {};
    const labels = [
      ["监管", dimensions.regulatory],
      ["重要性", dimensions.materiality],
      ["数据", dimensions.data_risk],
      ["缺口", dimensions.gap],
    ].filter(([, value]) => value !== undefined && value !== null).map(([label, value]) => `${label} ${value}`);
    return labels.join(" · ");
  }

  function card(item, checked) {
    const reasons = Array.isArray(item.reasons) ? item.reasons : [];
    const standards = Array.isArray(item.standards) ? item.standards : [];
    const metrics = Array.isArray(item.metrics) ? item.metrics : [];
    const standardNames = standards.map(value => typeof value === "object" ? (value.name || value.id || "") : value).filter(Boolean);
    const metricNames = metrics.map(value => typeof value === "object" ? (value.name || value.code || "") : value).filter(Boolean);
    return `<label class="fp-item ${checked ? "selected" : ""}"><input type="checkbox" data-focus-id="${escape(item.item_id)}" ${checked ? "checked" : ""}><span class="fp-rank">${escape(item.rank)}</span><span class="fp-item-main"><b>${escape(item.item_title)}</b><small>${escape(item.l1 || "")} · ${escape(item.l2 || "")}</small><small class="fp-reasons">${escape(reasons.slice(0, 2).join("；") || "按当前规则进入候选队列")}</small><small class="fp-meta">${escape(itemLabel(item))}</small>${standardNames.length ? `<small class="fp-ref">标准：${escape(standardNames.slice(0, 3).join("、"))}</small>` : ""}${metricNames.length ? `<small class="fp-ref">指标：${escape(metricNames.slice(0, 3).join("、"))}</small>` : ""}</span><span class="fp-score"><b>${escape(item.score)}</b><small>${escape(item.risk_level || "关注")}</small></span><span class="fp-action">${escape(item.next_action || "进入核实")}</span></label>`;
  }

  function qualityBanner(data) {
    const summary = data?.quality?.summary;
    if (!summary) return `<div class="fp-quality fp-quality-pending"><b>深度质量评分尚未读取</b><span>生成深度候选稿后，这里显示五维评分和关键错误。</span></div>`;
    const generated = Number(summary.generated_count || 0);
    const selected = Number(summary.selected_count || 0);
    const passed = Number(summary.passed_count || 0);
    const blocked = Number(summary.critical_blocked_count || 0);
    const target = Number(summary.target_pass_count || Math.ceil(selected * 0.9));
    const stateClass = summary.target_met ? "fp-quality-pass" : "fp-quality-pending";
    return `<div class="fp-quality ${stateClass}"><b>深度质量：已评分 ${generated}/${selected} 项 · ${passed} 项达到 80 分</b><span>${summary.target_met ? `已达到目标（至少 ${target} 项通过，关键错误 0）` : `当前目标：至少 ${target} 项达到 80 分且关键错误为 0；当前关键错误 ${blocked} 项，未生成 ${Math.max(0, selected - generated)} 项。`}</span></div>`;
  }

  function render() {
    const overlay = $("#focusPriorityOverlay");
    if (!overlay || !state.data) return;
    const data = state.data;
    const focus = Array.isArray(data.focus_items) ? data.focus_items : [];
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    const visible = [...new Map([...focus, ...candidates].map(item => [String(item.item_id), item])).values()];
    const selectedCount = state.selected.size;
    const focusIds = new Set(focus.map(item => String(item.item_id)));
    const mainItems = visible.filter(item => focusIds.has(String(item.item_id))).sort((a, b) => Number(a.rank) - Number(b.rank));
    const alternates = visible.filter(item => !focusIds.has(String(item.item_id))).sort((a, b) => Number(a.rank) - Number(b.rank));
    overlay.innerHTML = `<section class="fp-dialog" role="dialog" aria-modal="true" aria-labelledby="fpTitle"><header class="fp-header"><div><span class="fp-eyebrow">PRIORITY WORKLIST · ${escape(data.selection_mode === "manual" ? "已保存版本" : "动态排序")}</span><h2 id="fpTitle">重点 20 项</h2><p>按监管覆盖、重要性信号、数据风险和当前缺口排序；这是深度生成与人工复核的入口，不是法规适用性结论。</p></div><button type="button" class="btn" data-fp-close aria-label="关闭重点事项">关闭</button></header><div class="fp-summary"><div><b>${escape(focus.length)}</b><span>当前重点项</span></div><div><b>${escape(data.total_candidates || 0)}</b><span>候选事项</span></div><div><b>${escape(data.selection_mode === "manual" ? "人工版" : "自动版")}</b><span>${escape(data.selection_version ? `版本 ${data.selection_version.id}` : "尚未人工调整")}</span></div><div><b>${escape(selectedCount)}</b><span>本次准备保存</span></div></div><div class="fp-legend"><span>分数越高越优先处理</span><span>四维：监管 · 重要性 · 数据风险 · 缺口</span><span>绿色勾选项将写入新版本</span></div>${qualityBanner(data)}<div class="fp-list" data-fp-list>${mainItems.map(item => card(item, state.selected.has(String(item.item_id)))).join("") || `<div class="fp-empty">当前报告还没有可排序事项，请先打开报告并完成模板初始化。</div>`}</div>${alternates.length ? `<details class="fp-alternates"><summary>查看候选替换项（${alternates.length}）</summary><div class="fp-list">${alternates.map(item => card(item, state.selected.has(String(item.item_id)))).join("")}</div></details>` : ""}<div class="fp-note"><label for="fpNote">版本说明（可选）</label><textarea id="fpNote" maxlength="1000" placeholder="例如：将供应链安全替换为数据安全，原因是本期业务风险评估变化。">${escape(state.note || data.selection_version?.note || "")}</textarea><span data-fp-status role="status">${escape(state.status || `当前选择 ${selectedCount} 项，最多保存 20 项。`)}</span></div><footer class="fp-footer"><button type="button" class="btn" data-fp-close>返回填报</button><button type="button" class="btn primary" data-fp-save ${state.saving || selectedCount < 1 || selectedCount > 20 ? "disabled" : ""}>${state.saving ? "正在保存…" : `保存重点清单（${selectedCount}）`}</button></footer></section>`;
  }

  async function open() {
    const id = reportId();
    if (!id) return;
    let overlay = $("#focusPriorityOverlay");
    if (!overlay) { overlay = document.createElement("div"); overlay.id = "focusPriorityOverlay"; overlay.className = "focus-priority-overlay"; document.body.append(overlay); }
    state.status = "正在读取重点事项排序…";
    overlay.innerHTML = `<section class="fp-dialog fp-loading" role="dialog" aria-modal="true" aria-label="重点事项排序"><b>正在读取重点事项</b><span>汇总标准、指标、事实、证据和当前缺口…</span></section>`;
    try {
      const [result, qualityResult] = await Promise.all([
        request(`/api/filing/reports/${encodeURIComponent(id)}/focus-items?limit=20`),
        request(`/api/filing/reports/${encodeURIComponent(id)}/focus-items/quality`).catch(() => null),
      ]);
      state.data = { ...(result.data || {}), quality: qualityResult?.data || null };
      const ids = Array.isArray(state.data.selection_version?.item_ids) && state.data.selection_version.item_ids.length
        ? state.data.selection_version.item_ids
        : (state.data.focus_items || []).map(item => item.item_id);
      state.selected = new Set(ids.map(value => String(value)));
      state.note = state.data.selection_version?.note || "";
      state.status = "";
      render();
      $("[data-fp-close]", overlay)?.focus();
    } catch (error) {
      overlay.innerHTML = `<section class="fp-dialog fp-loading error" role="dialog" aria-modal="true" aria-label="重点事项排序"><b>暂时无法读取重点事项</b><span>${escape(error.message)}</span><div><button type="button" class="btn" data-fp-close>关闭</button><button type="button" class="btn primary" data-fp-retry>重试</button></div></section>`;
    }
  }

  async function save() {
    const overlay = $("#focusPriorityOverlay");
    const button = $("[data-fp-save]", overlay);
    if (!button || state.selected.size < 1 || state.selected.size > 20) return;
    state.saving = true;
    state.status = "正在保存新版本…";
    render();
    try {
      state.note = $("#fpNote", overlay)?.value || state.note;
      await request(`/api/filing/reports/${encodeURIComponent(reportId())}/focus-items/selection`, { method: "POST", body: JSON.stringify({ item_ids: [...state.selected], note: state.note }) });
      state.status = "已保存。下次打开将按此版本进入重点清单。";
      const result = await request(`/api/filing/reports/${encodeURIComponent(reportId())}/focus-items?limit=20`);
      state.data = { ...state.data, ...(result.data || {}) };
      render();
    } catch (error) { state.status = `保存失败：${error.message}`; render(); }
    finally { state.saving = false; render(); }
  }

  function mount() {
    const actions = $(".top-actions");
    if (!actions || $("#focusPriorityLauncher")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn ghost focus-priority-launcher";
    button.id = "focusPriorityLauncher";
    button.textContent = "重点20项";
    button.title = "查看并调整深度生成重点事项";
    button.onclick = open;
    actions.insertBefore(button, $("#professionalOverview") || actions.firstElementChild);
  }

  document.addEventListener("click", event => {
    if (event.target.closest("[data-fp-close]")) $("#focusPriorityOverlay")?.remove();
    if (event.target.closest("[data-fp-retry]")) open();
    if (event.target.closest("[data-fp-save]")) save();
  });
  document.addEventListener("change", event => {
    const input = event.target.closest("[data-focus-id]");
    if (!input) return;
    const id = String(input.dataset.focusId);
    if (input.checked && state.selected.size >= 20) { input.checked = false; state.status = "最多保存 20 项；请先取消一项再替换。"; render(); return; }
    if (input.checked) state.selected.add(id); else state.selected.delete(id);
    render();
  });
  document.addEventListener("input", event => {
    if (event.target.id === "fpNote") state.note = event.target.value;
  });
  window.addEventListener("load", () => setTimeout(mount, 220));
  window.addEventListener("chengjian:ready", () => setTimeout(mount, 80));
  setTimeout(mount, 400);
})();
