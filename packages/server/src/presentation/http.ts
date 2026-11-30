// HTTP only: reads requests, calls a use case, writes the answer.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { DEFAULT_USER, TALK_RATES } from '@katzcam/core';

import type { Auth } from '../application/auth.ts';
import type { Conversion } from '../application/conversion.ts';
import type { Home } from '../application/home.ts';
import type { Pairing } from '../application/pairing.ts';
import type { Previews } from '../application/previews.ts';
import type { Format, RecordingStore } from '../application/ports.ts';
import type { Recorder } from '../application/recorder.ts';
import { MAX_JSON_BYTES, SESSION_COOKIE, SESSION_SECONDS } from '../constants.ts';
import type { User } from '../domain/access.ts';
import { isPrivateHost } from '../domain/camera.ts';
import { DomainError, type ErrorKind } from '../domain/errors.ts';
import type { CameraGateway } from '../infrastructure/camera-gateway.ts';

const STATUS: Record<ErrorKind, number> = { invalid: 400, unauthenticated: 401, forbidden: 403, 'not-found': 404, conflict: 409, 'too-many': 429 };
const PUBLIC = new URL('../../public/', import.meta.url);
const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/theme.js': ['theme.js', 'text/javascript'],
  '/tv.js': ['tv.js', 'text/javascript'],
  '/pair.js': ['pair.js', 'text/javascript'],
  '/qr.js': ['qr.js', 'text/javascript'],
  '/people.js': ['people.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};
const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
/** Asked for by browsers that cannot decode the cameras' H.265. */
const wanted = (url: URL): Format | null => {
  const codec = url.searchParams.get('codec');
  return codec === 'h264' || codec === 'jpeg' ? codec : null;
};

export type HttpOptions = {
  /** `host:port` values this server answers to; anything else is refused. */
  allowedHosts: string[];
  secureCookies: boolean;
  auth: Auth;
  home: Home;
  gateway: CameraGateway;
  recorder: Recorder;
  recordings: RecordingStore;
  previews: Previews;
  conversion: Conversion;
  pairing: Pairing;
  onOwnPasswordChange?: (user: User) => void;
};

const send = (res: ServerResponse, status: number, body?: unknown) => {
  res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
  res.end(body === undefined ? undefined : JSON.stringify(body));
};

function readBody(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      if ((size += chunk.length) > limit) req.destroy();
      else parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse((await readBody(req)).toString() || '{}');
    if (value && typeof value === 'object') return value as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw new DomainError('invalid', 'pedido inválido');
}

const cookie = (token: string, maxAge: number, secure: boolean) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

export function createHandler(options: HttpOptions) {
  const { auth, home, gateway } = options;

  /** The list of segments, or one segment's bytes. */
  async function recordingRoute(res: ServerResponse, url: URL, user: User, id: string, start?: string) {
    const camera = options.home.recordingCamera(user, id);
    if (!start) return send(res, 200, options.recorder.list(camera.id).map(({ start, end, bytes }) => ({ start, end, bytes })));
    const bytes = options.recordings.read(camera.id, Number(start));
    if (!bytes) return send(res, 404);
    const format = wanted(url);
    if (!format) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      for await (const chunk of bytes) res.write(chunk);
      return res.end();
    }
    const parts: Uint8Array[] = [];
    for await (const chunk of bytes) parts.push(chunk);
    const converted = await options.conversion.segment(format, Buffer.concat(parts));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    for (const record of converted) res.write(record);
    res.end();
  }

  /** The keyframe as the body (empty if none), the state in headers. */
  async function previewRoute(res: ServerResponse, url: URL, user: User, id: string) {
    const camera = home.cameraFor(user, id, 'view');
    const { online, preview } = await options.previews.state(camera, url.searchParams.has('again'));
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store',
      'x-camera-online': String(online),
      ...(preview ? { 'x-taken-at': String(preview.takenAt) } : {}),
    });
    // A picture that cannot be converted is just no picture.
    const format = wanted(url);
    const data = preview && format ? await options.conversion.keyframe(format, preview.data).catch(() => null) : preview?.data;
    res.end(data ?? undefined);
  }

  async function cameraRoute(req: IncomingMessage, res: ServerResponse, url: URL, user: User, id: string, action?: string) {
    if (action === 'preview' && req.method === 'GET') return previewRoute(res, url, user, id);
    if (!action && req.method === 'DELETE') {
      home.removeCamera(user, id);
      gateway.forget(id);
      options.previews.forget(id);
      return send(res, 204);
    }
    if (!action && req.method === 'PATCH') {
      const { name, record } = await readJson(req);
      if (name !== undefined) home.renameCamera(user, id, name);
      if (record !== undefined || name === undefined) home.setRecording(user, id, record);
      return send(res, 204);
    }
    if ((action === 'video' || action === 'audio') && req.method === 'GET') {
      const camera = home.cameraFor(user, id, action === 'video' ? 'view' : 'listen');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      const sink = { backlog: () => res.writableLength, write: (chunk: Uint8Array) => void res.write(chunk), end: () => void res.end() };
      req.on('close', () => void gateway.stop(sink));
      return gateway.relay(camera, action, user.id, sink, wanted(url));
    }
    if (action === 'ptz' && req.method === 'POST') {
      const camera = home.cameraFor(user, id, 'move');
      const wanted = url.searchParams.get('direction') ?? 'release';
      const direction = DIRECTIONS.find(d => d === wanted) ?? (wanted === 'halt' ? 'halt' : wanted === 'release' ? null : undefined);
      if (direction === undefined) throw new DomainError('invalid', 'direção desconhecida');
      if (!gateway.move(camera, direction, Number(url.searchParams.get('steps') || 1))) throw new DomainError('not-found', 'câmera sem movimento');
      return send(res, 204);
    }
    // Raw signed 16-bit mono PCM.
    if (action === 'talk' && req.method === 'POST') {
      const camera = home.cameraFor(user, id, 'talk');
      const rate = Number(url.searchParams.get('rate'));
      if (!TALK_RATES.includes(rate)) throw new DomainError('invalid', 'taxa inválida');
      gateway.talk(camera, await readBody(req), rate);
      return send(res, 204);
    }
    return send(res, 404);
  }

  async function diagnosisRoute(req: IncomingMessage, res: ServerResponse, user: User) {
    home.requireAdmin(user);
    const { host, user: cameraUser, password, move } = await readJson(req);
    if (!isPrivateHost(String(host)) || !password) throw new DomainError('invalid', 'informe um IP da sua rede e a senha');
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    const capabilities = await gateway.diagnose(String(host), String(cameraUser || DEFAULT_USER), String(password), !!move, check =>
      res.write(`${JSON.stringify({ check })}\n`),
    );
    res.end(`${JSON.stringify({ capabilities })}\n`);
  }

  /** One line per address that answers, as they are found, then `done`. */
  async function discoveryRoute(res: ServerResponse, user: User) {
    home.requireAdmin(user);
    const signal = { cancelled: false };
    res.on('close', () => (signal.cancelled = true));
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    res.flushHeaders();
    await gateway.discover(found => res.write(`${JSON.stringify({ found })}\n`), signal);
    res.end(`${JSON.stringify({ done: true })}\n`);
  }

  /** A name for the screen that is asking, so the person can recognise it. */
  const deviceOf = (req: IncomingMessage) => {
    const agent = req.headers['user-agent'] ?? '';
    const kind = /Web0S|SmartTV/i.test(agent) ? 'TV' : /iPhone|iPad|Android/.test(agent) ? 'Celular' : 'Navegador';
    return `${kind} em ${req.socket.remoteAddress ?? 'endereço desconhecido'}`;
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL, token: string | undefined) {
    const path = url.pathname;
    const route = `${req.method} ${path}`;
    if (route === 'POST /api/login') {
      const { username, password } = await readJson(req);
      res.setHeader('set-cookie', cookie(auth.login(username, password), SESSION_SECONDS, options.secureCookies));
      return send(res, 204);
    }
    // A screen asking to be signed in has no session yet.
    if (route === 'POST /api/pair') return send(res, 201, options.pairing.start(deviceOf(req)));
    if (route === 'POST /api/pair/collect') {
      const session = options.pairing.collect((await readJson(req)).secret);
      if (!session) return send(res, 202, { waiting: true });
      res.setHeader('set-cookie', cookie(session, SESSION_SECONDS, options.secureCookies));
      return send(res, 204);
    }
    // Signing out, saying who you are and changing the password are all that a
    // temporary password allows; everything below those asks for a ready user.
    const session = auth.userOf(token);
    if (route === 'POST /api/logout') {
      auth.logout(token);
      res.setHeader('set-cookie', cookie('', 0, options.secureCookies));
      return send(res, 204);
    }
    if (route === 'GET /api/me') {
      const { id, username, role, mustChangePassword } = session;
      return send(res, 200, { id, username, role, mustChangePassword: !!mustChangePassword });
    }
    if (route === 'POST /api/password') {
      const { current, next } = await readJson(req);
      home.changeOwnPassword(session, current, next);
      options.onOwnPasswordChange?.(session);
      return send(res, 204);
    }
    const user = auth.readyUserOf(token);
    const pair = /^\/api\/pair\/([\w-]+)$/.exec(path);
    if (pair && req.method === 'GET') return send(res, 200, options.pairing.describe(pair[1]));
    if (pair && req.method === 'POST') return (options.pairing.approve(user, pair[1]), send(res, 204));
    if (route === 'GET /api/cameras') return send(res, 200, home.listCameras(user));
    if (route === 'POST /api/cameras') return send(res, 201, home.addCamera(user, await readJson(req)));
    if (route === 'POST /api/discover') return discoveryRoute(res, user);
    if (route === 'POST /api/diagnose') return diagnosisRoute(req, res, user);
    if (route === 'GET /api/users') return send(res, 200, home.listUsers(user));
    if (route === 'POST /api/users') return send(res, 201, home.addUser(user, await readJson(req)));
    if (route === 'GET /api/groups') return send(res, 200, home.listGroups(user));
    if (route === 'POST /api/groups') return send(res, 201, home.saveGroup(user, await readJson(req)));

    const recording = /^\/api\/cameras\/([\w-]+)\/recordings(?:\/(\d{1,15}))?$/.exec(path);
    if (recording && req.method === 'GET') return recordingRoute(res, url, user, recording[1], recording[2]);

    const match = /^\/api\/(cameras|users|groups)\/([\w-]+)(?:\/(video|audio|ptz|talk|preview))?$/.exec(path);
    if (!match) return send(res, 404);
    const [, kind, id, action] = match;
    if (kind === 'cameras') return cameraRoute(req, res, url, user, id, action);
    if (action) return send(res, 404);
    if (kind === 'users' && req.method === 'PATCH') return send(res, 200, home.updateUser(user, id, await readJson(req)));
    if (kind === 'users' && req.method === 'DELETE') return (home.removeUser(user, id), send(res, 204));
    if (kind === 'groups' && req.method === 'PUT') return send(res, 200, home.saveGroup(user, await readJson(req), id));
    if (kind === 'groups' && req.method === 'DELETE') return (home.removeGroup(user, id), send(res, 204));
    return send(res, 404);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    // Refuse other hostnames (DNS rebinding) and other sites' pages.
    const allowed = (host: string | undefined) => options.allowedHosts.includes(host ?? '');
    if (!allowed(req.headers.host) || (origin && !allowed(URL.parse(origin)?.host))) return send(res, 403);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
    const url = new URL(req.url ?? '/', 'http://local');
    const page = req.method === 'GET' ? PAGES[url.pathname] : undefined;
    if (page) {
      res.writeHead(200, { 'content-type': `${page[1]}; charset=utf-8` });
      return res.end(readFileSync(new URL(page[0], PUBLIC)));
    }
    const token = new RegExp(`(?:^|; )${SESSION_COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1];
    return api(req, res, url, token);
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch(error => {
      const known = error instanceof DomainError;
      if (!known) console.error((error as Error).message);
      if (res.headersSent) res.end();
      else send(res, known ? STATUS[(error as DomainError).kind] : 500, known ? { error: (error as Error).message } : undefined);
    });
  };
}
