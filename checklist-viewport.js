/* Keep the checklist editor within the iOS visual viewport, not behind the keyboard. */
(function () {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  const selector = '.note-checklist-screen .ne-scroll .citem input';
  let frame = 0;
  function updateViewport() {
    if (viewport && viewport.height > 0) {
      root.style.setProperty('--checklist-viewport-height', viewport.height + 'px');
      root.style.setProperty('--checklist-viewport-top', viewport.offsetTop + 'px');
    } else {
      root.style.removeProperty('--checklist-viewport-height');
      root.style.removeProperty('--checklist-viewport-top');
    }
  }
  function revealActive() {
    const input = document.activeElement;
    if (!input || !input.matches(selector)) return;
    const row = input.closest('.citem'), scroll = input.closest('.ne-scroll');
    if (!row || !scroll) return;
    const visible = scroll.getBoundingClientRect(), rect = row.getBoundingClientRect();
    const margin = 8;
    // Scroll only this editor; never the page, other tabs or the keyboard.
    const upper = visible.top + margin, lower = visible.bottom - margin;
    let dy = 0;
    if (rect.bottom > lower) dy = rect.height > lower-upper ? rect.top-upper : rect.bottom-lower;
    else if (rect.top < upper) dy = rect.top-upper;
    if (Math.abs(dy) > 1) scroll.scrollTop += dy;
  }
  function scheduleReveal() {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { frame = 0; revealActive(); });
    });
  }
  function resize() { updateViewport(); scheduleReveal(); }
  document.addEventListener('focusin', e => {
    if (e.target.matches(selector)) { updateViewport(); scheduleReveal(); }
  });
  window.addEventListener('resize', resize);
  if (viewport) {
    viewport.addEventListener('resize', resize);
    // Safari may pan the visual viewport to the cursor. Follow its position
    // without forcing a scroll after the user's manual list gesture.
    viewport.addEventListener('scroll', updateViewport);
  }
  updateViewport();
  window.OrganizerChecklistViewport = {
    focusItem(key) {
      const editor = document.querySelector('.note-checklist-screen');
      if (!editor) return;
      const input = Array.from(editor.querySelectorAll('.citem input[data-k]')).find(el => el.dataset.k === String(key));
      if (input) {
        try { input.focus({preventScroll: true}); } catch (_) { input.focus(); }
        updateViewport(); scheduleReveal();
      }
    }
  };
})();
