// Applies the theme picked in the top bar (src/theme.ts, ADR 56) before the page is first drawn, so a
// visitor who chose one never sees the system's light or dark flash first. A plain blocking script
// from this origin, because the CSP (script-src 'self') allows no inline one. Keep the key and the
// names in step with THEME_KEY and THEMES in src/theme.ts; 'auto' is stored as no key at all.
(function () {
  try {
    var theme = localStorage.getItem('ui-theme');
    if (theme === 'light' || theme === 'dark' || theme === 'crt') {
      document.documentElement.dataset.theme = theme;
    }
  } catch (e) {
    // storage unavailable: the system's theme applies
  }
})();
