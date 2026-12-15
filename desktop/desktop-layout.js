// Desktop 1.0: keyboard support, settings navigation, and save feedback.
// The application state and persistence remain in the tested upstream core.
function desktopSettingsJump(label) {
  const content = document.querySelector('.desktop-settings-content');
  const section = [...(content?.querySelectorAll('.group') || [])].find(el => el.textContent.trim() === label);
  if (section) section.scrollIntoView({block:'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
}
function desktopSavedFx(kind, id) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const card = [...document.querySelectorAll('[data-organizer-entry]')].find(el => el.dataset.organizerEntry === kind + ':' + id);
    if (!card) return;
    card.classList.remove('desktop-saved');
    void card.offsetWidth;
    card.classList.add('desktop-saved');
    setTimeout(() => card.classList.remove('desktop-saved'), 850);
  }));
}
