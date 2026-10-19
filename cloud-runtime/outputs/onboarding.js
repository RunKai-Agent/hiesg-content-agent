/* Keep guide geometry separate from login state and report editing. */
(() => {
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" };

  function visibleBounds(target, viewport) {
    if (!target?.isConnected || !target.getClientRects().length) return null;
    const rect = target.getBoundingClientRect();
    const bounds = { left: Math.max(rect.left, viewport.left), top: Math.max(rect.top, viewport.top), right: Math.min(rect.right, viewport.right), bottom: Math.min(rect.bottom, viewport.bottom) };
    for (let parent = target.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent), clip = parent.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { bounds.left = Math.max(bounds.left, clip.left); bounds.right = Math.min(bounds.right, clip.right); }
      if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { bounds.top = Math.max(bounds.top, clip.top); bounds.bottom = Math.min(bounds.bottom, clip.bottom); }
    }
    if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return null;
    return { left: Math.max(viewport.left + 3, bounds.left - 6), top: Math.max(viewport.top + 3, bounds.top - 6), right: Math.min(viewport.right - 3, bounds.right + 6), bottom: Math.min(viewport.bottom - 3, bounds.bottom + 6) };
  }

  function place(rect, width, height, viewport, preferred) {
    const margin = 12, gap = 28;
    const room = { top: rect.top - viewport.top - gap - margin, bottom: viewport.bottom - rect.bottom - gap - margin, left: rect.left - viewport.left - gap - margin, right: viewport.right - rect.right - gap - margin };
    const order = [...new Set([preferred, opposite[preferred], "bottom", "top", "right", "left"])];
    const side = order.find(candidate => room[candidate] >= (["left", "right"].includes(candidate) ? width : height))
      || ["bottom", "top"].sort((a, b) => room[b] - room[a])[0];
    const middleX = (rect.left + rect.right) / 2, middleY = (rect.top + rect.bottom) / 2;
    const x = side === "left" ? rect.left - gap - width : side === "right" ? rect.right + gap : middleX - width / 2;
    const y = side === "top" ? rect.top - gap - height : side === "bottom" ? rect.bottom + gap : middleY - height / 2;
    return { side, x: clamp(x, viewport.left + margin, viewport.right - margin - width), y: clamp(y, viewport.top + margin, viewport.bottom - margin - height) };
  }

  function arrowPath(rect, bubble, width, height) {
    const centerX = (rect.left + rect.right) / 2, centerY = (rect.top + rect.bottom) / 2;
    let startX, startY, endX, endY;
    if (bubble.side === "left" || bubble.side === "right") {
      startX = bubble.side === "left" ? bubble.x + width : bubble.x;
      startY = clamp(centerY, bubble.y + 24, bubble.y + height - 24);
      endX = bubble.side === "left" ? rect.left - 3 : rect.right + 3;
      endY = clamp(startY, rect.top + 4, rect.bottom - 4);
    } else {
      startX = clamp(centerX, bubble.x + 24, bubble.x + width - 24);
      startY = bubble.side === "top" ? bubble.y + height : bubble.y;
      endX = clamp(startX, rect.left + 4, rect.right - 4);
      endY = bubble.side === "top" ? rect.top - 3 : rect.bottom + 3;
    }
    return `M ${startX} ${startY} L ${endX} ${endY}`;
  }

  function follow(mask, resolveTarget, preferred = "bottom") {
    const dialog = mask.querySelector(".cj-onboarding-dialog");
    if (!dialog) return () => {};
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("cj-onboarding-spotlight");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<defs><marker id="cjOnboardingArrowHead" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M1 1 L6 4 L1 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></marker></defs><path class="cj-onboarding-shade" fill-rule="evenodd"/><rect class="cj-onboarding-focus" rx="4"/><path class="cj-onboarding-arrow" marker-end="url(#cjOnboardingArrowHead)"/>';
    mask.prepend(svg);
    const shade = svg.querySelector(".cj-onboarding-shade"), focus = svg.querySelector(".cj-onboarding-focus"), arrow = svg.querySelector(".cj-onboarding-arrow");
    let target = null, frame = 0, trackingUntil = 0, stopped = false, lastGeometry = "";
    const observeSize = new ResizeObserver(() => schedule());
    observeSize.observe(dialog);

    function update(now) {
      frame = 0;
      if (stopped || !mask.isConnected) return;
      const next = resolveTarget();
      if (next !== target) {
        if (target) { target.classList.remove("cj-onboarding-target"); observeSize.unobserve(target); }
        target = next;
        if (target) { target.classList.add("cj-onboarding-target"); observeSize.observe(target); }
      }
      const visual = window.visualViewport;
      const viewport = { left: visual?.offsetLeft || 0, top: visual?.offsetTop || 0 };
      viewport.right = viewport.left + (visual?.width || window.innerWidth);
      viewport.bottom = viewport.top + (visual?.height || window.innerHeight);
      const rect = visibleBounds(target, viewport), width = dialog.offsetWidth, height = dialog.offsetHeight;
      const bubble = rect ? place(rect, width, height, viewport, preferred) : { x: viewport.left + (viewport.right - viewport.left - width) / 2, y: viewport.top + 12, side: "bottom" };
      const geometry = JSON.stringify([rect, bubble, width, height, viewport]);
      if (geometry !== lastGeometry) {
        lastGeometry = geometry;
        svg.setAttribute("viewBox", `0 0 ${window.innerWidth} ${window.innerHeight}`);
        shade.setAttribute("d", `M0 0H${window.innerWidth}V${window.innerHeight}H0Z${rect ? `M${rect.left} ${rect.top}H${rect.right}V${rect.bottom}H${rect.left}Z` : ""}`);
        dialog.style.left = `${bubble.x}px`;
        dialog.style.top = `${bubble.y}px`;
        dialog.dataset.placement = bubble.side;
        focus.style.display = arrow.style.display = rect ? "" : "none";
        if (rect) {
          focus.setAttribute("x", rect.left); focus.setAttribute("y", rect.top);
          focus.setAttribute("width", rect.right - rect.left); focus.setAttribute("height", rect.bottom - rect.top);
          arrow.setAttribute("d", arrowPath(rect, bubble, width, height));
        }
        mask.dataset.positioned = "true";
      }
      if (now < trackingUntil) schedule();
    }
    function schedule() { if (!stopped && !frame) frame = requestAnimationFrame(update); }
    function followTransition() { trackingUntil = performance.now() + 500; schedule(); }
    const app = document.querySelector("#app");
    const observeTree = new MutationObserver(schedule);
    if (app) observeTree.observe(app, { childList: true, subtree: true });
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    app?.addEventListener("transitionrun", followTransition, true);
    followTransition();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observeSize.disconnect(); observeTree.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      app?.removeEventListener("transitionrun", followTransition, true);
      target?.classList.remove("cj-onboarding-target");
      svg.remove();
    };
  }
  window.CJOnboarding = { follow };
})();
