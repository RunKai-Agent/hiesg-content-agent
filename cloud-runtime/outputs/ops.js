(() => {
  const root = document.querySelector("#ops");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
  const text = value => String(value ?? "").trim() || "—";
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
    root.innerHTML = `<form class="login-box" id="form"><div class="login-mark"><i class="mark"></i>澄见 ESG</div><h1>内部运营</h1><p>用于查看账号、报告数量、模型调用费用和训练样本复核。</p><label class="field">运营账号</label><input class="input" name="username" required><label class="field">密码</label><input class="input" type="password" name="password" required><label class="field">管理员密钥</label><input class="input" type="password" name="secret" required><button class="btn primary full">进入运营页</button></form>`;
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
    const section = create("section", "card training-review-card");
    const header = create("div", "card-head");
    header.append(create("span", "", "训练样本复核"));
    header.append(create("span", "pill", `${Array.isArray(samples) ? samples.length : 0} 条待复核`));
    section.append(header);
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

  async function dashboard() {
    try {
      const [stats, users] = await Promise.all([api("/admin/stats"), api("/admin/users")]);
      let pendingFeedback = [];
      let feedbackError = "";
      try { pendingFeedback = await api("/admin/training/feedback?limit=50"); } catch (error) { feedbackError = error.message || "请求失败"; }
      const reports = users.reduce((count, user) => count + Number(user.report_count || 0), 0);
      root.innerHTML = `<section style="width:min(1100px,calc(100% - 32px));margin:40px auto" class="card"><div class="card-head"><span>澄见 ESG · 内部运营</span><button class="btn" id="exit">退出</button></div><div class="card-body"><div class="input-grid"><div><b>账号数</b><h2>${esc(stats.total_users ?? users.length)}</h2></div><div><b>报告数</b><h2>${esc(reports)}</h2></div><div><b>累计模型费用</b><h2>${esc(stats.total_revenue ?? "0")}</h2></div></div><table class="data-table"><thead><tr><th>账号</th><th>报告数</th><th>调用次数</th><th>模型费用</th><th>最近登录</th></tr></thead><tbody>${users.map(user => `<tr><td>${esc(user.username)}</td><td>${esc(user.report_count)}</td><td>${esc(user.total_requests || 0)}</td><td>${esc(user.total_cost || 0)}</td><td>${user.last_login_at ? esc(new Date(user.last_login_at).toLocaleString()) : "—"}</td></tr>`).join("")}</tbody></table></div></section>`;
      root.append(renderTrainingFeedback(pendingFeedback, feedbackError));
      document.querySelector("#exit").onclick = () => { sessionStorage.clear(); login(); };
    } catch (error) {
      window.alert(error.message || "运营页加载失败");
      login();
    }
  }

  sessionStorage.getItem("ops_token") && sessionStorage.getItem("ops_secret") ? dashboard() : login();
})();
