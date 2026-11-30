// TV mode (?tv, used by the television app): cameras only, driven by a remote.
//   on the list:  arrows choose, OK opens, Back leaves the app
//   watching:     arrows move the camera, OK changes lens, Back returns
import { step } from './app.js';

const $ = id => document.getElementById(id);
const KEYS = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 461: 'back', 27: 'back' };

if (new URLSearchParams(location.search).has('tv')) start();

function start() {
  document.documentElement.classList.add('tv');
  const visible = node => node.getClientRects().length > 0;
  const watching = () => !document.querySelector('[data-view="live"]').hidden && !$('app').hidden;
  const choices = () =>
    [...document.querySelectorAll($('app').hidden ? '.login:not([hidden]) input, .login:not([hidden]) button, .theme-corner' : '[data-view="cameras"] .card.camera')].filter(visible);

  // Something is always chosen, or the arrows would have nowhere to start.
  const settle = () => {
    if (watching()) return;
    // never the theme button by itself: the sign-in fields may still be coming
    const list = choices().filter(node => !node.classList.contains('theme-corner'));
    if (list.length && !choices().includes(document.activeElement)) list[0].focus();
  };
  new MutationObserver(settle).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  settle();

  /** The nearest choice in that direction on screen. */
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
    ahead?.node.focus();
    ahead?.node.scrollIntoView({ block: 'nearest' });
  }

  function nextLens() {
    if ($('lenses').hidden) return;
    const chips = [...$('lenses').querySelectorAll('[data-lens]')];
    chips[(chips.findIndex(chip => chip.classList.contains('on')) + 1) % chips.length].click();
  }

  addEventListener('keydown', event => {
    const key = KEYS[event.keyCode];
    if (!key) return;
    if (watching()) {
      event.preventDefault();
      if (key === 'back') return $('back').click();
      if (event.repeat) return; // one press, one step: nothing keeps the motor running
      return key === 'ok' ? nextLens() : step(key);
    }
    if (key === 'back') {
      event.preventDefault();
      // On another page the menu is out of reach: go home first.
      if (!$('app').hidden && document.querySelector('[data-view="cameras"]').hidden) return document.querySelector('[data-page="cameras"]').click();
      return window.close();
    }
    // OK on a button or field does what the browser already does.
    if (key === 'ok') return;
    // Left and right move the cursor inside a text field.
    if (document.activeElement?.tagName === 'INPUT' && (key === 'left' || key === 'right')) return;
    event.preventDefault();
    move(key);
  });
}
