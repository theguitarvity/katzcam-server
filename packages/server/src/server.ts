// KatzCam self-hosted server: wiring only. The browser cannot speak RTSP or UDP,
// so the server does, and relays to the page.
//
//   npm start                          this machine only: http://127.0.0.1:8080
//   KATZCAM_HOST=<lan ip> npm start    your network, over https
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

import { createAuth } from './application/auth.ts';
import { createConversion } from './application/conversion.ts';
import { createHome } from './application/home.ts';
import { createPairing } from './application/pairing.ts';
import { createPreviews } from './application/previews.ts';
import { createRecorder } from './application/recorder.ts';
import { ADMIN_USERNAME, DEFAULT_PORT, DEFAULT_RECORD_DAYS, DEFAULT_RECORD_GB, LOOPBACK, RECORDER_TICK_MS } from './constants.ts';
import { cameraProbe, cameraVideoSource, createCameraGateway } from './infrastructure/camera-gateway.ts';
import { ensureAdmin, forgetInitialPassword, openRepositories } from './infrastructure/json-repositories.ts';
import { ffmpegTranscoder } from './infrastructure/ffmpeg.ts';
import { createRecordingStore } from './infrastructure/recording-store.ts';
import { randomIds, scryptHasher } from './infrastructure/security.ts';
import { certificate, namedCertificate } from './tls.ts';
import { createHandler } from './presentation/http.ts';

const host = process.env.KATZCAM_HOST || LOOPBACK;
const port = Number(process.env.KATZCAM_PORT || DEFAULT_PORT);
const data = path.resolve(process.env.KATZCAM_DATA || 'data');
const localOnly = host === LOOPBACK;

const repositories = openRepositories(data);
const { initialPasswordFile } = ensureAdmin(data, repositories, scryptHasher, randomIds, process.env.KATZCAM_PASSWORD);
const conversion = createConversion(ffmpegTranscoder());
const gateway = createCameraGateway(console.log, conversion);
const auth = createAuth(repositories, scryptHasher, randomIds);
const recordings = createRecordingStore(path.join(data, 'recordings'));
const recorder = createRecorder({
  cameras: repositories.cameras.list,
  source: cameraVideoSource(),
  store: recordings,
  maxAgeMs: Number(process.env.KATZCAM_RECORD_DAYS || DEFAULT_RECORD_DAYS) * 24 * 60 * 60 * 1000,
  maxBytes: Number(process.env.KATZCAM_RECORD_GB || DEFAULT_RECORD_GB) * 1e9,
  log: console.log,
});
// After any change of access, members reconnect and are checked again.
const home = createHome(
  repositories,
  auth,
  scryptHasher,
  randomIds,
  () => gateway.disconnect(userId => repositories.users.list().some(u => u.id === userId && u.role === 'admin')),
  removed => {
    if (removed) recorder.forget(removed);
    recorder.sync();
  },
);

const named = localOnly ? null : namedCertificate(data);

const handler = createHandler({
  allowedHosts: [`${host}:${port}`, ...(localOnly ? [`localhost:${port}`] : []), ...(named ? [`${named.name}:${port}`] : [])],
  secureCookies: !localOnly,
  auth,
  home,
  gateway,
  recorder,
  recordings,
  previews: createPreviews(cameraProbe),
  conversion,
  pairing: createPairing(auth, randomIds),
  onOwnPasswordChange: user => user.username === ADMIN_USERNAME && forgetInitialPassword(data),
});

const server = localOnly ? http.createServer(handler) : https.createServer({ ...certificate(data, host), ...(named ? { SNICallback: named.sni } : {}) }, handler);
server.listen(port, host, () => {
  console.log(`KatzCam: ${localOnly ? 'http' : 'https'}://${host}:${port}`);
  if (named) console.log(`KatzCam: https://${named.name}:${port}`);
  if (initialPasswordFile) console.log(`first access: user "${ADMIN_USERNAME}", password in ${initialPasswordFile}`);
  recorder.sync();
  setInterval(() => recorder.tick(), RECORDER_TICK_MS);
});
// Always close camera sessions, so cameras stop streaming to us.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void Promise.all([gateway.close(), recorder.close()]).finally(() => process.exit(0)));
}
