/* Keep guide geometry separate from login state and report editing. */
(() => {
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" };

  function visibleBounds(target, viewport) {
    if (!target?.isConnected || !target.getClientRects().length) return null;
    const rect = target.getBoundingClientRect();
    const bounds = { left: Math.max(rect.left, viewport.left), top: Math.max(rect.top, viewport.top), right: Math.min(rect.right, viewport.right), bottom: Math.min(rect.bottom, viewport.bottom) };
    if (bounds.right - bounds.left < 4 || bounds.bottom - bounds.top < 4) return null;
    return { left: Math.max(viewport.left + 4, bounds.left - 4), top: Math.max(viewport.top + 4, bounds.top - 4), right: Math.min(viewport.right - 4, bounds.right + 4), bottom: Math.min(viewport.bottom - 4, bounds.bottom + 4) };
  }

  function place(rect, width, height, viewport, preferred) {
    const margin = 14, gap = 16;
    const room = { top: rect.top - viewport.top - gap - margin, bottom: viewport.bottom - rect.bottom - gap - margin, left: rect.left - viewport.left - gap - margin, right: viewport.right - rect.right - gap - margin };
    const order = [...new Set([preferred, opposite[preferred], "bottom", "left", "right", "top"])];
    const side = order.find(candidate => room[candidate] >= (["left", "right"].includes(candidate) ? width : height))
      || ["bottom", "top"].sort((a, b) => room[b] - room[a])[0];
    const middleX = (rect.left + rect.right) / 2, middleY = (rect.top + rect.bottom) / 2;
    const x = side === "left" ? rect.left - gap - width : side === "right" ? rect.right + gap : middleX - width / 2;
    const y = side === "top" ? rect.top - gap - height : side === "bottom" ? rect.bottom + gap : middleY - height / 2;
    return { side, x: clamp(x, viewport.left + margin, viewport.right - margin - width), y: clamp(y, viewport.top + margin, viewport.bottom - margin - height) };
  }

  function follow(mask, resolveTarget, preferred = "bottom") {
    const dialog = mask.querySelector(".cj-onboarding-dialog");
    if (!dialog) return () => {};
    let target = null, frame = 0, stopped = false, lastGeometry = "";
    const observeSize = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
    observeSize?.observe(dialog);

    function update() {
      frame = 0;
      if (stopped || !mask.isConnected) return;
      const next = resolveTarget();
      if (next !== target) {
        if (target) { target.classList.remove("cj-onboarding-target"); observeSize?.unobserve(target); }
        target = next;
        if (target) { target.classList.add("cj-onboarding-target"); observeSize?.observe(target); }
      }
      const visual = window.visualViewport;
      const viewport = { left: visual?.offsetLeft || 0, top: visual?.offsetTop || 0 };
      viewport.right = viewport.left + (visual?.width || window.innerWidth);
      viewport.bottom = viewport.top + (visual?.height || window.innerHeight);
      const rect = visibleBounds(target, viewport), width = dialog.offsetWidth || 380, height = dialog.offsetHeight || 220;
      const bubble = rect ? place(rect, width, height, viewport, preferred) : { x: viewport.left + (viewport.right - viewport.left - width) / 2, y: Math.max(viewport.top + 16, viewport.top + (viewport.bottom - viewport.top - height) / 2), side: "center" };
      const geometry = JSON.stringify([rect, bubble, width, height, viewport]);
      if (geometry !== lastGeometry) {
        lastGeometry = geometry;
        dialog.style.left = `${Math.round(bubble.x)}px`;
        dialog.style.top = `${Math.round(bubble.y)}px`;
        dialog.dataset.placement = bubble.side;
        mask.dataset.positioned = "true";
      }
    }
    function schedule() { if (!stopped && !frame) frame = requestAnimationFrame(update); }
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    window.visualViewport?.addEventListener("resize", schedule);
    schedule();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observeSize?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      target?.classList.remove("cj-onboarding-target");
    };
  }
  window.CJOnboarding = { follow };
})();
