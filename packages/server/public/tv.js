// TV mode (?tv, used by the television app): cameras only, driven by a remote.
//   on the list:  arrows choose, OK or a number opens, Back leaves the app
//   watching:     left/right (or CH) other camera, up/down other lens,
//                 OK starts moving the camera, red sound, Back returns
//   moving:       arrows move one step, OK or Back stops moving
import { api, busy, el, otherCamera, renameCamera, show, step, toast } from './app.js';

const $ = id => document.getElementById(id);
const KEYS = {
  37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 461: 'back', 27: 'back',
  33: 'right', 34: 'left', // channel up and down
  403: 'sound', 404: 'move', 405: 'lens', // red, green, yellow
};
const HINT_MS = 6000;
/** What this television prefers; storage may be missing. */
const prefer = {
  get(name, fallback) {
    try {
      return localStorage.getItem(`katzcam.tv.${name}`) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(name, value) {
    try {
      localStorage.setItem(`katzcam.tv.${name}`, value);
    } catch {}
  },
};

if (new URLSearchParams(location.search).has('tv')) start();

function start() {
  document.documentElement.classList.add('tv');
  const hint = document.querySelector('.tv-hint');
  const visible = node => node.getClientRects().length > 0;
  const watching = () => !document.querySelector('[data-view="live"]').hidden && !$('app').hidden;
  const IN_APP = '#tv-menu button, main section:not([hidden]) .card.camera, main section:not([hidden]) .tv-panel button, main section:not([hidden]) .tv-panel input';
  const choices = () =>
    [...document.querySelectorAll($('app').hidden ? '.login:not([hidden]) input, .login:not([hidden]) button, .theme-corner' : IN_APP)].filter(visible);

  let moving = false;
  let fading = null;
  const say = text => {
    hint.textContent = text;
    hint.classList.toggle('show', moving || prefer.get('hint', 'yes') === 'yes');
    clearTimeout(fading);
    // While moving, the reminder stays: the arrows mean something else.
    if (!moving) fading = setTimeout(() => hint.classList.remove('show'), HINT_MS);
  };
  const tell = () =>
    say(
      moving
        ? 'MOVENDO · setas movem a câmera · OK ou Voltar termina'
        : `${$('live-name').textContent} · ◀ ▶ outra câmera · ▲ ▼ outra lente · OK mover · vermelho som · Voltar`,
    );

  // Something is always chosen, or the arrows would have nowhere to start.
  let wasWatching = false;
  let pressed = false;
  const settle = () => {
    if (watching()) {
      if (!wasWatching) {
        wasWatching = true;
        document.activeElement?.blur();
        tell();
      }
      return;
    }
    wasWatching = moving = false;
    // never the theme button by itself: the sign-in fields may still be coming;
    // in the app a camera or a field comes before the menu
    const all = choices().filter(node => !node.classList.contains('theme-corner'));
    const list = [...all.filter(node => !node.closest('#tv-menu')), ...($('app').hidden ? [] : all)];
    // The cameras arrive after the menu: until a key is pressed, move on to them.
    const waiting = !pressed && document.activeElement?.closest('#tv-menu') && list[0] && !list[0].closest('#tv-menu');
    if (list.length && (waiting || !choices().includes(document.activeElement))) list[0].focus();
    openLast();
  };
  // Straight to the camera watched last, once per start of the app.
  let restored = false;
  function openLast() {
    if (restored || prefer.get('last', 'no') !== 'yes') return;
    const card = document.querySelector(`.card.camera[data-id="${CSS.escape(prefer.get('camera', ''))}"]`);
    if (!card) return;
    restored = true;
    card.click();
  }
  document.addEventListener('click', event => {
    const card = event.target.closest?.('.card.camera');
    if (card) prefer.set('camera', card.dataset.id);
  });

  /* ---------- the menu and its pages ---------- */
  const toggles = [
    ['tv-set-last', 'last', 'no', 'Abrir direto na última câmera'],
    ['tv-set-hint', 'hint', 'yes', 'Mostrar a legenda dos botões'],
  ];
  const label = () => {
    for (const [id, name, fallback, text] of toggles) $(id).querySelector('span').textContent = `${text}: ${prefer.get(name, fallback) === 'yes' ? 'sim' : 'não'}`;
  };
  for (const [id, name, fallback] of toggles) {
    $(id).onclick = () => {
      prefer.set(name, prefer.get(name, fallback) === 'yes' ? 'no' : 'yes');
      label();
    };
  }
  async function names() {
    const reply = await api('/api/cameras');
    if (!reply.ok) return toast('Não foi possível listar as câmeras.', true);
    const rows = (await reply.json()).map(camera => {
      const input = el('input', { value: camera.name, maxLength: 60, required: true, ariaLabel: `Nome de ${camera.name}` });
      const save = el('button', { className: 'primary' }, 'Salvar');
      const row = el('form', { className: 'row' }, input, save);
      row.onsubmit = event => {
        event.preventDefault();
        busy(save, async () => {
          await renameCamera(camera.id, input.value.trim());
          toast('Nome salvo.');
        });
      };
      return row;
    });
    $('tv-names').replaceChildren(...rows);
    rows[0]?.querySelector('input').focus();
  }
  const actions = {
    cameras: () => show('cameras'),
    refresh: () => (show('cameras'), $('cameras-refresh').click()),
    'tv-rename': () => (show('tv-rename'), names()),
    'tv-settings': () => {
      label();
      $('tv-about').textContent = `Conectado como ${$('me-name').textContent} em ${location.host}`;
      show('tv-settings');
    },
    logout: () => $('logout').click(),
    quit: () => window.close(),
  };
  for (const button of document.querySelectorAll('[data-tv]')) {
    button.onclick = () => {
      pressed = false; // a new page: its first choice is picked again
      actions[button.dataset.tv]();
      // Back to the page, which also closes the menu.
      setTimeout(settle, 100);
    };
  }

  new MutationObserver(settle).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  settle();

  /** The nearest choice in that direction; failing that, the one before or after. */
  function move(direction) {
    const list = choices();
    const from = document.activeElement;
    if (!list.includes(from)) return list[0]?.focus();
    const centre = node => {
      const box = node.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    };
    const here = centre(from);
    const [axis, sign] = { left: ['x', -1], right: ['x', 1], up: ['y', -1], down: ['y', 1] }[direction];
    const other = axis === 'x' ? 'y' : 'x';
    const ahead = list
      .filter(node => node !== from)
      .map(node => ({ node, at: centre(node) }))
      .filter(({ at }) => (at[axis] - here[axis]) * sign > 4)
      .map(({ node, at }) => ({ node, cost: Math.abs(at[axis] - here[axis]) + 3 * Math.abs(at[other] - here[other]) }))
      .sort((a, b) => a.cost - b.cost)[0];
    // Past the last one of a row goes on to the next; the menu stays put sideways.
    if (!ahead && from.closest('#tv-menu') && axis === 'x') return;
    // Wrapping stays on the same side: cards among cards, the menu among its entries.
    const same = list.filter(node => !node.closest('#tv-menu') === !from.closest('#tv-menu'));
    const next = ahead?.node ?? same[(same.indexOf(from) + sign + same.length) % same.length];
    next.focus();
    next.scrollIntoView({ block: 'nearest' });
  }

  function changeLens(delta) {
    if ($('lenses').hidden) return say('Esta câmera tem uma lente só.');
    const chips = [...$('lenses').querySelectorAll('[data-lens]')];
    const next = chips[(chips.findIndex(chip => chip.classList.contains('on')) + delta + chips.length) % chips.length];
    next.click();
    say(next.textContent);
  }

  function startMoving() {
    // Only the lower lens has a motor on two-lens cameras: go to it.
    if ($('ptz').hidden && !$('lenses').hidden) $('lenses').querySelector('[data-lens="bottom"]').click();
    if ($('ptz').hidden) return say($('locked').textContent || 'Esta câmera não se move.');
    moving = true;
    tell();
  }

  function watchingKey(key, repeat) {
    if (repeat) return; // one press, one step: nothing keeps the motor running
    if (moving) {
      if (key === 'back' || key === 'ok' || key === 'move') {
        moving = false;
        return tell();
      }
      if (['left', 'right', 'up', 'down'].includes(key)) step(key);
      return;
    }
    if (key === 'back') return $('back').click();
    if (key === 'ok' || key === 'move') return startMoving();
    if (key === 'left' || key === 'right') {
      if (!otherCamera(key === 'right' ? 1 : -1)) return say('Só há esta câmera.');
      return tell();
    }
    if (key === 'up' || key === 'down') return changeLens(key === 'down' ? 1 : -1);
    if (key === 'lens') return changeLens(1);
    if (key === 'sound') {
      if ($('sound').hidden) return say('Esta câmera não tem som.');
      $('sound').click();
      say($('sound').classList.contains('on') ? 'Som ligado' : 'Som desligado');
    }
  }

  addEventListener('keydown', event => {
    pressed = true;
    const number = event.keyCode >= 49 && event.keyCode <= 57 ? event.keyCode - 48 : 0;
    const typing = document.activeElement?.tagName === 'INPUT';
    if (number && !typing && !$('app').hidden) {
      const card = document.querySelectorAll('[data-view="cameras"] .card.camera')[number - 1];
      if (card && !watching()) card.click();
      return;
    }
    const key = KEYS[event.keyCode];
    if (!key) return;
    if (watching()) {
      event.preventDefault();
      return watchingKey(key, event.repeat);
    }
    if (key === 'back') {
      event.preventDefault();
      // On another page the menu is out of reach: go home first.
      if (!$('app').hidden && document.querySelector('[data-view="cameras"]').hidden) return document.querySelector('[data-page="cameras"]').click();
      return window.close();
    }
    // OK on a button or field does what the browser already does.
    if (!['left', 'right', 'up', 'down'].includes(key)) return;
    // Left and right move the cursor inside a text field.
    if (typing && (key === 'left' || key === 'right')) return;
    event.preventDefault();
    move(key);
  });
}
