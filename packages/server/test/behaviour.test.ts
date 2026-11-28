// Characterisation of the running server: spawned as in production, driven over HTTP.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/server.ts', import.meta.url));
const data = mkdtempSync(path.join(tmpdir(), 'katzcam-test-'));
let server: ChildProcess;
let base = '';
let port = 0;

const freePort = () =>
  new Promise<number>(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: chosen } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(chosen));
    });
  });

before(async () => {
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [entry], {
    env: { ...process.env, KATZCAM_DATA: data, KATZCAM_PORT: String(port), KATZCAM_PASSWORD: '', KATZCAM_HOST: '' },
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.once('data', () => resolve());
    server.once('exit', code => reject(new Error(`server exited ${code}`)));
  });
});

after(() => {
  server.kill();
  rmSync(data, { recursive: true, force: true });
});

const password = () => JSON.parse(readFileSync(path.join(data, 'access.json'), 'utf8')).password as string;
const login = async (secret: string) => {
  const reply = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password: secret }) });
  return { status: reply.status, cookie: reply.headers.get('set-cookie')?.split(';')[0] ?? '' };
};
const capabilities = { videoPath: '/onvif2', sound: true, ptz: { port: 5000, profile: 'P' }, talk: true };

test('serves the page and protects the API', async () => {
  assert.match(await (await fetch(base)).text(), /KatzCam/);
  assert.equal((await fetch(`${base}/api/cameras`)).status, 401);
  assert.equal((await login('wrong')).status, 401);
});

test('adds, lists without the password, and removes a camera', async () => {
  const { status, cookie } = await login(password());
  assert.equal(status, 204);
  const headers = { cookie };
  const added = await fetch(`${base}/api/cameras`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Fundos', host: '192.168.0.10', password: 'camera-secret', capabilities }),
  });
  assert.equal(added.status, 201);
  const { id } = (await added.json()) as { id: string };
  const list = await (await fetch(`${base}/api/cameras`, { headers })).text();
  assert.ok(list.includes('Fundos') && !list.includes('camera-secret'));
  assert.equal((await fetch(`${base}/api/cameras/${id}`, { method: 'DELETE', headers })).status, 204);
  assert.equal(await (await fetch(`${base}/api/cameras`, { headers })).text(), '[]');
});

test('refuses public addresses, foreign hosts and foreign origins', async () => {
  const { cookie } = await login(password());
  const diagnose = await fetch(`${base}/api/diagnose`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ host: '8.8.8.8', password: 'x' }) });
  assert.equal(diagnose.status, 400);
  assert.equal((await fetch(`${base}/api/cameras`, { headers: { cookie, origin: 'https://evil.example' } })).status, 403);
  const rebound = await new Promise<number>(resolve =>
    request({ host: '127.0.0.1', port, path: '/', headers: { host: 'evil.example' } }, reply => resolve(reply.statusCode!)).end(),
  );
  assert.equal(rebound, 403);
});

test('a household member gets only what their group allows', async () => {
  const admin = { cookie: (await login(password())).cookie };
  const call = (route: string, method: string, headers: Record<string, string>, body?: unknown) =>
    fetch(`${base}${route}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const camera = ((await (await call('/api/cameras', 'POST', admin, { name: 'Sala', host: '192.168.0.11', password: 'camera-secret', capabilities })).json()) as { id: string }).id;
  const group = (await (await call('/api/groups', 'POST', admin, { name: 'Moradores', cameraIds: [camera], permissions: { listen: true } })).json()) as { id: string };
  const created = await call('/api/users', 'POST', admin, { username: 'maria', password: 'senha-da-maria', groupIds: [group.id] });
  assert.equal(created.status, 201);
  assert.ok(!(await created.text()).includes('scrypt'));

  const signedIn = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'maria', password: 'senha-da-maria' }) });
  const maria = { cookie: signedIn.headers.get('set-cookie')!.split(';')[0] };
  const list = await (await call('/api/cameras', 'GET', maria)).text();
  assert.ok(list.includes('Sala') && !list.includes('192.168.0.11') && !list.includes('camera-secret'));
  assert.equal((await call(`/api/cameras/${camera}/ptz?direction=up`, 'POST', maria)).status, 403);
  assert.equal((await call(`/api/cameras/${camera}/talk?rate=8000`, 'POST', maria, {})).status, 403);
  assert.equal((await call(`/api/cameras/${camera}`, 'DELETE', maria)).status, 403);
  for (const route of ['/api/users', '/api/groups']) assert.equal((await call(route, 'GET', maria)).status, 403);
  assert.equal((await call('/api/diagnose', 'POST', maria, { host: '192.168.0.11', password: 'x' })).status, 403);

  await call(`/api/groups/${group.id}`, 'DELETE', admin);
  assert.equal(await (await call('/api/cameras', 'GET', maria)).text(), '[]');
  assert.equal((await call(`/api/cameras/${camera}/video`, 'GET', maria)).status, 404);
});
