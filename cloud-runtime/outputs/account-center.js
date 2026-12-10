(() => {
  const root = document.querySelector("#accountCenter");
  const token = sessionStorage.getItem("chengjian_staff_token") || sessionStorage.getItem("chengjian_token") || "";
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  const money = value => Number(value || 0).toFixed(4);
  const usageFee = row => {
    const p = row.pricing_snapshot || {};
    const label = p.calculation_mode === 'relay_estimate' ? '中转估算（未含未知缓存写入加价）' : p.calculation_mode === 'deepseek_flash_tariff' ? `DeepSeek${p.estimated ? '估算' : '按用量计价'} · ${p.period === 'peak' ? '高峰' : '非高峰'}` : p.rate_version ? '配置估算' : '历史原值';
    const details = p.calculation_mode === 'deepseek_flash_tariff' ? p.cache_breakdown_known ? `缓存命中 ${number(p.cached_input_tokens)} / 未命中 ${number(p.uncached_input_tokens)}` : '缓存细分缺失，按未命中估算' : '';
    return `<b>${Number(row.cost || 0).toFixed(12).replace(/\.?0+$/, '')}</b><small class="usage-fee-note" title="${esc((p.estimate_reasons || []).join('；'))}">${esc(p.currency || '历史未标注币种')} · ${esc(label)}${details ? `<br>${esc(details)}` : ''}</small>`;
  };
  const number = value => Number(value || 0).toLocaleString("zh-CN");
  const percent = (used, total) => total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const applyBrandIdentity = () => {
    root.querySelectorAll(".account-brand").forEach(node => {
      if (node.dataset.cjBrandIdentity === "1") return;
      node.dataset.cjBrandIdentity = "1";
      node.setAttribute("aria-label", "金言玉策 ESG");
      node.innerHTML = '<img class="brand-logo" src="/brand-logo.png" alt="金言玉策 ESG">';
    });
    document.title = "金言玉策 ESG · 账号与用量";
  };
  new MutationObserver(applyBrandIdentity).observe(root, { childList: true, subtree: true });
  const api = async () => {
    const response = await fetch("/api/account/overview", { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw new Error(body.error || "账号信息暂时无法读取");
    return body.data;
  };
  const renderError = message => {
    root.innerHTML = `<section class="account-error"><div class="account-brand"><i class="mark"></i><b>金言玉策 ESG</b></div><h1>账号中心暂时不可用</h1><p>${esc(message)}</p><a class="account-button primary" href="/">返回正式填报</a></section>`;
  };
  const render = data => {
    const account = data.account || {};
    if (account.role === "staff") {
      const clients = Array.isArray(data.clients) ? data.clients : [];
      root.innerHTML = `<div class="account-wrap"><header class="account-header"><div class="account-brand"><i class="mark"></i><div><b>金言玉策 ESG</b><small>员工工作台</small></div></div><nav><a href="/">返回填报</a><button type="button" id="logoutAccount">退出</button></nav></header><section class="account-hero"><div><span class="account-eyebrow">ALL CLIENTS</span><h1>全部客户</h1><p>${esc(account.username)} · 员工账号（共享全部客户工作区）</p></div><span class="account-status">${clients.length} 个客户</span></section><section class="account-panel"><div class="panel-head"><h2>共享客户工作区</h2><p>所有员工均可查看并进入以下任意客户工作区办理报告。</p></div><div class="table-wrap"><table><thead><tr><th>企业 / 账号</th><th>项目</th><th>状态</th><th>操作</th></tr></thead><tbody>${clients.map(client => `<tr><td><b>${esc(client.company_name || client.username)}</b>${client.company_name && client.company_name !== client.username ? `<br><small style="color:#616d68">${esc(client.username)}</small>` : ""}</td><td>${esc(client.order_label || "—")}</td><td>${client.account_status === "active" ? "正常" : "已停用"}</td><td>${client.account_status === "active" ? `<button type="button" data-client-id="${esc(client.id)}">进入工作区</button>` : "—"}</td></tr>`).join("") || '<tr><td colspan="4" class="empty">暂无客户</td></tr>'}</tbody></table></div></section></div>`;
      applyBrandIdentity();
      root.querySelectorAll("[data-client-id]").forEach(button => button.onclick = () => { sessionStorage.setItem("chengjian_active_client_id", button.dataset.clientId); window.location.href = "/"; });
      root.querySelector("#logoutAccount").onclick = () => { ["chengjian_token", "chengjian_staff_token", "chengjian_active_client_id"].forEach(key => sessionStorage.removeItem(key)); window.location.href = "/"; };
      return;
    }
    const tokenBudget = Number(account.token_budget || 0);
    const usedTokens = Number(account.used_tokens || 0);
    const billingLimit = Number(account.billing_limit || 0);
    const totalCost = Number(account.total_cost || 0);
    const tokenPercent = percent(usedTokens, tokenBudget);
    const billingPercent = account.billing_enabled ? percent(totalCost, billingLimit) : 0;
    const isOwner = account.role === "owner";
    const rows = (data.recentUsage || []).map(row => `<tr><td>${esc(row.task_type || "模型调用")}</td><td>${esc(row.model || "—")}</td><td>${number((Number(row.input_tokens) || 0) + (Number(row.output_tokens) || 0))}</td><td>${usageFee(row)}</td><td>${esc(row.created_at ? new Date(row.created_at).toLocaleString("zh-CN") : "—")}</td></tr>`).join("");
    root.innerHTML = `<div class="account-wrap"><header class="account-header"><div class="account-brand"><i class="mark"></i><div><b>金言玉策 ESG</b><small>账号与用量中心</small></div></div><nav><a href="/">返回正式填报</a>${isOwner ? '<a href="/ops">总账号管理</a>' : ""}<button type="button" id="logoutAccount">退出</button></nav></header><section class="account-hero"><div><span class="account-eyebrow">ACCOUNT CENTER</span><h1>账号与用量</h1><p>${esc(account.username)} · ${isOwner ? "总管理员" : "员工订单账号"}${account.order_label ? ` · ${esc(account.order_label)}` : ""}</p></div><span class="account-status">${account.account_status === "active" ? "账号正常" : "账号已停用"}</span></section><section class="account-grid"><article><span>令牌墙</span><strong>${tokenBudget ? number(usedTokens) : "—"}</strong><small>${tokenBudget ? `已使用 / ${number(tokenBudget)} tokens` : "未设置令牌上限"}</small><div class="usage-track"><i style="width:${tokenPercent}%"></i></div></article><article><span>累计费用（含估算，${esc(data.costCurrency || '部署计价单位')}）</span><strong>${money(totalCost)}</strong><small>${account.billing_enabled && billingLimit ? `已使用 / ${money(billingLimit)}` : "计费墙未启用"}</small><div class="usage-track billing"><i style="width:${billingPercent}%"></i></div></article><article><span>当前报告</span><strong>${number(account.report_count)}</strong><small>未归档报告</small></article><article><span>模型调用</span><strong>${number(account.total_requests)}</strong><small>已记录调用次数</small></article></section><section class="account-panel"><div class="panel-head"><div><span class="account-eyebrow">USAGE LOG</span><h2>最近调用记录</h2></div><p>中转按总输入/输出估算，未知缓存写入加价未计入；DeepSeek按缓存用量和峰谷规则计价。历史金额沿用原值，未做币种换算，记录不等同供应商账单。账号用量由系统自动累计，达到令牌墙或计费墙后将暂停模型生成。</p></div><div class="table-wrap"><table><thead><tr><th>任务</th><th>模型</th><th>令牌</th><th>费用与计价依据</th><th>时间</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="empty">暂未产生模型调用记录</td></tr>'}</tbody></table></div></section></div>`;
    applyBrandIdentity();
    document.querySelector("#logoutAccount").onclick = () => { ["chengjian_token", "chengjian_staff_token", "chengjian_active_client_id"].forEach(key => sessionStorage.removeItem(key)); window.location.href = "/"; };
  };
  if (!token) renderError("请先登录正式填报账号。");
  else api().then(render).catch(error => renderError(error.message));
})();
