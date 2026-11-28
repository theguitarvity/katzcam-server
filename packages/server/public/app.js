const $ = id => document.getElementById(id);
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export async function api(path, options) {
  const reply = await fetch(path, options);
  if (reply.status === 401 && path !== '/api/login') showLogin();
  return reply;
}

/* ---------- navigation ---------- */
function show(view) {
  if (view !== 'live') closeLive();
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== view;
  for (const nav of document.querySelectorAll('.nav')) nav.classList.toggle('on', nav.dataset.page === (view === 'live' ? 'cameras' : view));
  if (view === 'cameras') loadCameras();
  dispatchEvent(new CustomEvent('katzcam:view', { detail: view }));
}
for (const nav of document.querySelectorAll('.nav')) nav.onclick = () => show(nav.dataset.page);

function showLogin() {
  closeLive();
  $('app').hidden = true;
  $('login').hidden = false;
}
$('login').onsubmit = async event => {
  event.preventDefault();
  const reply = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: $('login-user').value, password: $('login-password').value }) });
  if (!reply.ok) return ($('login-error').textContent = (await reply.json()).error);
  $('login-password').value = $('login-error').textContent = '';
  await start();
};

/* ---------- who is signed in ---------- */
let me = null;
async function start() {
  const reply = await api('/api/me');
  if (!reply.ok) return;
  me = await reply.json();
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
$('change-password').onclick = async () => {
  const current = prompt('Senha atual');
  const next = current && prompt('Nova senha (8 caracteres ou mais)');
  if (!next) return;
  const reply = await api('/api/password', { method: 'POST', body: JSON.stringify({ current, next }) });
  alert(reply.ok ? 'Senha trocada.' : (await reply.json()).error);
};

/* ---------- cameras ---------- */
async function loadCameras() {
  const reply = await api('/api/cameras');
  if (!reply.ok) return;
  const cameras = await reply.json();
  $('camera-list').replaceChildren(
    ...cameras.map(camera => el('button', { className: 'card', onclick: () => openLive(camera) }, el('strong', { textContent: camera.name }), el('span', { className: 'muted', textContent: camera.host ?? 'compartilhada com você' }))),
    ...(me?.role === 'admin'
      ? [el('button', { className: 'card', onclick: () => show('connect') }, el('strong', { textContent: '+ Conectar câmera' }), el('span', { className: 'muted', textContent: cameras.length ? 'adicionar outra' : 'comece por aqui' }))]
      : cameras.length ? [] : [el('p', { className: 'muted', textContent: 'Nenhuma câmera foi compartilhada com você ainda.' })]),
  );
}

/* ---------- connect wizard ---------- */
let pending = null;
$('connect-form').onsubmit = async event => {
  event.preventDefault();
  const form = new FormData(event.target);
  const camera = { name: form.get('name'), host: form.get('host').trim(), user: form.get('user'), password: form.get('password') };
  const button = event.target.querySelector('button');
  button.disabled = true;
  $('save').hidden = true;
  $('checks').replaceChildren(el('li', {}, el('span'), el('span', { className: 'muted', textContent: 'Testando, leva cerca de um minuto…' })));
  const reply = await api('/api/diagnose', { method: 'POST', body: JSON.stringify({ ...camera, move: form.has('move') }) });
  if (!reply.ok) {
    button.disabled = false;
    return $('checks').replaceChildren(el('li', { className: 'fail' }, el('b', { textContent: 'erro' }), el('span', { textContent: (await reply.json().catch(() => ({}))).error ?? 'falhou' })));
  }
  $('checks').replaceChildren();
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
    const lines = text.split('\n');
    text = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.check) {
        const { result, title, detail } = message.check;
        $('checks').append(el('li', { className: result }, el('b', { textContent: result }), el('span', { textContent: title }, el('small', { textContent: detail }))));
      } else pending = { ...camera, capabilities: message.capabilities };
    }
  }
  button.disabled = false;
  $('save').hidden = !pending || !$('checks').querySelector('.ok');
};
$('save').onclick = async () => {
  const reply = await api('/api/cameras', { method: 'POST', body: JSON.stringify(pending) });
  if (!reply.ok) return;
  pending = null;
  $('connect-form').reset();
  $('checks').replaceChildren();
  $('save').hidden = true;
  show('cameras');
};

/* ---------- live view ---------- */
const canvas = $('view'), ctx = canvas.getContext('2d');
let live = null; // { camera, abort }
let lens = 'top';

function closeLive() {
  if (!live) return;
  stopSound();
  stopTalk();
  hold(null);
  live.abort.abort();
  live.decoder?.state === 'configured' && live.decoder.close();
  live = null;
}

async function openLive(camera) {
  closeLive();
  show('live');
  const current = (live = { camera, abort: new AbortController(), decoder: null, waiting: true });
  $('live-name').textContent = camera.name;
  stackedPicture = false;
  lockMovement(camera);
  $('sound').hidden = !camera.capabilities.sound || !camera.permissions.listen;
  $('talk').hidden = !camera.capabilities.talk || !camera.permissions.talk || !navigator.mediaDevices;
  $('lenses').hidden = true;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!window.VideoDecoder) return ($('status').textContent = 'Este navegador não decodifica o vídeo. Abra por https ou use outro.');
  $('status').textContent = 'conectando…';
  try {
    const reader = (await api(`/api/cameras/${camera.id}/video`, { signal: current.abort.signal })).body.getReader();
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
        decode(current, buffer[4], (time += 66000), buffer.slice(5, 5 + length));
        buffer = buffer.subarray(5 + length);
      }
    }
    if (live === current) $('status').textContent = 'O vídeo foi encerrado. Abra a câmera de novo.';
  } catch (error) {
    if (error.name !== 'AbortError') $('status').textContent = `Falha no vídeo: ${error.message}`;
  }
}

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
  if (!current.decoder || current.decoder.state === 'closed') {
    current.decoder = new VideoDecoder({ output: draw, error: error => ($('status').textContent = `decodificador: ${error.message}`) });
    current.decoder.configure({ codec: 'hev1.1.6.L150.B0', optimizeForLatency: true });
    current.waiting = true;
  }
  if (current.waiting && !key) return;
  current.waiting = false;
  current.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data }));
}

function draw(frame) {
  const width = frame.displayWidth, height = frame.displayHeight;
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
  $('status').textContent = '';
}
for (const chip of document.querySelectorAll('[data-lens]')) {
  chip.onclick = () => {
    lens = chip.dataset.lens;
    for (const other of document.querySelectorAll('[data-lens]')) other.classList.toggle('on', other === chip);
    lockMovement();
  };
}
$('back').onclick = () => show('cameras');
$('remove').onclick = async () => {
  if (!live || !confirm(`Remover ${live.camera.name}?`)) return;
  await api(`/api/cameras/${live.camera.id}`, { method: 'DELETE' });
  show('cameras');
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
