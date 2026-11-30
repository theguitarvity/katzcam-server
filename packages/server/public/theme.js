// Applied before the page is drawn, so it does not flash. Dark unless this
// device chose otherwise.
(() => {
  const NAMES = { dark: 'Escuro', light: 'Claro', auto: 'Automático' };
  const KEY = 'katzcam.theme';
  const read = () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null; // storage may be blocked
    }
  };
  let theme = NAMES[read()] ? read() : 'dark';
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    for (const label of document.querySelectorAll('[data-theme-name]')) label.textContent = `Tema: ${NAMES[theme]}`;
  };
  apply();
  addEventListener('DOMContentLoaded', () => {
    apply();
    for (const button of document.querySelectorAll('[data-theme-next]')) {
      button.onclick = () => {
        const order = Object.keys(NAMES);
        theme = order[(order.indexOf(theme) + 1) % order.length];
        try {
          localStorage.setItem(KEY, theme);
        } catch {}
        apply();
      };
    }
  });
})();
