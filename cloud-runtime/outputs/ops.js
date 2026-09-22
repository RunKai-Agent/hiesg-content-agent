(() => {
  const root = document.querySelector("#ops");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
  const text = value => String(value ?? "").trim() || "—";
  const applyBrandIdentity = () => {
    root.querySelectorAll(".login-mark").forEach(node => {
      if (node.dataset.cjBrandIdentity === "1") return;
      node.dataset.cjBrandIdentity = "1";
      node.setAttribute("aria-label", "金言玉策 ESG");
      node.innerHTML = '<span class="brand-logo brand-logo-login" aria-hidden="true"></span><span><b>金言玉策</b><small>JINYAN YUCE ESG</small></span>';
    });
    document.title = "金言玉策 ESG · 总账号管理";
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
    root.className = "login";
    root.innerHTML = `<form class="login-box" id="form"><div class="login-mark"><i class="mark"></i>澄见 ESG</div><h1>内部运营</h1><p>用于查看账号、报告数量、模型调用费用和训练样本复核。</p><label class="field">运营账号</label><input class="input" name="username" required><label class="field">密码</label><input class="input" type="password" name="password" required><label class="field">管理员密钥</label><input class="input" type="password" name="secret" required><button class="btn primary full">进入运营页</button></form>`;
    applyBrandIdentity();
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

  async function dashboard() {
    try {
      const [stats, users] = await Promise.all([api("/admin/stats"), api("/admin/users")]);
      let pendingFeedback = [];
      let feedbackError = "";
      try { pendingFeedback = await api("/admin/training/feedback?limit=50"); } catch (error) { feedbackError = error.message || "请求失败"; }
      const reports = users.reduce((count, user) => count + Number(user.report_count || 0), 0);
      const activeUsers = users.filter(user => user.account_status === "active").length;
      const revokedUsers = users.filter(user => user.account_status !== "active").length;
      root.className = "ops-page";
      root.innerHTML = `<div class="ops-shell"><header class="ops-header card"><div><span class="ops-kicker">OPERATIONS CONSOLE</span><h1>总账号管理</h1><p>创建订单账号、设置用量边界，并查看报告与模型调用留档。</p></div><button class="btn" id="exit">退出</button></header><section class="ops-summary"><article class="ops-stat"><span>账号总数</span><b>${esc(stats.total_users ?? users.length)}</b><small>含总管理员与员工账号</small></article><article class="ops-stat"><span>启用账号</span><b>${esc(activeUsers)}</b><small>当前可登录账号</small></article><article class="ops-stat"><span>已收回</span><b>${esc(revokedUsers)}</b><small>仍保留历史留档</small></article><article class="ops-stat"><span>累计模型费用</span><b>${esc(stats.total_revenue ?? "0")}</b><small>系统累计记录</small></article></section><section class="card ops-overview"><div class="card-head"><div><b>账号使用概览</b><small>用于快速判断哪个账号需要调整用量或收回权限</small></div></div><div class="card-body"><div class="table-wrap"><table class="data-table"><thead><tr><th>账号</th><th>状态</th><th>报告数</th><th>调用次数</th><th>模型费用</th><th>最近登录</th></tr></thead><tbody>${users.map(user => `<tr><td><b>${esc(user.username)}</b><small>${user.role === "owner" ? "总管理员" : "员工账号"}</small></td><td><span class="account-state ${user.account_status === "active" ? "active" : "revoked"}">${user.account_status === "active" ? "正常" : "已收回"}</span></td><td>${esc(user.report_count || 0)}</td><td>${esc(user.total_requests || 0)}</td><td>${esc(user.total_cost || 0)}</td><td>${user.last_login_at ? esc(new Date(user.last_login_at).toLocaleString()) : "—"}</td></tr>`).join("")}</tbody></table></div></div></section></div>`;
      root.append(renderAccountManagement(users));
      root.append(renderTrainingFeedback(pendingFeedback, feedbackError));
      document.querySelector("#exit").onclick = () => { sessionStorage.clear(); login(); };
    } catch (error) {
      window.alert(error.message || "运营页加载失败");
      login();
    }
  }

  sessionStorage.getItem("ops_token") && sessionStorage.getItem("ops_secret") ? dashboard() : login();
})();
