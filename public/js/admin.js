/* Shared management navigation and modal focus behavior. */
(function () {
  'use strict';
  let returnFocus = null;
  window.RollAdmin = {
    activateModal(modal) {
      returnFocus = document.activeElement;
      const shell = document.querySelector('.setup-shell'); if (shell) shell.inert = true;
      modal.onkeydown = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); document.getElementById('closeModal').click(); }
        if (event.key === 'Tab') {
          const controls = [...modal.querySelectorAll('input,select,button')].filter((el) => !el.disabled);
          const first = controls[0], last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      };
    },
    closeModal() { const shell = document.querySelector('.setup-shell'); if (shell) shell.inert = false; if (returnFocus) returnFocus.focus(); }
  };
  const links = [...document.querySelectorAll('nav a[href^="#"]')];
  const sections = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  function activate(id) {
    for (const a of links) { const active = a.getAttribute('href') === '#' + id; a.classList.toggle('active', active); if (active) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); }
  }
  for (const a of links) a.addEventListener('click', () => {
    const section = document.querySelector(a.getAttribute('href')), details = section && section.querySelector('details');
    if (details) details.open = true; if (section) activate(section.id);
  });
  if ('IntersectionObserver' in window) {
    const visible = new Set();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) { if (entry.isIntersecting) visible.add(entry.target); else visible.delete(entry.target); }
      const first = sections.find((s) => visible.has(s)); if (first) activate(first.id);
    }, { rootMargin: '-5% 0px -45% 0px' });
    sections.forEach((s) => observer.observe(s));
  }
})();
