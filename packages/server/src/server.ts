// KatzCam self-hosted server. The browser cannot speak RTSP or UDP, so the server
// does, with @katzcam/core, and relays to the page.
//
//   npm start                          this machine only: http://127.0.0.1:8080
//   KATZCAM_HOST=<lan ip> npm start    your network, over https
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

import { capabilitiesFrom, diagnose, onvifMove, Ptz, RtspSession, Talker, type Check, type Direction } from '@katzcam/core';
import { nodePlatform } from '@katzcam/core/node';

import { openStore, type Camera } from './store.ts';
import { certificate } from './tls.ts';

const HOST = process.env.KATZCAM_HOST || '127.0.0.1';
const PORT = Number(process.env.KATZCAM_PORT || 8080);
const DATA = path.resolve(process.env.KATZCAM_DATA || 'data');
const LOCAL_ONLY = HOST === '127.0.0.1';
const PUBLIC = new URL('../public/', import.meta.url);
const TYPES: Record<string, string> = { '/': 'text/html', '/app.js': 'text/javascript', '/app.css': 'text/css' };

const store = openStore(DATA);
const sessions = new Set<string>();
const open = new Set<RtspSession>();
const controllers = new Map<string, Ptz>();
const talkers = new Map<string, Talker>();
let failures: number[] = [];

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const send = (res: http.ServerResponse, status: number, body?: unknown) => {
  res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
  res.end(body === undefined ? undefined : JSON.stringify(body));
};
const readBody = (req: http.IncomingMessage, limit = 65536) =>
  new Promise<Buffer>((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      if ((size += chunk.length) > limit) req.destroy();
      else parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
const json = async (req: http.IncomingMessage): Promise<Record<string, any>> => JSON.parse((await readBody(req)).toString() || '{}');

/** Only private network addresses may be diagnosed or added. */
export const isPrivateHost = (host: string) =>
  /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+)$/.test(host);

async function relay(req: http.IncomingMessage, res: http.ServerResponse, camera: Camera, media: 'video' | 'audio') {
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
  res.flushHeaders();
  const session = new RtspSession(nodePlatform, {
    host: camera.host,
    user: camera.user,
    password: camera.password,
    path: media === 'video' ? camera.capabilities.videoPath : '/onvif1',
    media,
    reorderMs: media === 'video' ? 200 : 150,
    // [u32 length][u8 flags: 1 key, 2 damaged][Annex B]
    onVideo: frame => {
      if (res.writableLength > 8e6) return;
      const head = Buffer.alloc(5);
      head.writeUInt32BE(frame.data.length, 0);
      head.writeUInt8((frame.key ? 1 : 0) | (frame.damaged ? 2 : 0), 4);
      res.write(Buffer.concat([head, frame.data]));
    },
    onAudio: payload => {
      if (res.writableLength < 64000) res.write(payload);
    },
  });
  open.add(session);
  const stop = () => {
    open.delete(session);
    void session.stop();
  };
  req.on('close', stop);
  try {
    await session.start();
  } catch (error) {
    console.log(`${media} of camera ${camera.id}: ${(error as Error).message}`);
    stop();
    res.end();
  }
}

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const { pathname } = url;
  if (pathname === '/api/cameras' && req.method === 'GET') return send(res, 200, store.list());

  // Streams one JSON line per check; the last line carries the capabilities.
  if (pathname === '/api/diagnose' && req.method === 'POST') {
    const { host, user, password, move } = await json(req);
    if (!isPrivateHost(String(host)) || !password) return send(res, 400, { error: 'informe um IP da sua rede e a senha' });
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    const checks: Check[] = await diagnose(nodePlatform, {
      host,
      user: user || 'admin',
      password,
      seconds: 6,
      move: !!move,
      onCheck: check => res.write(`${JSON.stringify({ check })}\n`),
    });
    return res.end(`${JSON.stringify({ capabilities: capabilitiesFrom(checks) })}\n`);
  }

  if (pathname === '/api/cameras' && req.method === 'POST') {
    const { name, host, user, password, capabilities } = await json(req);
    if (!isPrivateHost(String(host)) || !password || !capabilities?.videoPath) return send(res, 400, { error: 'dados incompletos' });
    return send(res, 201, store.add({ name: String(name || 'Câmera').slice(0, 60), host, user: user || 'admin', password, capabilities }));
  }

  const match = /^\/api\/cameras\/([\w-]+)(?:\/(video|audio|ptz|talk))?$/.exec(pathname);
  const camera = match && store.get(match[1]);
  if (!match || !camera) return send(res, 404);
  const action = match[2];

  if (!action && req.method === 'DELETE') {
    store.remove(camera.id);
    return send(res, 204);
  }
  if ((action === 'video' || action === 'audio') && req.method === 'GET') return relay(req, res, camera, action);

  if (action === 'ptz' && req.method === 'POST' && camera.capabilities.ptz) {
    let ptz = controllers.get(camera.id);
    if (!ptz) {
      const { port, profile } = camera.capabilities.ptz;
      ptz = new Ptz(onvifMove(nodePlatform, { host: camera.host, port }, profile), line => console.log(line));
      controllers.set(camera.id, ptz);
    }
    const direction = url.searchParams.get('direction');
    if (direction === 'halt') ptz.halt();
    else if (!direction || direction === 'release') ptz.set(null);
    else if (['up', 'down', 'left', 'right'].includes(direction)) ptz.set(direction as Direction, Number(url.searchParams.get('steps') || 1));
    else return send(res, 400);
    return send(res, 204);
  }

  // Raw signed 16-bit mono PCM.
  if (action === 'talk' && req.method === 'POST') {
    const rate = Number(url.searchParams.get('rate'));
    if (rate !== 8000 && rate !== 16000) return send(res, 400);
    let talker = talkers.get(camera.id);
    if (!talker) {
      talker = new Talker(nodePlatform, camera.host, line => console.log(line));
      talkers.set(camera.id, talker);
    }
    talker.speak(await readBody(req), rate);
    return send(res, 204);
  }
  return send(res, 404);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const allowed = [`${HOST}:${PORT}`, ...(LOCAL_ONLY ? [`localhost:${PORT}`] : [])];
  const origin = req.headers.origin;
  // Refuse other hostnames (DNS rebinding) and other sites' pages.
  if (!allowed.includes(req.headers.host ?? '') || (origin && !allowed.includes(URL.parse(origin)?.host ?? ''))) return send(res, 403);
  const url = new URL(req.url ?? '/', 'http://local');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");

  if (req.method === 'GET' && TYPES[url.pathname]) {
    res.writeHead(200, { 'content-type': `${TYPES[url.pathname]}; charset=utf-8` });
    return res.end(readFileSync(new URL(url.pathname === '/' ? 'index.html' : url.pathname.slice(1), PUBLIC)));
  }
  if (url.pathname === '/api/login' && req.method === 'POST') {
    failures = failures.filter(time => time > Date.now() - 60000);
    if (failures.length >= 8) return send(res, 429, { error: 'muitas tentativas; espere um minuto' });
    const { password } = await json(req);
    if (!same(String(password ?? ''), store.password)) {
      failures.push(Date.now());
      return send(res, 401, { error: 'senha incorreta' });
    }
    const token = randomBytes(24).toString('base64url');
    sessions.add(token);
    res.setHeader('set-cookie', `katzcam=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${LOCAL_ONLY ? '' : '; Secure'}`);
    return send(res, 204);
  }
  const token = /(?:^|; )katzcam=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (!token || !sessions.has(token)) return send(res, 401);
  return api(req, res, url);
}

const listener: http.RequestListener = (req, res) => {
  handle(req, res).catch(error => {
    console.error((error as Error).message);
    if (!res.headersSent) send(res, 500);
    else res.end();
  });
};
const server = LOCAL_ONLY ? http.createServer(listener) : https.createServer(certificate(DATA, HOST), listener);
server.listen(PORT, HOST, () => {
  console.log(`KatzCam: ${LOCAL_ONLY ? 'http' : 'https'}://${HOST}:${PORT}`);
  if (!process.env.KATZCAM_PASSWORD) console.log(`access password: see ${path.join(DATA, 'access.json')}`);
});
// Always close camera sessions, so the camera stops streaming to us.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void Promise.all([...open].map(session => session.stop())).finally(() => process.exit(0)));
}
