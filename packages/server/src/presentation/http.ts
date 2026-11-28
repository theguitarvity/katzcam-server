// HTTP only: reads requests, calls a use case, writes the answer.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { DEFAULT_USER, TALK_RATES } from '@katzcam/core';

import type { Auth } from '../application/auth.ts';
import type { Home } from '../application/home.ts';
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
  '/people.js': ['people.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};
const DIRECTIONS = ['up', 'down', 'left', 'right'] as const;

export type HttpOptions = {
  /** `host:port` values this server answers to; anything else is refused. */
  allowedHosts: string[];
  secureCookies: boolean;
  auth: Auth;
  home: Home;
  gateway: CameraGateway;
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

  async function cameraRoute(req: IncomingMessage, res: ServerResponse, url: URL, user: User, id: string, action?: string) {
    if (!action && req.method === 'DELETE') {
      home.removeCamera(user, id);
      gateway.forget(id);
      return send(res, 204);
    }
    if ((action === 'video' || action === 'audio') && req.method === 'GET') {
      const camera = home.cameraFor(user, id, action === 'video' ? 'view' : 'listen');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      const sink = { backlog: () => res.writableLength, write: (chunk: Uint8Array) => void res.write(chunk), end: () => void res.end() };
      req.on('close', () => void gateway.stop(sink));
      return gateway.relay(camera, action, user.id, sink);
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

  async function api(req: IncomingMessage, res: ServerResponse, url: URL, token: string | undefined) {
    const path = url.pathname;
    const route = `${req.method} ${path}`;
    if (route === 'POST /api/login') {
      const { username, password } = await readJson(req);
      res.setHeader('set-cookie', cookie(auth.login(username, password), SESSION_SECONDS, options.secureCookies));
      return send(res, 204);
    }
    const user = auth.userOf(token);
    if (route === 'POST /api/logout') {
      auth.logout(token);
      res.setHeader('set-cookie', cookie('', 0, options.secureCookies));
      return send(res, 204);
    }
    if (route === 'GET /api/me') return send(res, 200, { id: user.id, username: user.username, role: user.role });
    if (route === 'POST /api/password') {
      const { current, next } = await readJson(req);
      home.changeOwnPassword(user, current, next);
      options.onOwnPasswordChange?.(user);
      return send(res, 204);
    }
    if (route === 'GET /api/cameras') return send(res, 200, home.listCameras(user));
    if (route === 'POST /api/cameras') return send(res, 201, home.addCamera(user, await readJson(req)));
    if (route === 'POST /api/diagnose') return diagnosisRoute(req, res, user);
    if (route === 'GET /api/users') return send(res, 200, home.listUsers(user));
    if (route === 'POST /api/users') return send(res, 201, home.addUser(user, await readJson(req)));
    if (route === 'GET /api/groups') return send(res, 200, home.listGroups(user));
    if (route === 'POST /api/groups') return send(res, 201, home.saveGroup(user, await readJson(req)));

    const match = /^\/api\/(cameras|users|groups)\/([\w-]+)(?:\/(video|audio|ptz|talk))?$/.exec(path);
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
