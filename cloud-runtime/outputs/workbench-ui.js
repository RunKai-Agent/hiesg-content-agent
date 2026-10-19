(() => {
  const selector = '.modal-mask, .report-preview-mask, .pc-overview-overlay, .pc-profile-overlay, .asset-preview-mask';
  const dialogs = new Map();
  const focusable = root => [...root.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && !node.closest('[aria-hidden="true"]'));
  const top = () => [...dialogs.keys()].filter(node => node.isConnected).at(-1);
  function register(mask) {
    if (dialogs.has(mask)) return;
    const replaced = [...dialogs].find(([node]) => mask.id && node.id === mask.id && !node.isConnected);
    const previous = replaced?.[1] || document.activeElement;
    dialogs.set(mask, previous);
    const panel = mask.querySelector('[role=dialog], section, form') || mask;
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    if (!panel.hasAttribute('aria-label') && !panel.hasAttribute('aria-labelledby')) panel.setAttribute('aria-label', panel.querySelector('h1,h2,b')?.textContent || '对话窗口');
    panel.tabIndex = -1;
    queueMicrotask(() => {
      window.chengjianInitChoices?.();
      if (mask.isConnected && !mask.contains(document.activeElement)) (focusable(mask)[0] || panel).focus();
    });
    mask.querySelectorAll('iframe').forEach(frame => frame.addEventListener('load', () => {
      try { frame.contentDocument.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); mask.remove(); } }); } catch { /* cross-origin frames retain browser isolation */ }
    }));
  }
  document.addEventListener('keydown', event => {
    const mask = top(); if (!mask) return;
    if (event.key === 'Escape') { event.preventDefault(); mask.remove(); return; }
    if (event.key !== 'Tab') return;
    const nodes = focusable(mask), first = nodes[0], last = nodes.at(-1);
    if (!first) { event.preventDefault(); mask.querySelector('[role=dialog]')?.focus(); return; }
    if (event.shiftKey && (document.activeElement === first || !mask.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || !mask.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
  });
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches(selector)) register(node);
      node.querySelectorAll(selector).forEach(register);
    }
    for (const [mask, previous] of dialogs) if (!mask.isConnected) {
      dialogs.delete(mask);
      if (previous?.isConnected && !top()) previous.focus();
    }
  }).observe(document.body, { childList: true, subtree: true });
})();
