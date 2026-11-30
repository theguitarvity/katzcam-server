// "Sign in with the phone": shows a QR the KatzCam app opens, then waits for the
// approval. The secret stays in this page; the QR carries only the code.
import { drawQr } from './qr.js';

const $ = id => document.getElementById(id);
const POLL_MS = 2000;
let round = 0; // a newer round or leaving the screen ends the older one

async function show() {
  const mine = ++round;
  const here = () => mine === round && !$('login').hidden;
  $('pair').hidden = false;
  $('pair-open').hidden = true;
  $('pair-status').textContent = 'Gerando o código…';
  try {
    const reply = await fetch('/api/pair', { method: 'POST' });
    if (!reply.ok) throw new Error();
    const { code, secret, check, seconds } = await reply.json();
    drawQr($('pair-qr'), `katzcam://pair?server=${encodeURIComponent(location.origin)}&code=${code}`);
    $('pair-check').textContent = check;
    $('pair-status').textContent = 'Aponte a câmera do celular e abra no app KatzCam.';
    const until = Date.now() + seconds * 1000;
    while (here() && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
      if (!here()) return;
      const answer = await fetch('/api/pair/collect', { method: 'POST', body: JSON.stringify({ secret }) });
      if (answer.status === 204) return location.reload();
      if (answer.status !== 202) break;
    }
    if (here()) show(); // expired: a fresh one
  } catch {
    if (here()) $('pair-status').textContent = 'Não foi possível gerar o código.';
    $('pair-open').hidden = false;
  }
}

function hide() {
  round++;
  $('pair').hidden = true;
  $('pair-open').hidden = false;
}

$('pair-open').onclick = show;
$('pair-close').onclick = hide;
// The television has no keyboard worth typing on: the code is shown at once.
const television = new URLSearchParams(location.search).has('tv');
const follow = () => ($('login').hidden ? hide() : television && $('pair').hidden && show());
new MutationObserver(follow).observe($('login'), { attributes: true, attributeFilter: ['hidden'] });
follow();
