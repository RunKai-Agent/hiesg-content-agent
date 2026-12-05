(() => {
  const root = document.querySelector("#ops");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
  const text = value => String(value ?? "").trim() || "—";
  const applyBrandIdentity = () => {
    root.querySelectorAll(".login-mark").forEach(node => {
      if (node.dataset.cjBrandIdentity === "1") return;
      node.dataset.cjBrandIdentity = "1";
      node.setAttribute("aria-label", "金言玉策 ESG");
      node.innerHTML = '<img class="brand-logo brand-logo-login" src="/brand-logo.png" alt="金言玉策 ESG">';
    });
    document.title = "金言玉策 ESG · 团队与客户管理";
  };
  new MutationObserver(applyBrandIdentity).observe(root, { childList: true, subtree: true });
  const create = (tag, className = "", content) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  };
  const adminHeaders = (extra = {}) => ({
    ...extra,
    Authorization: `Bearer ${sessionStorage.getItem("ops_token") || ""}`,
    "x-admin-secret": sessionStorage.getItem("ops_secret") || "",
  });

  const login = () => {
    root.className = "ops-login";
    root.innerHTML = `<div class="ops-login-shell"><header class="ops-login-header"><div class="ops-login-brand"><div class="login-mark"><i class="mark"></i>金言玉策 ESG</div><div class="ops-login-brand-copy"><b>金言玉策 ESG</b><span>团队与客户管理</span></div></div><button class="ops-login-back" id="opsBack" type="button" aria-label="返回上一页"><span aria-hidden="true">←</span> 返回上一页</button></header><div class="ops-login-card"><section class="ops-login-intro" aria-labelledby="opsLoginTitle"><span class="ops-login-kicker">OPERATIONS CONSOLE</span><h1 id="opsLoginTitle">运营管理</h1><p>集中管理负责员工、客户工作区与报告使用情况。</p><div class="ops-login-hint"><span class="ops-login-hint-icon" aria-hidden="true">◇</span><span>仅授权管理员可进入，客户资料与用量按账号隔离。</span></div></section><form class="ops-login-form" id="form"><div class="ops-login-form-heading"><h2>管理员登录</h2><p>请输入运营账号及管理员密钥</p></div><label class="ops-login-field">运营账号<input name="username" autocomplete="username" required placeholder="请输入运营账号"></label><label class="ops-login-field">密码<input type="password" name="password" autocomplete="current-password" required placeholder="请输入密码"></label><label class="ops-login-field">管理员密钥<input type="password" name="secret" autocomplete="off" required placeholder="请输入管理员密钥"></label><button class="btn primary ops-login-submit" type="submit">进入运营页 <span aria-hidden="true">→</span></button></form></div></div>`;
    applyBrandIdentity();
    document.querySelector("#opsBack").onclick = () => {
      const referrer = document.referrer;
      if (referrer && new URL(referrer).origin === window.location.origin) window.history.back();
      else window.location.assign("/");
    };
    document.querySelector("#form").onsubmit = async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      try {
        const auth = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: form.get("username"), password: form.get("password") }),
        }).then(response => response.json());
        if (!auth.ok) throw new Error(auth.error || "登录失败");
        sessionStorage.setItem("ops_token", auth.token);
        sessionStorage.setItem("ops_secret", form.get("secret"));
        await dashboard();
      } catch (error) {
        window.alert(error.message || "登录失败");
      }
    };
  };

  const api = async (url, options = {}) => {
    const response = await fetch(url, { ...options, headers: adminHeaders(options.headers || {}) });
    const body = await response.json().catch(() => ({ ok: false }));
    if (!response.ok || !body.ok) throw new Error(body.error || "请求失败");
    return body.data;
  };

  const sourceText = value => {
    if (!value) return "暂无逐项来源备注";
    if (typeof value === "string") return value;
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  };

  const setReviewMessage = (form, message, type = "error") => {
    let node = form.querySelector("[data-training-review-message]");
    if (!node) {
      node = create("p", "message");
      node.dataset.trainingReviewMessage = "1";
      form.prepend(node);
    }
    node.className = `message ${type}`;
    node.textContent = message;
  };

  const renderTrainingPreflight = (host, data) => {
    host.replaceChildren();
    const ready = data?.approval_allowed === true || data?.ready === true;
    const heading = create("div", "training-preflight-head");
    heading.append(create("b", "", "训练准入"));
    heading.append(create("span", `pill ${ready ? "success" : "warning"}`, ready ? "可以提交通过" : "暂不能通过"));
    host.append(heading);
    const checks = create("div", "training-preflight-checks");
    (Array.isArray(data?.checks) ? data.checks : []).forEach(check => {
      const row = create("div", `training-preflight-check ${check.passed ? "passed" : "blocked"}`);
      row.append(create("span", "training-preflight-icon", check.passed ? "✓" : "!"));
      const copy = create("div", "");
      copy.append(create("b", "", text(check.label)));
      copy.append(create("span", "", text(check.detail, check.passed ? "已完成" : "待处理")));
      row.append(copy);
      checks.append(row);
    });
    if (checks.childElementCount) host.append(checks);
    const blockers = Array.isArray(data?.blockers) ? data.blockers : [];
    if (blockers.length) {
      const list = create("ul", "training-preflight-blockers");
      blockers.forEach(blocker => list.append(create("li", "", typeof blocker === "string" ? blocker : text(blocker.message))));
      host.append(list);
    }
    if (data?.note) host.append(create("p", "guidance", data.note));
    const approve = host.closest(".training-review-item")?.querySelector('[data-review-status="approved"]');
    if (approve) approve.disabled = !ready;
  };

  async function loadTrainingPreflight(feedbackId, host, button) {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "读取中…";
    try {
      const data = await api(`/admin/training/feedback/${encodeURIComponent(feedbackId)}/preflight`);
      renderTrainingPreflight(host, data);
      button.textContent = "重新检查训练门禁";
    } catch (error) {
      host.replaceChildren(create("p", "message", error.message || "训练门禁暂不可用。"));
      button.textContent = "重试训练门禁";
    } finally {
      button.disabled = false;
    }
  }

  async function reviewTrainingFeedback(feedbackId, reviewStatus, form) {
    const note = form.querySelector("[name=reviewNote]")?.value.trim() || "";
    const qualityScore = Number(form.querySelector("[name=qualityScore]")?.value || 0);
    if (!note) {
      setReviewMessage(form, "请填写质量复核说明，才能完成训练样本复核。", "error");
      form.querySelector("[name=reviewNote]")?.focus();
      return;
    }
    if (!Number.isInteger(qualityScore) || qualityScore < 1 || qualityScore > 5) {
      setReviewMessage(form, "质量评分必须为 1 至 5 分。", "error");
      form.querySelector("[name=qualityScore]")?.focus();
      return;
    }
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach(button => { button.disabled = true; });
    try {
      await api(`/admin/training/feedback/${encodeURIComponent(feedbackId)}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewStatus, reviewNote: note, qualityScore }),
      });
      await dashboard();
    } catch (error) {
      buttons.forEach(button => { button.disabled = false; });
      setReviewMessage(form, error.message || "训练样本复核失败。", "error");
    }
  }

  function renderTrainingFeedback(samples, loadError = "") {
    const section = create("details", "card training-review-card");
    const summary = create("summary", "training-review-summary");
    summary.append(create("span", "training-review-title", "训练样本复核"));
    summary.append(create("span", "pill", `${Array.isArray(samples) ? samples.length : 0} 条待复核`));
    const toggleLabel = create("span", "training-review-toggle", "展开");
    summary.append(toggleLabel);
    section.append(summary);
    section.addEventListener("toggle", () => { toggleLabel.textContent = section.open ? "收起" : "展开"; });
    const body = create("div", "card-body");
    body.append(create("p", "guidance", "人工审批记录先进入候选训练台账；只有管理员复核通过、质量评分和说明齐全的样本，才会进入可训练集合。"));
    if (loadError) {
      body.append(create("div", "message", `训练样本暂不可用：${loadError}`));
      section.append(body);
      return section;
    }
    if (!Array.isArray(samples) || samples.length === 0) {
      body.append(create("div", "message", "当前没有待复核样本。报告逐项审批后，候选训练记录会自动出现在这里。"));
      section.append(body);
      return section;
    }
    const list = create("div", "training-review-list");
    samples.forEach(sample => {
      const item = create("article", "card training-review-item");
      const itemBody = create("div", "card-body");
      itemBody.append(create("h3", "", `样本 #${text(sample.id)} · ${text(sample.style_code)} · 披露项 ${text(sample.item_id)}`));
      itemBody.append(create("p", "guidance", `报告：${text(sample.report_id)}；原始决策：${text(sample.decision)}；生成校验：${text(sample.validation_status)}；发布状态：${text(sample.publish_status)}`));
      itemBody.append(create("pre", "guidance", `候选稿\n${text(sample.draft_text)}`));
      if (sample.accepted_text) itemBody.append(create("pre", "guidance", `人工终稿\n${sample.accepted_text}`));
      if (sample.review_note) itemBody.append(create("p", "guidance", `此前复核说明：${sample.review_note}`));
      const sourceDetails = document.createElement("details");
      sourceDetails.append(create("summary", "", "查看来源备注"));
      sourceDetails.append(create("pre", "guidance", sourceText(sample.source_notes)));
      itemBody.append(sourceDetails);

      const preflight = create("section", "training-preflight");
      const preflightAction = create("button", "btn", "查看训练门禁");
      preflightAction.type = "button";
      preflight.append(preflightAction);
      const preflightBody = create("div", "training-preflight-body");
      preflight.append(preflightBody);
      preflightAction.addEventListener("click", () => loadTrainingPreflight(sample.id, preflightBody, preflightAction).catch(() => {}));
      itemBody.append(preflight);

      const form = create("form", "input-grid training-review-form");
      const scoreField = create("label", "input-field");
      scoreField.append(create("span", "", "质量评分（1—5）"));
      const score = document.createElement("select");
      score.className = "input";
      score.name = "qualityScore";
      [5, 4, 3, 2, 1].forEach(value => {
        const option = create("option", "", String(value));
        option.value = String(value);
        if (value === 5) option.selected = true;
        score.append(option);
      });
      scoreField.append(score);
      form.append(scoreField);
      const noteField = create("label", "input-field");
      noteField.append(create("span", "", "质量复核说明（必填）"));
      const note = document.createElement("textarea");
      note.className = "input";
      note.name = "reviewNote";
      note.required = true;
      note.rows = 3;
      note.placeholder = "说明是否符合来源、标准和写作要求，以及是否可以进入训练集";
      noteField.append(note);
      form.append(noteField);
      const actions = create("div", "modal-actions");
      const reject = create("button", "btn reject", "拒绝样本");
      reject.type = "submit";
      reject.dataset.reviewStatus = "rejected";
      const approve = create("button", "btn primary", "通过并进入训练集");
      approve.type = "submit";
      approve.dataset.reviewStatus = "approved";
      actions.append(reject, approve);
      form.append(actions);
      form.addEventListener("submit", event => {
        event.preventDefault();
        const status = event.submitter?.dataset.reviewStatus || "rejected";
        reviewTrainingFeedback(sample.id, status, form).catch(error => setReviewMessage(form, error.message || "训练样本复核失败。"));
      });
      itemBody.append(form);
      item.append(itemBody);
      list.append(item);
    });
    body.append(list);
    section.append(body);
    return section;
  }

  function renderAccountManagement(users) {
    const section = create("section", "card account-management-card");
    const header = create("div", "card-head");
    header.append(create("span", "", "员工账号管理"));
    header.append(create("span", "pill", "仅 wang 总管理员可操作"));
    section.append(header);
    const body = create("div", "card-body");
    body.innerHTML = `<p class="guidance">新订单由总管理员创建账号；员工账号只查看自己的用量。收回权限只停用登录，不删除报告、审批和计费留档。删除仅用于没有报告和调用记录的已收回空账号。</p><form id="createEmployeeAccount" class="account-create-form"><label>账号<input name="username" required minlength="2" maxlength="50" placeholder="例如：client_001"></label><label>初始密码<input name="password" required minlength="6" type="password" placeholder="至少 6 位"></label><label>订单备注<input name="orderLabel" maxlength="160" placeholder="例如：2026 年度报告项目"></label><label>令牌墙<input name="tokenBudget" type="number" min="1" value="500000"></label><label>计费墙<input name="billingLimit" type="number" min="0" step="0.0001" value="100"></label><button class="btn primary" type="submit">创建订单账号</button></form><div class="account-table-wrap"><table class="data-table"><thead><tr><th>账号</th><th>状态</th><th>订单</th><th>令牌墙</th><th>累计令牌</th><th>计费墙</th><th>累计费用</th><th>操作</th></tr></thead><tbody>${(Array.isArray(users) ? users : []).map(user => { const owner = user.role === "owner" || user.username === "wang"; return `<tr data-account-id="${esc(user.id)}"><td><b>${esc(user.username)}</b><small>${owner ? "总管理员" : "员工账号"}</small></td><td><span class="account-state ${user.account_status === "active" ? "active" : "revoked"}">${user.account_status === "active" ? "正常" : "已收回"}</span></td><td><input data-account-field="orderLabel" value="${esc(user.order_label || "")}" ${owner ? "disabled" : ""}></td><td><input data-account-field="tokenBudget" type="number" min="1" value="${esc(user.token_budget || 500000)}" ${owner ? "disabled" : ""}></td><td>${esc(user.used_tokens || 0)}</td><td><input data-account-field="billingLimit" type="number" min="0" step="0.0001" value="${esc(user.billing_limit || 0)}" ${owner ? "disabled" : ""}></td><td>${esc(user.total_cost || 0)}</td><td>${owner ? '<span class="account-locked">受保护</span>' : `<button type="button" class="btn account-save" data-account-action="save">保存</button><button type="button" class="btn ${user.account_status === "active" ? "reject" : "primary"}" data-account-action="toggle">${user.account_status === "active" ? "收回权限" : "恢复账号"}</button><button type="button" class="btn account-delete" data-account-action="delete">删除账号</button>`}</td></tr>`; }).join("") || '<tr><td colspan="8" class="empty">暂无员工账号</td></tr>'}</tbody></table></div>`;
    section.append(body);
    body.querySelector("#createEmployeeAccount").onsubmit = async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const button = event.currentTarget.querySelector("button");
      button.disabled = true;
      try {
        await api("/admin/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(form.entries())) });
        await dashboard();
      } catch (error) { window.alert(error.message || "创建账号失败"); button.disabled = false; }
    };
    body.querySelectorAll("[data-account-action]").forEach(button => button.onclick = async () => {
      const row = button.closest("tr");
      const userId = row?.dataset.accountId;
      if (!userId) return;
      button.disabled = true;
      try {
        const action = button.dataset.accountAction;
        if (action === "delete") {
          const username = row.querySelector("td b")?.textContent || "该账号";
          if (!window.confirm(`确定删除${username}？删除只允许用于没有报告和调用记录的已收回空账号，且不可恢复。`)) { button.disabled = false; return; }
          if (!window.confirm("请再次确认：该账号将从账号列表中永久移除。")) { button.disabled = false; return; }
          await api(`/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
          await dashboard();
          return;
        }
        const currentState = row.querySelector(".account-state")?.textContent === "正常";
        const payload = { accountStatus: action === "toggle" ? (currentState ? "revoked" : "active") : undefined, orderLabel: row.querySelector('[data-account-field="orderLabel"]')?.value || "", tokenBudget: row.querySelector('[data-account-field="tokenBudget"]')?.value || 500000, billingLimit: row.querySelector('[data-account-field="billingLimit"]')?.value || 0 };
        await api(`/admin/users/${encodeURIComponent(userId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        await dashboard();
      } catch (error) { window.alert(error.message || "账号更新失败"); button.disabled = false; }
    });
    return section;
  }

  function renderTeamManagement(team) {
    const section = create("section", "card team-management-card");
    const staff = Array.isArray(team.staff) ? team.staff : [];
    const clients = Array.isArray(team.clients) ? team.clients : [];
    const legacy = Array.isArray(team.legacy) ? team.legacy : [];
    const staffOptions = staff.filter(item => item.account_status === "active").map(item => `<option value="${esc(item.id)}">${esc(item.username)}</option>`).join("");
    section.innerHTML = `<div class="card-head"><div><b>员工与客户</b><small>管理员创建员工并管理全部客户额度与解锁状态；新建客户账号已下放至员工首页</small></div></div><div class="card-body team-body"><div class="team-forms"><form id="createStaff" class="team-form"><h3>新建员工</h3><label>账号<input name="username" required minlength="2" maxlength="50" placeholder="请输入员工账号"></label><label>密码<input name="password" type="password" required minlength="6" placeholder="至少 6 位"></label><button class="btn primary">创建员工</button></form></div><div class="team-list">${[...staff, {id:"shared", username:"全部客户", account_status:"active"}].map(person => { const assigned = person.id === "shared" ? clients : []; return `<details class="team-member" ${person.id === "shared" ? "open" : ""}><summary><b>${esc(person.username)}</b><span>${person.id === "shared" ? `共 ${clients.length} 个客户 · 额度与解锁管理` : `共享客户 · ${person.account_status === "active" ? "正常" : "已停用"}`}</span></summary><div class="team-member-content"><button class="btn" ${person.id === "shared" ? "hidden" : ""} data-staff-toggle="${esc(person.id)}" data-next-status="${person.account_status === "active" ? "revoked" : "active"}">${person.account_status === "active" ? "停用员工" : "恢复员工"}</button>${assigned.map(client => { const used = Number(client.used_tokens || 0), budget = Number(client.token_budget || 0), unlocked = client.export_unlocked !== false; return `<div class="team-client" data-client-id="${esc(client.id)}"><div><b>${esc(client.username)}</b><span class="pill ${unlocked ? "success" : "warning"}" style="margin-left:8px">${unlocked ? "已解锁" : `未解锁 · 试用 ${Number(client.trial_generate_used || 0)}/1`}</span><small>${esc(client.order_label || "未填写项目备注")} · ${esc(client.report_count)} 份报告 · ${client.account_status === "active" ? "正常" : "停用"}</small></div><p>Token ${used.toLocaleString("zh-CN")} / ${budget.toLocaleString("zh-CN")} · 费用 ${esc(client.total_cost)} / ${esc(client.billing_limit)}</p><div class="usage-track"><i style="width:${budget ? Math.min(100, Math.round(used / budget * 100)) : 0}%"></i></div><div class="team-controls"><label>Token 上限<input data-client-field="tokenBudget" type="number" min="1" value="${esc(budget)}"></label><label>费用上限<input data-client-field="billingLimit" type="number" min="0" step="0.0001" value="${esc(client.billing_limit)}"></label><label>项目备注<input data-client-field="orderLabel" value="${esc(client.order_label || "")}"></label><button class="btn" data-client-save="${esc(client.id)}">保存</button><button class="btn ${unlocked ? "" : "primary"}" data-client-unlock="${esc(client.id)}" data-next-unlocked="${unlocked ? "0" : "1"}">${unlocked ? "恢复锁定" : "确认解锁"}</button><button class="btn" data-client-login="${esc(client.id)}">设置客户登录密码</button><button class="btn" data-client-toggle="${esc(client.id)}">${client.account_status === "active" ? "停用" : "恢复"}</button></div></div>`; }).join("") || '<p class="guidance">可查看和处理全部客户</p>'}</div></details>`; }).join("") || '<p class="guidance">尚未创建员工</p>'}</div>${legacy.length ? `<details class="team-legacy"><summary>待归属旧账号 ${legacy.length} 个</summary><p>旧账号转换需要手动确认；转换后请设置客户登录密码。</p>${legacy.map(item => `<div class="team-legacy-row"><b>${esc(item.username)}</b><span>${esc(item.report_count)} 份报告</span><select data-legacy-manager="${esc(item.id)}">${staffOptions}</select><button class="btn" data-legacy-convert="${esc(item.id)}" ${staffOptions ? "" : "disabled"}>确认转换</button></div>`).join("")}</details>` : ""}</div>`;
    const submit = (selector, url) => { const formEl = section.querySelector(selector); if (!formEl) return; formEl.onsubmit = async event => { event.preventDefault(); const form = event.currentTarget; const button = form.querySelector("button.btn.primary"); button.disabled = true; const values = Object.fromEntries(new FormData(form)); try { await api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) }); await dashboard({ notice: "员工已创建", focusName: values.username }); } catch (error) { window.alert(error.message); button.disabled = false; } }; };
    submit("#createStaff", "/admin/team/staff");
    section.querySelectorAll("[data-client-field='managerUserId']").forEach(select => { select.value = String(select.closest("[data-client-id]").closest(".team-member").querySelector("[data-staff-toggle]").dataset.staffToggle); });
    section.querySelectorAll("[data-client-save], [data-client-toggle]").forEach(button => button.onclick = async () => { const row = button.closest("[data-client-id]"); const client = clients.find(item => String(item.id) === row.dataset.clientId); const payload = Object.fromEntries([...row.querySelectorAll("[data-client-field]")].map(field => [field.dataset.clientField, field.value])); payload.accountStatus = button.hasAttribute("data-client-toggle") ? (client.account_status === "active" ? "revoked" : "active") : client.account_status; button.disabled = true; try { await api(`/admin/team/clients/${client.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }); await dashboard({ notice: "设置已保存", focusName: client.username }); } catch (error) { window.alert(error.message); button.disabled = false; } });
    section.querySelectorAll("[data-client-unlock]").forEach(button => button.onclick = async () => {
      const nextUnlocked = button.dataset.nextUnlocked === "1";
      const row = button.closest("[data-client-id]");
      const name = row?.querySelector("b")?.textContent || "该客户";
      if (!window.confirm(nextUnlocked ? `确认解锁「${name}」？解锁后该客户将开放 Word 导出、预览打印与不限次生成。` : `确认将「${name}」恢复为未解锁状态？`)) return;
      button.disabled = true;
      try {
        await api(`/admin/team/clients/${encodeURIComponent(button.dataset.clientUnlock)}/unlock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ unlocked: nextUnlocked }) });
        await dashboard({ notice: nextUnlocked ? `${name} 已解锁` : `${name} 已恢复锁定`, focusName: name });
      } catch (error) { window.alert(error.message); button.disabled = false; }
    });
    section.querySelectorAll("[data-client-login]").forEach(button => button.onclick = async () => {
      const dialog = document.createElement('dialog');
      dialog.innerHTML = '<form method="dialog"><h3>设置客户登录密码</h3><p>请通过安全渠道告知客户。</p><input name="password" type="password" minlength="8" required autocomplete="new-password"><button type="submit">保存</button><button type="button">取消</button></form>';
      document.body.append(dialog); dialog.querySelector('button[type=button]').onclick = () => dialog.close();
      dialog.onclose = () => dialog.remove();
      dialog.querySelector('form').onsubmit = async event => {
        event.preventDefault(); const password = new FormData(event.currentTarget).get('password');
        try { await api(`/admin/team/clients/${button.dataset.clientLogin}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) }); dialog.close(); window.alert('客户登录已启用'); }
        catch (error) { window.alert(error.message); }
      };
      dialog.showModal();
    });
    section.querySelectorAll("[data-staff-toggle]").forEach(button => button.onclick = async () => { button.disabled = true; try { await api(`/admin/team/staff/${button.dataset.staffToggle}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountStatus: button.dataset.nextStatus }) }); await dashboard({ notice: "设置已保存", focusName: "" }); } catch (error) { window.alert(error.message); button.disabled = false; } });
    section.querySelectorAll("[data-legacy-convert]").forEach(button => button.onclick = async () => { const id = button.dataset.legacyConvert; const managerUserId = section.querySelector(`[data-legacy-manager="${id}"]`).value; if (!window.confirm("确认将旧账号转换为客户工作区？原报告保留，但旧账号将无法直接登录。")) return; button.disabled = true; try { await api(`/admin/team/legacy/${id}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ managerUserId }) }); await dashboard({ notice: "设置已保存", focusName: "" }); } catch (error) { window.alert(error.message); button.disabled = false; } });
    return section;
  }

  function renderCommercialAdminPanels(qrConfig, announcements) {
    const wrap = create("div", "ops-commercial-panels");

    // 1. 客服二维码设置
    const qrCard = create("details", "card training-review-card");
    qrCard.innerHTML = `<summary class="training-review-summary"><span class="training-review-title">客服解锁二维码设置</span><span class="pill">${qrConfig?.isCustom ? "已上传自定义二维码" : "使用默认生成二维码"}</span><span class="training-review-toggle">展开</span></summary><div class="card-body"><div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start"><img id="opsQrPreview" src="${esc(qrConfig?.qrUrl || "/assets/service-qr-default.svg")}" alt="客服二维码" style="width:148px;height:148px;border-radius:12px;border:1px solid #d9e5e1;object-fit:contain;background:#fff;padding:6px"><form id="opsQrForm" style="flex:1;min-width:260px;display:flex;flex-direction:column;gap:10px"><label>上传新的客服二维码图片（PNG/JPG/WebP，≤600KB）<input type="file" id="opsQrFile" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label><label>弹窗引导说明<textarea name="note" rows="3" maxlength="500" style="width:100%;padding:8px;border:1px solid #d5e0dd;border-radius:8px">${esc(qrConfig?.note || "")}</textarea></label><div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn primary" type="submit">保存二维码设置</button><button class="btn" type="button" id="opsQrReset">恢复默认二维码</button></div></form></div></div>`;
    let pendingQrData;
    qrCard.querySelector("#opsQrFile").onchange = event => {
      const file = event.target.files?.[0];
      if (!file) return;
      if (file.size > 600 * 1024) { window.alert("二维码图片请控制在 600KB 以内"); event.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = () => { pendingQrData = String(reader.result || ""); qrCard.querySelector("#opsQrPreview").src = pendingQrData; };
      reader.readAsDataURL(file);
    };
    qrCard.querySelector("#opsQrForm").onsubmit = async event => {
      event.preventDefault();
      const note = new FormData(event.currentTarget).get("note");
      try {
        await api("/admin/settings/service-qr", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(pendingQrData !== undefined ? { qrData: pendingQrData } : {}), note }) });
        await dashboard({ notice: "客服二维码设置已保存" });
      } catch (error) { window.alert(error.message); }
    };
    qrCard.querySelector("#opsQrReset").onclick = async () => {
      if (!window.confirm("恢复为系统默认生成的客服二维码？")) return;
      try {
        await api("/admin/settings/service-qr", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ qrData: "" }) });
        await dashboard({ notice: "已恢复默认客服二维码" });
      } catch (error) { window.alert(error.message); }
    };
    wrap.append(qrCard);

    // 2. 客户首页广告/通知/文章管理
    const annCard = create("details", "card training-review-card");
    const kindMap = { promo: "推广/广告", notice: "通知公告", article: "精选文章" };
    annCard.innerHTML = `<summary class="training-review-summary"><span class="training-review-title">客户首页广告 / 通知 / 文章栏目管理</span><span class="pill">${Array.isArray(announcements) ? announcements.length : 0} 条</span><span class="training-review-toggle">展开</span></summary><div class="card-body"><form id="opsAnnForm" class="account-create-form" style="margin-bottom:14px"><label>类型<select name="kind"><option value="promo">推广/广告</option><option value="notice">通知公告</option><option value="article" selected>精选文章</option></select></label><label>角标<input name="badge" maxlength="40" placeholder="如：推荐 / 政策"></label><label>标题<input name="title" required maxlength="200" placeholder="请输入栏目标题"></label><label>摘要<input name="summary" maxlength="500" placeholder="卡片一句话摘要"></label><label>外部链接（可选）<input name="linkUrl" maxlength="500" placeholder="https://..."></label><label>正文内容（点击卡片阅读）<textarea name="content" rows="2" placeholder="可选，留空时直接展示摘要"></textarea></label><label style="display:flex;align-items:center;gap:6px"><input type="checkbox" name="pinned" value="1">置顶展示</label><button class="btn primary" type="submit">发布到客户首页</button></form><div class="account-table-wrap"><table class="data-table"><thead><tr><th>类型</th><th>标题</th><th>状态</th><th>操作</th></tr></thead><tbody>${(Array.isArray(announcements) ? announcements : []).map(item => `<tr><td>${esc(kindMap[item.kind] || item.kind)}${item.pinned ? " · 置顶" : ""}</td><td><b>${esc(item.title)}</b><br><small>${esc(item.summary || "")}</small></td><td>${item.published ? "已发布" : "已下架"}</td><td><button type="button" class="btn" data-ann-toggle="${esc(item.id)}" data-next-pub="${item.published ? "0" : "1"}">${item.published ? "下架" : "发布"}</button> <button type="button" class="btn reject" data-ann-del="${esc(item.id)}">删除</button></td></tr>`).join("") || '<tr><td colspan="4" class="empty">暂无栏目内容</td></tr>'}</tbody></table></div></div>`;
    annCard.querySelector("#opsAnnForm").onsubmit = async event => {
      event.preventDefault();
      const fd = new FormData(event.currentTarget);
      try {
        await api("/admin/announcements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: fd.get("kind"), badge: fd.get("badge"), title: fd.get("title"), summary: fd.get("summary"), content: fd.get("content"), linkUrl: fd.get("linkUrl"), pinned: fd.get("pinned") === "1", published: true }) });
        await dashboard({ notice: "客户首页栏目已发布" });
      } catch (error) { window.alert(error.message); }
    };
    annCard.querySelectorAll("[data-ann-toggle]").forEach(btn => btn.onclick = async () => {
      try {
        await api(`/admin/announcements/${encodeURIComponent(btn.dataset.annToggle)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ published: btn.dataset.nextPub === "1" }) });
        await dashboard({ notice: "栏目状态已更新" });
      } catch (error) { window.alert(error.message); }
    });
    annCard.querySelectorAll("[data-ann-del]").forEach(btn => btn.onclick = async () => {
      if (!window.confirm("确认删除该条首页栏目内容？")) return;
      try {
        await api(`/admin/announcements/${encodeURIComponent(btn.dataset.annDel)}`, { method: "DELETE" });
        await dashboard({ notice: "已删除栏目内容" });
      } catch (error) { window.alert(error.message); }
    });
    wrap.append(annCard);

    // 3. 发送站内通知
    const notifyCard = create("details", "card training-review-card");
    notifyCard.innerHTML = `<summary class="training-review-summary"><span class="training-review-title">发送站内通知</span><span class="pill">推送到顶部通知铃铛</span><span class="training-review-toggle">展开</span></summary><div class="card-body"><form id="opsNotifyForm" class="account-create-form"><label>发送对象<select name="targetRole"><option value="all">全部账号</option><option value="client">仅客户账号</option><option value="staff">仅员工与管理员</option></select></label><label>通知标题<input name="title" required maxlength="180" placeholder="例如：系统功能更新提醒"></label><label>通知内容<textarea name="body" rows="2" maxlength="1000" placeholder="请输入详细通知说明"></textarea></label><button class="btn primary" type="submit">立即发送</button></form></div>`;
    notifyCard.querySelector("#opsNotifyForm").onsubmit = async event => {
      event.preventDefault();
      const fd = new FormData(event.currentTarget);
      try {
        const res = await api("/admin/notifications/broadcast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetRole: fd.get("targetRole"), title: fd.get("title"), body: fd.get("body") }) });
        await dashboard({ notice: `站内通知已发送给 ${res.sent} 个账号` });
      } catch (error) { window.alert(error.message); }
    };
    wrap.append(notifyCard);
    return wrap;
  }

  async function dashboard({ notice = "", focusName = "" } = {}) {
    const opened = new Set([...root.querySelectorAll(".team-member[open]")].map(node => node.querySelector("summary b")?.textContent));
    try {
      const [stats, team, qrConfig, announcements] = await Promise.all([
        api("/admin/stats"),
        api("/admin/team"),
        api("/admin/settings/service-qr").catch(() => ({ qrUrl: "/assets/service-qr-default.svg", isCustom: false, note: "" })),
        api("/admin/announcements").catch(() => []),
      ]);
      let pendingFeedback = [];
      let feedbackError = "";
      try { pendingFeedback = await api("/admin/training/feedback?limit=50"); } catch (error) { feedbackError = error.message || "请求失败"; }
      root.className = "ops-page";
      root.innerHTML = `<div class="ops-shell"><header class="ops-header card"><div><span class="ops-kicker">OPERATIONS CONSOLE</span><h1>团队与客户管理</h1><p>管理员管理账号、客户额度和历史留档。</p></div><div class="ops-header-actions"><a class="btn" href="/">返回填报</a><button class="btn" id="exit">退出</button></div></header><section class="ops-summary"><article class="ops-stat"><span>员工</span><b>${esc(team.staff.length)}</b><small>负责客户填报</small></article><article class="ops-stat"><span>客户</span><b>${esc(team.clients.length)}</b><small>独立报告与额度</small></article><article class="ops-stat"><span>待归属旧账号</span><b>${esc(team.legacy.length)}</b><small>需人工确认后转换</small></article><article class="ops-stat"><span>累计费用（含估算，${esc(stats.costCurrency || '部署计价单位')}）</span><b>${esc(stats.total_revenue ?? "0")}</b><small>中转估算／DeepSeek用量计价；历史原值未换算</small></article></section></div>`;
      root.append(renderTeamManagement(team));
      root.querySelectorAll(".team-member").forEach(node => { if (opened.has(node.querySelector("summary b")?.textContent)) node.open = true; });
      root.append(renderCommercialAdminPanels(qrConfig, announcements));
      root.append(renderTrainingFeedback(pendingFeedback, feedbackError));
      window.chengjianInitChoices?.();
      if (notice) {
        const message = create("p", "team-action-notice", notice); message.setAttribute("role", "status");
        root.querySelector(".team-management-card .card-body").prepend(message);
      }
      if (focusName) {
        const match = [...root.querySelectorAll(".team-member summary b,.team-client b")].find(node => node.textContent === focusName);
        const detail = match?.closest(".team-member"); if (detail) detail.open = true;
        match?.scrollIntoView({ block: "nearest" });
      }
      document.querySelector("#exit").onclick = () => { sessionStorage.removeItem("ops_token"); sessionStorage.removeItem("ops_secret"); login(); };
    } catch (error) {
      window.alert(error.message || "运营页加载失败");
      login();
    }
  }

  sessionStorage.getItem("ops_token") ? dashboard() : login();
})();
