// KatzCam self-hosted server: wiring only. The browser cannot speak RTSP or UDP,
// so the server does, and relays to the page.
//
//   npm start                          this machine only: http://127.0.0.1:8080
//   KATZCAM_HOST=<lan ip> npm start    your network, over https
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

import { createAuth } from './application/auth.ts';
import { createHome } from './application/home.ts';
import { ADMIN_USERNAME, DEFAULT_PORT, LOOPBACK } from './constants.ts';
import { createCameraGateway } from './infrastructure/camera-gateway.ts';
import { ensureAdmin, forgetInitialPassword, openRepositories } from './infrastructure/json-repositories.ts';
import { randomIds, scryptHasher } from './infrastructure/security.ts';
import { certificate } from './tls.ts';
import { createHandler } from './presentation/http.ts';

const host = process.env.KATZCAM_HOST || LOOPBACK;
const port = Number(process.env.KATZCAM_PORT || DEFAULT_PORT);
const data = path.resolve(process.env.KATZCAM_DATA || 'data');
const localOnly = host === LOOPBACK;

const repositories = openRepositories(data);
const { initialPasswordFile } = ensureAdmin(data, repositories, scryptHasher, randomIds, process.env.KATZCAM_PASSWORD);
const gateway = createCameraGateway();
const auth = createAuth(repositories, scryptHasher, randomIds);
// After any change of access, members reconnect and are checked again.
const home = createHome(repositories, auth, scryptHasher, randomIds, () =>
  gateway.disconnect(userId => repositories.users.list().some(u => u.id === userId && u.role === 'admin')),
);

const handler = createHandler({
  allowedHosts: [`${host}:${port}`, ...(localOnly ? [`localhost:${port}`] : [])],
  secureCookies: !localOnly,
  auth,
  home,
  gateway,
  onOwnPasswordChange: user => user.username === ADMIN_USERNAME && forgetInitialPassword(data),
});

const server = localOnly ? http.createServer(handler) : https.createServer(certificate(data, host), handler);
server.listen(port, host, () => {
  console.log(`KatzCam: ${localOnly ? 'http' : 'https'}://${host}:${port}`);
  if (initialPasswordFile) console.log(`first access: user "${ADMIN_USERNAME}", password in ${initialPasswordFile}`);
});
// Always close camera sessions, so cameras stop streaming to us.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void gateway.close().finally(() => process.exit(0)));
}
