(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const choiceSelector = "select:not([data-native-select])";
  let openChoice = null;
  const closeChoice = wrapper => {
    const target = wrapper || openChoice;
    if (!target) return;
    target.classList.remove("is-open");
    target.querySelector(".cji-select-trigger")?.setAttribute("aria-expanded", "false");
    if (openChoice === target) openChoice = null;
  };
  const closeAllChoices = except => document.querySelectorAll(".cji-select.is-open").forEach(wrapper => { if (wrapper !== except) closeChoice(wrapper); });
  const choiceSignature = select => [...select.options].map(option => `${option.value}\\u0000${option.text}\\u0000${option.disabled ? "1" : "0"}`).join("\\u0001");
  function syncChoiceSelect(select) {
    const wrapper = select.previousElementSibling;
    if (!wrapper?.classList.contains("cji-select") || wrapper._nativeSelect !== select) return;
    const trigger = $(".cji-select-trigger", wrapper), selected = select.selectedOptions?.[0] || select.options[0];
    const valueNode = trigger.querySelector(".cji-select-value"), label = selected?.textContent?.trim() || "请选择";
    if (valueNode.textContent !== label) valueNode.textContent = label;
    trigger.disabled = select.disabled;
    trigger.setAttribute("aria-disabled", String(Boolean(select.disabled)));
    const signature = choiceSignature(select);
    if (wrapper.dataset.choiceSignature === signature) {
      wrapper.querySelectorAll(".cji-select-option").forEach(option => option.setAttribute("aria-selected", String(option.dataset.value === select.value)));
      return;
    }
    wrapper.dataset.choiceSignature = signature;
    const menu = $(".cji-select-menu", wrapper);
    menu.replaceChildren(...[...select.options].map((option, index) => {
      const item = document.createElement("button");
      item.type = "button"; item.className = "cji-select-option"; item.dataset.value = option.value; item.dataset.index = String(index);
      item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(option.value === select.value)); item.disabled = option.disabled;
      item.innerHTML = `<span>${escape(option.textContent || "")}</span>`;
      item.onclick = () => {
        if (option.disabled) return;
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        syncChoiceSelect(select); closeChoice(wrapper); trigger.focus();
      };
      item.onkeydown = event => {
        const options = [...menu.querySelectorAll(".cji-select-option:not(:disabled)")];
        const at = options.indexOf(item);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); options[(at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus(); }
        else if (event.key === "Home") { event.preventDefault(); options[0]?.focus(); }
        else if (event.key === "End") { event.preventDefault(); options.at(-1)?.focus(); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeChoice(wrapper); trigger.focus(); }
        else if (event.key === "Tab") closeChoice(wrapper);
      };
      return item;
    }));
  }
  function makeChoiceSelect(select) {
    if (select.dataset.cjiChoice === "1") return syncChoiceSelect(select);
    const labelNode = select.labels?.[0];
    const accessibleLabel = select.getAttribute("aria-label") || [...(labelNode?.childNodes || [])].filter(node => node.nodeType === 3).map(node => node.textContent).join(" ").trim() || labelNode?.querySelector(".file-analysis-field-label,span")?.textContent || select.name || ({ reportSelect: "切换报告", drawerReportSelect: "切换报告", reportPeriod: "报告期间" }[select.id]) || "选择选项";
    const wrapper = document.createElement("div");
    wrapper.className = "cji-select";
    if (select.matches("#enterpriseFileRole")) wrapper.classList.add("cji-select--file-role");
    if (select.matches("[data-pc-venue]")) wrapper.classList.add("cji-select--venue");
    const listId = `cji-choice-${Math.random().toString(36).slice(2, 10)}`;
    wrapper.innerHTML = `<button type="button" class="cji-select-trigger" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="${listId}"><span class="cji-select-value"></span><i aria-hidden="true"></i></button><div class="cji-select-menu" id="${listId}" role="listbox"></div>`;
    wrapper._nativeSelect = select;
    select.before(wrapper);
    select.dataset.cjiChoice = "1";
    select.classList.add("cji-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    const trigger = $(".cji-select-trigger", wrapper), menu = $(".cji-select-menu", wrapper);
    trigger.setAttribute("aria-label", accessibleLabel);
    const open = focusSelected => {
      if (select.disabled) return;
      syncChoiceSelect(select); closeAllChoices(wrapper); wrapper.classList.add("is-open"); openChoice = wrapper;
      trigger.setAttribute("aria-expanded", "true");
      if (focusSelected) (menu.querySelector('[aria-selected="true"]') || menu.querySelector(".cji-select-option:not(:disabled)"))?.focus();
    };
    trigger.onclick = event => { event.stopPropagation(); wrapper.classList.contains("is-open") ? closeChoice(wrapper) : open(false); };
    trigger.onkeydown = event => {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) { event.preventDefault(); open(event.key !== " "); }
      else if (event.key === "Escape" && wrapper.classList.contains("is-open")) { event.preventDefault(); event.stopPropagation(); closeChoice(wrapper); }
    };
    select.addEventListener("change", () => syncChoiceSelect(select));
    syncChoiceSelect(select);
  }
  function ensureChoiceSelects() {
    document.querySelectorAll(".cji-select").forEach(wrapper => { if (!wrapper._nativeSelect?.isConnected || wrapper.nextElementSibling !== wrapper._nativeSelect) { if (openChoice === wrapper) openChoice = null; wrapper.remove(); } });
    document.querySelectorAll(choiceSelector).forEach(makeChoiceSelect);
  }
  window.chengjianInitChoices = ensureChoiceSelects;

  window.chengjianCloseChoices = closeAllChoices;
  document.addEventListener("click", event => { if (!event.target.closest(".cji-select")) closeAllChoices(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && openChoice) { event.preventDefault(); event.stopImmediatePropagation(); const trigger = openChoice.querySelector(".cji-select-trigger"); closeAllChoices(); trigger?.focus(); } });
  let scheduled = false;
  new MutationObserver(records => {
    if (!records.some(record => record.target.matches?.("select") || [...record.addedNodes].some(node => node.matches?.("select") || node.querySelector?.("select")))) return;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; ensureChoiceSelects(); });
  }).observe(document.body, { childList: true, subtree: true });
  ensureChoiceSelects();
})();
