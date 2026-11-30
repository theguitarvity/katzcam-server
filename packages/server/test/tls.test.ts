import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { connect } from 'node:tls';

import { certificate, namedCertificate } from '../src/tls.ts';

const issue = (directory: string, subject: string) =>
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${subject}`, '-keyout', path.join(directory, 'tls', 'key.pem'), '-out', path.join(directory, 'tls', 'cert.pem')], { stdio: 'ignore' });

test('serves the named certificate to its name only, and picks up a renewal', async () => {
  const data = mkdtempSync(path.join(tmpdir(), 'katzcam-tls-'));
  assert.equal(namedCertificate(data), null);
  mkdirSync(path.join(data, 'tls'));
  writeFileSync(path.join(data, 'tls', 'name'), 'Cam.Example.test\n');
  issue(data, 'first');
  const named = namedCertificate(data)!;
  assert.equal(named.name, 'cam.example.test');

  const server = https.createServer({ ...certificate(data, '127.0.0.1'), SNICallback: named.sni });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const subject = (servername?: string) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port, servername, rejectUnauthorized: false }, () => {
        resolve(String(socket.getPeerCertificate().subject.CN));
        socket.end();
      });
      socket.on('error', reject);
    });
  try {
    assert.equal(await subject('cam.example.test'), 'first');
    assert.equal(await subject(), 'katzcam');
    issue(data, 'renewed');
    utimesSync(path.join(data, 'tls', 'cert.pem'), new Date(), new Date(Date.now() + 5000));
    assert.equal(await subject('cam.example.test'), 'renewed');
  } finally {
    server.close();
    rmSync(data, { recursive: true, force: true });
  }
});
