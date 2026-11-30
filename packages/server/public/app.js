const $ = id => document.getElementById(id);
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/* ---------- feedback ---------- */
let waiting = 0;
const SVG = 'http://www.w3.org/2000/svg';
/** One of the drawings defined at the top of index.html. */
export function icon(name) {
  const node = document.createElementNS(SVG, 'svg');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  node.setAttribute('class', 'icon');
  node.setAttribute('aria-hidden', 'true');
  node.append(use);
  return node;
}

export async function api(path, options) {
  // Streams and the joystick have their own feedback: no bar for them.
  const quiet = /\/(video|audio|ptz|talk|preview)(\?|$)/.test(path);
  if (!quiet && ++waiting) $('progress').classList.add('on');
  try {
    const reply = await fetch(path, options);
    if (reply.status === 401 && path !== '/api/login') showLogin();
    return reply;
  } finally {
    if (!quiet && !--waiting) $('progress').classList.remove('on');
  }
}

export function toast(message, failed = false) {
  const node = el('div', { className: failed ? 'toast fail' : 'toast', textContent: message });
  $('toasts').append(node);
  setTimeout(() => node.remove(), 4000);
}

/** The button spins and cannot be pressed again while the action runs. */
export async function busy(button, action) {
  if (button.disabled) return;
  button.disabled = true;
  button.classList.add('busy');
  try {
    return await action();
  } catch (error) {
    toast(error.message === 'Failed to fetch' ? 'Sem resposta do servidor.' : error.message, true);
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}
const failure = async reply => (await reply.json().catch(() => ({}))).error ?? `erro ${reply.status}`;

/** The line under the picture, and the spinner over it while something is on its way. */
function videoStatus(text, loading = false) {
  if ($('status').textContent !== (loading ? '' : text)) $('status').textContent = loading ? '' : text;
  $('video-loading').hidden = !loading;
  if (loading) $('video-loading-text').textContent = text;
}

/* ---------- menu on narrow screens ---------- */
function menu(open) {
  $('app').classList.toggle('menu-open', open);
  document.body.classList.toggle('no-scroll', open);
  $('menu').setAttribute('aria-expanded', String(open));
}
$('menu').onclick = () => menu(true);
$('scrim').onclick = () => menu(false);
addEventListener('keydown', event => event.key === 'Escape' && menu(false));
matchMedia('(min-width: 901px)').addEventListener('change', () => menu(false));

/* ---------- navigation ---------- */
const TITLES = { 'tv-rename': 'Renomear', 'tv-settings': 'Configurações', cameras: 'Câmeras', live: 'Ao vivo', people: 'Pessoas e grupos', connect: 'Conectar câmera', security: 'Segurança' };
export function show(view) {
  menu(false);
  $('page-title').textContent = TITLES[view];
  scrollTo(0, 0);
  if (view !== 'live') closeLive();
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== view;
  for (const nav of document.querySelectorAll('.nav')) nav.classList.toggle('on', nav.dataset.page === (view === 'live' ? 'cameras' : view));
  if (view === 'cameras') loadCameras();
  dispatchEvent(new CustomEvent('katzcam:view', { detail: view }));
}
for (const nav of document.querySelectorAll('[data-page]')) nav.onclick = () => show(nav.dataset.page);

function showLogin() {
  menu(false);
  closeLive();
  $('app').hidden = true;
  $('new-password').hidden = true;
  $('login').hidden = false;
}
$('login').onsubmit = event => {
  event.preventDefault();
  busy($('login').querySelector('button'), async () => {
    $('login-error').textContent = '';
    const reply = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: $('login-user').value, password: $('login-password').value }) });
    if (!reply.ok) return ($('login-error').textContent = await failure(reply));
    $('login-password').value = '';
    await start();
  });
};

/* ---------- who is signed in ---------- */
let me = null;
async function start() {
  const reply = await api('/api/me');
  if (!reply.ok) return;
  me = await reply.json();
  $('new-password').hidden = !me.mustChangePassword;
  // With a temporary password the server refuses everything else.
  if (me.mustChangePassword) {
    $('login').hidden = $('app').hidden = true;
    return;
  }
  $('me-name').textContent = me.username;
  // The server enforces this; here it only keeps the screen honest.
  for (const node of document.querySelectorAll('[data-admin]')) node.hidden = me.role !== 'admin';
  $('login').hidden = true;
  $('app').hidden = false;
  show('cameras');
}
$('logout').onclick = async () => {
  await api('/api/logout', { method: 'POST' });
  showLogin();
};
$('new-password').onsubmit = event => {
  event.preventDefault();
  const target = event.target;
  const form = new FormData(target);
  const [current, next, again] = ['current', 'next', 'again'].map(name => form.get(name));
  const fail = text => ($('new-password-error').textContent = text);
  if (next !== again) return fail('As senhas novas não conferem.');
  busy(target.querySelector('.primary'), async () => {
    const reply = await api('/api/password', { method: 'POST', body: JSON.stringify({ current, next }) });
    if (!reply.ok) return fail(await failure(reply));
    target.reset();
    fail('');
    await start();
    toast('Senha definida.');
  });
};
$('new-password-leave').onclick = () => $('logout').onclick();
$('change-password').onclick = async () => {
  const current = prompt('Senha atual');
  const next = current && prompt('Nova senha (8 caracteres ou mais)');
  if (!next) return;
  busy($('change-password'), async () => {
    const reply = await api('/api/password', { method: 'POST', body: JSON.stringify({ current, next }) });
    toast(reply.ok ? 'Senha trocada.' : await failure(reply), !reply.ok);
  });
};

/* ---------- cameras ---------- */
let listed = []; // the cameras on the list, in its order

/** Opens the camera before or after the one being watched; false if there is no other. */
export function otherCamera(delta) {
  const at = listed.findIndex(camera => camera.id === live?.camera.id);
  if (at < 0 || listed.length < 2) return false;
  openLive(listed[(at + delta + listed.length) % listed.length]);
  return true;
}
const hhmm = time => new Date(time).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

async function loadCameras(again = false) {
  if (!$('camera-list').childElementCount) $('camera-list').replaceChildren(...[1, 2, 3].map(() => el('div', { className: 'skeleton' })));
  const reply = await api('/api/cameras');
  if (!reply.ok) return toast('Não foi possível listar as câmeras.', true);
  const cameras = await reply.json();
  listed = cameras;
  const cards = cameras.map(camera => cameraCard(camera));
  $('camera-list').replaceChildren(
    ...cards.map(card => card.node),
    ...(me?.role === 'admin'
      ? [el('button', { className: 'card add', onclick: () => show('connect') }, el('strong', {}, icon('plus'), ' Conectar câmera'), el('span', { className: 'muted', textContent: cameras.length ? 'adicionar outra' : 'comece por aqui' }))]
      : cameras.length ? [] : [el('p', { className: 'muted', textContent: 'Nenhuma câmera foi compartilhada com você ainda.' })]),
  );
  $('cameras-refresh').hidden = !cameras.length;
  await Promise.all(cards.map(card => card.look(again)));
}

/** A card with the camera's still picture and whether it answers. */
function cameraCard(camera) {
  const picture = el('canvas', { width: 640, height: 360, className: 'thumb' });
  const note = el('span', { className: 'thumb-note', textContent: 'Buscando imagem…' });
  const dot = el('span', { className: 'dot', title: 'verificando' });
  const when = el('span', { className: 'muted when', textContent: 'conectando…' });
  const frame = el('div', { className: 'thumb-box loading' }, picture, note);
  const node = el(
    'button',
    { className: 'card camera', onclick: () => openLive(camera) },
    frame,
    el('div', { className: 'card-info' }, dot, el('strong', { textContent: camera.name }), when),
  );
  const look = async again => {
    frame.classList.add('loading');
    try {
      let codec = await pickCodec(), reply, data, drawn = false;
      // A picture this browser cannot draw is asked for again in the next format.
      for (const name of ORDER.slice(ORDER.indexOf(codec))) {
        const query = new URLSearchParams([...(again ? [['again', '1']] : []), ...(name === 'hevc' ? [] : [['codec', name]])]);
        reply = await api(`/api/cameras/${camera.id}/preview?${query}`);
        if (!reply.ok) throw new Error();
        data = new Uint8Array(await reply.arrayBuffer());
        drawn = data.length > 0 && (await still(picture, data, name).catch(() => false));
        if (drawn || !data.length) break;
      }
      const online = reply.headers.get('x-camera-online') === 'true';
      const takenAt = Number(reply.headers.get('x-taken-at'));
      dot.className = `dot ${online ? 'online' : 'offline'}`;
      dot.title = online ? 'online' : 'sem resposta';
      note.hidden = drawn;
      note.textContent = data.length && !drawn ? 'Este navegador não mostra a imagem' : 'Sem imagem por enquanto';
      when.textContent = !online ? 'sem resposta' : drawn ? `online · imagem das ${hhmm(takenAt)}` : 'online';
    } catch {
      note.textContent = 'Sem imagem por enquanto';
      when.textContent = 'sem informação';
    }
    frame.classList.remove('loading');
  };
  node.dataset.id = camera.id;
  return { node, look };
}

/** Draws one picture. A stacked one is two lenses: the card shows the top one. */
async function still(target, data, codec) {
  let drawn = false;
  const show = frame => {
    const width = frame.displayWidth ?? frame.width, height = frame.displayHeight ?? frame.height;
    const shown = height > width ? height / 2 : height;
    Object.assign(target, { width, height: shown });
    target.getContext('2d').drawImage(frame, 0, 0, width, height);
    frame.close();
    drawn = true;
  };
  if (codec === 'jpeg') {
    show(await createImageBitmap(new Blob([data], { type: 'image/jpeg' })));
    return drawn;
  }
  if (!window.VideoDecoder) return false;
  const decoder = new VideoDecoder({ output: show, error: () => {} });
  decoder.configure(CODECS[codec]);
  decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }));
  await decoder.flush();
  decoder.close();
  return drawn;
}

/* ---------- connect wizard ---------- */
let pending = null;

// Each line of a streamed answer, as it arrives.
async function eachLine(reply, handle) {
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
    const lines = text.split('\n');
    text = lines.pop();
    for (const line of lines.filter(Boolean)) handle(JSON.parse(line));
  }
}

$('discover').onclick = async () => {
  const button = $('discover'), status = $('discover-status'), list = $('discovered');
  button.disabled = true;
  button.classList.add('busy');
  list.replaceChildren();
  status.textContent = 'Procurando, leva alguns segundos…';
  try {
    const saved = await (await api('/api/cameras')).json();
    const reply = await api('/api/discover', { method: 'POST' });
    if (!reply.ok) throw new Error();
    let count = 0;
    await eachLine(reply, ({ found }) => {
      if (!found) return;
      count++;
      const known = saved.find(camera => camera.host === found.host);
      list.append(
        el('button', {
          type: 'button',
          className: 'chip',
          textContent: known ? `${found.host} · já salva como ${known.name}` : found.host,
          onclick: () => {
            $('connect-form').elements.host.value = found.host;
            $('connect-form').elements.password.focus();
          },
        }),
      );
    });
    status.textContent = count ? 'Toque no endereço para usar.' : 'Nada encontrado. Confira se a câmera está ligada na mesma rede, ou digite o IP.';
  } catch {
    status.textContent = 'A busca falhou. Digite o IP.';
  }
  button.disabled = false;
  button.classList.remove('busy');
};
$('connect-form').onsubmit = event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const camera = { name: form.get('name'), host: form.get('host').trim(), user: form.get('user'), password: form.get('password') };
  busy(event.target.querySelector('button'), async () => {
    pending = null;
    $('save').hidden = true;
    const waiting = el('li', { className: 'waiting' }, el('span', { className: 'spinner' }), el('span', { textContent: 'Testando, leva cerca de um minuto…' }));
    $('checks').replaceChildren(waiting);
    try {
      const reply = await api('/api/diagnose', { method: 'POST', body: JSON.stringify({ ...camera, move: form.has('move') }) });
      if (!reply.ok) throw new Error(await failure(reply));
      await eachLine(reply, message => {
        if (!message.check) return (pending = { ...camera, capabilities: message.capabilities });
        const { result, title, detail } = message.check;
        waiting.before(el('li', { className: result }, el('b', { textContent: result }), el('span', { textContent: title }, el('small', { textContent: detail }))));
      });
    } finally {
      waiting.remove();
    }
    $('save').hidden = !pending || !$('checks').querySelector('.ok');
  });
};
$('save').onclick = () =>
  busy($('save'), async () => {
    const reply = await api('/api/cameras', { method: 'POST', body: JSON.stringify(pending) });
    if (!reply.ok) throw new Error(await failure(reply));
    pending = null;
    $('connect-form').reset();
    $('discovered').replaceChildren();
    $('discover-status').textContent = '';
    $('checks').replaceChildren();
    $('save').hidden = true;
    toast('Câmera salva.');
    show('cameras');
  });

/* ---------- what can this browser decode? ---------- */
// The cameras send H.265. When a browser cannot, the server converts: to H.264,
// or to one JPEG per picture, which any browser draws. Some (LG webOS, observed)
// say they support a format and then fail, so a failure moves to the next one.
const CODECS = {
  hevc: { codec: 'hev1.1.6.L150.B0', optimizeForLatency: true },
  h264: { codec: 'avc1.42E033', optimizeForLatency: true },
};
const ORDER = ['hevc', 'h264', 'jpeg'];
const broken = new Set();
const supported = config => VideoDecoder.isConfigSupported(config).then(answer => !!answer.supported, () => false);
async function pickCodec() {
  for (const name of ORDER) {
    if (broken.has(name)) continue;
    if (name === 'jpeg' || (window.VideoDecoder && (await supported(CODECS[name])))) return name;
  }
  return null;
}
const asking = codec => (codec === 'hevc' ? '' : `?codec=${codec}`);
const NO_DECODER = 'Este navegador não conseguiu mostrar o vídeo em nenhum formato.';

/** This format does not work here: forget it and start what was on screen again. */
function giveUp(current) {
  if (live !== current) return;
  // JPEG has nothing after it.
  if (current.codec === 'jpeg') return videoStatus(NO_DECODER);
  broken.add(current.codec);
  current.again();
}

/** Data keeps arriving and nothing is drawn: the decoder fails without saying. */
function expectPicture(current) {
  current.watch ??= setTimeout(() => !current.shown && giveUp(current), 8000);
}

/* ---------- live view ---------- */
const canvas = $('view'), ctx = canvas.getContext('2d');
let live = null; // { camera, abort }
let lens = 'top';

function closeLive() {
  playing?.abort();
  playing = null;
  if (!live) return;
  stopSound();
  stopTalk();
  hold(null);
  clearTimeout(live.watch);
  live.abort.abort();
  live.decoder?.state === 'configured' && live.decoder.close();
  live = null;
}

async function openLive(camera) {
  closeLive();
  show('live');
  $('page-title').textContent = camera.name;
  videoStatus('');
  const current = (live = { camera, abort: new AbortController(), decoder: null, waiting: true });
  $('live-name').textContent = camera.name;
  editName(false);
  stackedPicture = false;
  lockMovement(camera);
  $('sound').hidden = !camera.capabilities.sound || !camera.permissions.listen;
  $('talk').hidden = !camera.capabilities.talk || !camera.permissions.talk || !navigator.mediaDevices;
  $('lenses').hidden = true;
  $('history-live').hidden = true;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (me?.role === 'admin') {
    $('record').checked = !!camera.record;
    $('history-day').value ||= today();
    loadHistory(camera);
  }
  const codec = await pickCodec();
  if (live !== current) return; // another view was opened meanwhile
  // No stream is asked for: it would only occupy the camera.
  if (!codec) return videoStatus(NO_DECODER);
  current.codec = codec;
  current.again = () => openLive(camera);
  videoStatus('Conectando…', true);
  try {
    const reader = (await api(`/api/cameras/${camera.id}/video${asking(codec)}`, { signal: current.abort.signal })).body.getReader();
    if (live === current && !current.decoder) videoStatus('Aguardando imagem…', true);
    let buffer = new Uint8Array(0), time = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const joined = new Uint8Array(buffer.length + value.length);
      joined.set(buffer);
      joined.set(value, buffer.length);
      buffer = joined;
      while (buffer.length >= 5) {
        const length = new DataView(buffer.buffer, buffer.byteOffset).getUint32(0);
        if (buffer.length < 5 + length) break;
        expectPicture(current);
        decode(current, buffer[4], (time += 66000), buffer.slice(5, 5 + length));
        buffer = buffer.subarray(5 + length);
      }
    }
    if (live === current) videoStatus('O vídeo foi encerrado. Abra a câmera de novo.');
  } catch (error) {
    if (error.name !== 'AbortError') videoStatus(`Falha no vídeo: ${error.message}`);
  }
}

/* ---------- recordings ---------- */
let playing = null; // AbortController of the playback in progress
const pad = n => String(n).padStart(2, '0');
const today = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const clock = time => new Date(time).toLocaleTimeString('pt-BR');
const DAY_MS = 24 * 60 * 60 * 1000;

async function loadHistory(camera) {
  $('timeline').classList.add('loading');
  $('history-status').textContent = 'Carregando…';
  const reply = await api(`/api/cameras/${camera.id}/recordings`);
  $('timeline').classList.remove('loading');
  if (live?.camera !== camera) return;
  if (!reply.ok) return ($('history-status').textContent = 'Não foi possível ler as gravações.');
  const midnight = new Date(`${$('history-day').value || today()}T00:00:00`).getTime();
  const all = await reply.json();
  const day = all.filter(s => s.start >= midnight && s.start < midnight + DAY_MS);
  $('timeline').replaceChildren(
    ...day.map(segment => {
      const block = el('button', { title: `${clock(segment.start)} a ${clock(segment.end)}`, onclick: () => play(camera, day, segment) });
      block.style.left = `${(100 * (segment.start - midnight)) / DAY_MS}%`;
      block.style.width = `${(100 * (segment.end - segment.start)) / DAY_MS}%`;
      block.dataset.start = segment.start;
      return block;
    }),
  );
  const megabytes = Math.round(all.reduce((sum, s) => sum + s.bytes, 0) / 1e6);
  $('history-status').textContent = day.length
    ? `Toque na linha para assistir. Esta câmera ocupa ${megabytes} MB.`
    : camera.record ? 'Gravando. Ainda não há trechos neste dia.' : 'Nada gravado neste dia.';
}

const wait = (ms, signal) =>
  new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

/** Plays from the chosen segment to the end of the day, jumping over gaps. */
async function play(camera, segments, first) {
  const codec = await pickCodec();
  if (!codec) return ($('history-status').textContent = `A gravação continua guardada. ${NO_DECODER}`);
  closeLive();
  const abort = (playing = new AbortController());
  const current = (live = { camera, abort, codec, decoder: null, waiting: true });
  current.again = () => play(camera, segments, first);
  $('history-live').hidden = false;
  let stamp = 0;
  try {
    for (const segment of segments.slice(segments.indexOf(first))) {
      videoStatus('Carregando gravação…', true);
      const reply = await api(`/api/cameras/${camera.id}/recordings/${segment.start}${asking(codec)}`, { signal: abort.signal });
      if (!reply.ok) continue; // deleted by retention meanwhile
      const bytes = new Uint8Array(await reply.arrayBuffer());
      const view = new DataView(bytes.buffer);
      for (const block of $('timeline').children) block.classList.toggle('on', Number(block.dataset.start) === segment.start);
      const began = performance.now();
      for (let at = 0; at + 9 <= bytes.length; ) {
        const length = view.getUint32(at), offset = view.getUint32(at + 5);
        if (at + 9 + length > bytes.length) break; // still being written
        await wait(began + offset / Number($('speed').value) - performance.now(), abort.signal);
        if (abort.signal.aborted) return;
        expectPicture(current);
        decode(current, bytes[at + 4], (stamp += 66000), bytes.slice(at + 9, at + 9 + length));
        $('history-status').textContent = `Gravação de ${new Date(segment.start + offset).toLocaleString('pt-BR')}`;
        at += 9 + length;
      }
    }
    videoStatus('');
    $('history-status').textContent = 'Fim das gravações deste dia.';
  } catch (error) {
    if (error.name === 'AbortError') return;
    videoStatus('');
    $('history-status').textContent = `Falha na reprodução: ${error.message}`;
  }
}

$('record').onchange = async () => {
  const camera = live?.camera;
  if (!camera) return;
  const record = $('record').checked;
  const reply = await api(`/api/cameras/${camera.id}`, { method: 'PATCH', body: JSON.stringify({ record }) });
  if (reply.ok) camera.record = record;
  else $('record').checked = !record;
  toast(!reply.ok ? 'Não foi possível mudar a gravação.' : record ? 'Gravação ligada.' : 'Gravação desligada.', !reply.ok);
  loadHistory(camera);
};
$('history-day').onchange = () => live && loadHistory(live.camera);
$('history-refresh').onclick = () => live && busy($('history-refresh'), () => loadHistory(live.camera));
$('history-live').onclick = () => live && openLive(live.camera);

/* ---------- the camera's name ---------- */
export async function renameCamera(id, name) {
  const reply = await api(`/api/cameras/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
  if (!reply.ok) throw new Error(await failure(reply));
  // The list is drawn again with the new name the next time it is shown.
  $('camera-list').replaceChildren();
}
function editName(editing) {
  $('rename-form').hidden = !editing;
  $('live-name').hidden = editing;
  $('rename').hidden = editing || me?.role !== 'admin';
  if (!editing) return;
  const input = $('rename-form').elements.name;
  input.value = live.camera.name;
  input.focus();
  input.select();
}
$('rename').onclick = () => live && editName(true);
$('rename-cancel').onclick = () => editName(false);
$('rename-form').onsubmit = event => {
  event.preventDefault();
  const camera = live?.camera;
  const name = event.target.elements.name.value.trim();
  if (!camera || !name) return;
  busy(event.target.querySelector('.primary'), async () => {
    await renameCamera(camera.id, name);
    camera.name = name;
    $('live-name').textContent = $('page-title').textContent = name;
    editName(false);
    toast('Nome salvo.');
  });
};

/* Movement only where the camera supports it: on two-lens cameras one lens is fixed. */
let stackedPicture = false;
function lockMovement(camera = live?.camera) {
  if (!camera) return;
  const reason = !camera.permissions.move
    ? 'Você pode ver esta câmera, mas não movê-la.'
    : !camera.capabilities.ptz
    ? 'Esta câmera não se move: o diagnóstico não encontrou controle PTZ nela.'
    : stackedPicture && lens === 'top'
      ? 'A lente de cima é fixa. Nesta câmera só a de baixo tem motor.'
      : '';
  $('locked').textContent = reason;
  $('locked').hidden = !reason;
  $('ptz').hidden = !!reason;
  if (reason) hold(null);
}

function decode(current, flags, timestamp, data) {
  const key = flags & 1;
  // After a loss, hold the last picture until a clean keyframe.
  if (flags & 2) return (current.waiting = true);
  if (current.codec === 'jpeg') return paint(current, data);
  if (current.failed) return;
  const failed = () => {
    current.failed = true;
    giveUp(current);
  };
  if (!current.decoder || current.decoder.state === 'closed') {
    try {
      current.decoder = new VideoDecoder({
        output: frame => {
          current.shown = true;
          draw(frame);
        },
        error: failed,
      });
      current.decoder.configure(CODECS[current.codec]);
    } catch {
      return failed();
    }
    current.waiting = true;
  }
  if (current.waiting && !key) return;
  current.waiting = false;
  try {
    current.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data }));
  } catch {
    failed();
  }
}

/** One JPEG at a time: while one is being drawn, the newer ones are skipped. */
async function paint(current, data) {
  if (current.painting) return;
  current.painting = true;
  try {
    const picture = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
    if (live === current) {
      current.shown = true;
      draw(picture);
    } else picture.close();
  } catch {
    giveUp(current);
  }
  current.painting = false;
}

function draw(frame) {
  // a decoded video frame, or a JPEG's bitmap
  const width = frame.displayWidth ?? frame.width, height = frame.displayHeight ?? frame.height;
  const stacked = height > width; // two lenses in one frame
  if ($('lenses').hidden === stacked) $('lenses').hidden = !stacked;
  if (stacked !== stackedPicture) {
    stackedPicture = stacked;
    lockMovement();
  }
  const half = stacked && lens !== 'both';
  const target = half ? height / 2 : height;
  if (canvas.width !== width || canvas.height !== target) Object.assign(canvas, { width, height: target });
  // iOS ignores drawImage's source rectangle for a VideoFrame: shift and let it clip.
  ctx.drawImage(frame, 0, half && lens === 'bottom' ? -target : 0, width, height);
  frame.close();
  videoStatus('');
}
for (const chip of document.querySelectorAll('[data-lens]')) {
  chip.onclick = () => {
    lens = chip.dataset.lens;
    for (const other of document.querySelectorAll('[data-lens]')) other.classList.toggle('on', other === chip);
    lockMovement();
  };
}
$('back').onclick = () => show('cameras');
$('cameras-refresh').onclick = () => busy($('cameras-refresh'), () => loadCameras(true));
$('remove').onclick = async () => {
  if (!live || !confirm(`Remover ${live.camera.name}? As gravações dela também são apagadas.`)) return;
  const { id } = live.camera;
  busy($('remove'), async () => {
    const reply = await api(`/api/cameras/${id}`, { method: 'DELETE' });
    if (!reply.ok) throw new Error(await failure(reply));
    $('camera-list').replaceChildren();
    toast('Câmera removida.');
    show('cameras');
  });
};

/* ---------- joystick ---------- */
const stick = $('stick'), knob = $('knob');
let held = null, renew = null, queue = Promise.resolve();
const ptz = (camera, direction) =>
  (queue = queue.then(() => api(`/api/cameras/${camera.id}/ptz?direction=${direction}&steps=${$('steps').value}`, { method: 'POST' })).catch(() => {}));
function hold(direction) {
  if (direction === held) return;
  held = direction;
  clearInterval(renew);
  const camera = live?.camera;
  if (!camera) return;
  ptz(camera, direction ?? 'release');
  // Renewed while held, so a lost "release" cannot leave the motor running.
  if (direction) renew = setInterval(() => ptz(camera, direction), 500);
}
/** One tap of movement, for a remote control: it stops by itself. */
export function step(direction) {
  const camera = live?.camera;
  if (!camera || $('ptz').hidden) return;
  ptz(camera, direction);
  ptz(camera, 'release');
}
function track(event) {
  const box = stick.getBoundingClientRect();
  const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2;
  const distance = Math.hypot(x, y), scale = Math.min(1, 60 / (distance || 1));
  knob.style.transform = `translate(${x * scale}px, ${y * scale}px)`;
  hold(distance < 24 ? null : Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up');
}
const letGo = () => {
  knob.style.transform = '';
  hold(null);
};
stick.onpointerdown = event => {
  stick.setPointerCapture(event.pointerId);
  track(event);
  if (!held && live) ptz(live.camera, 'halt');
};
stick.onpointermove = event => stick.hasPointerCapture(event.pointerId) && track(event);
stick.onpointerup = stick.onpointercancel = stick.onlostpointercapture = letGo;

/* ---------- sound (G.711 A-law, 16 kHz) ---------- */
const ALAW = Float32Array.from({ length: 256 }, (_, i) => {
  const b = i ^ 0x55, segment = (b & 0x70) >> 4, low = (b & 0x0f) << 4;
  const value = segment ? (low + 0x108) << (segment - 1) : low + 8;
  return (b & 0x80 ? value : -value) / 32768;
});
let sound = null; // { context, abort }
function stopSound() {
  sound?.abort.abort();
  sound?.context.close();
  sound = null;
  $('sound').classList.remove('on');
}
$('sound').onclick = async () => {
  if (sound) return stopSound();
  if (!live) return;
  const context = new AudioContext(); // inside the tap, so phones unlock it
  context.resume();
  const current = (sound = { context, abort: new AbortController() });
  $('sound').classList.add('on');
  try {
    const reader = (await api(`/api/cameras/${live.camera.id}/audio`, { signal: current.abort.signal })).body.getReader();
    let at = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lead = at - context.currentTime;
      if (lead > 0.5) continue; // skip rather than fall behind
      if (lead < 0) at = context.currentTime + 0.12;
      const buffer = context.createBuffer(1, value.length, 16000);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < value.length; i++) samples[i] = ALAW[value[i]];
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.start(at);
      at += buffer.duration;
    }
    if (sound === current) stopSound();
  } catch (error) {
    if (error.name !== 'AbortError') $('status').textContent = `som: ${error.message}`;
  }
};

/* ---------- talk ---------- */
let mic = null, talking = false, uploads = Promise.resolve();
async function startTalk() {
  if (talking || !live) return;
  talking = true;
  $('talk').classList.add('on');
  const camera = live.camera, rate = Number($('rate').value);
  const context = new AudioContext();
  context.resume();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (!talking) {
      stream.getTracks().forEach(track => track.stop());
      return context.close();
    }
    sound?.context.suspend();
    const source = context.createMediaStreamSource(stream), node = context.createScriptProcessor(2048, 1, 1);
    const ratio = context.sampleRate / rate;
    let position = 0;
    node.onaudioprocess = event => {
      const input = event.inputBuffer.getChannelData(0), out = [];
      for (; position < input.length; position += ratio) out.push(Math.round(Math.max(-1, Math.min(1, input[Math.floor(position)])) * 32767));
      position -= input.length;
      const body = new Int16Array(out);
      uploads = uploads.then(() => api(`/api/cameras/${camera.id}/talk?rate=${rate}`, { method: 'POST', body })).catch(() => {});
    };
    source.connect(node);
    node.connect(context.destination);
    mic = { stream, context, node };
  } catch (error) {
    context.close();
    $('status').textContent = `microfone: ${error.message}`;
    stopTalk();
  }
}
function stopTalk() {
  talking = false;
  $('talk').classList.remove('on');
  if (!mic) return;
  mic.node.onaudioprocess = null;
  mic.stream.getTracks().forEach(track => track.stop());
  mic.context.close();
  mic = null;
  sound?.context.resume();
}
$('talk').onpointerdown = event => {
  $('talk').setPointerCapture(event.pointerId);
  startTalk();
};
$('talk').onpointerup = $('talk').onpointercancel = stopTalk;
$('talk').oncontextmenu = event => event.preventDefault();
addEventListener('blur', () => {
  stopTalk();
  letGo();
});

start();
