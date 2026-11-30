// A self-signed certificate: browsers need https for video decoding and the
// microphone. Some (LG webOS, observed) refuse it on later connections, so a
// certificate for a real name can be put beside it in <data>/tls:
//   name      the host name, for example cam.example.com
//   cert.pem  its full chain
//   key.pem   its private key
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';

export function certificate(directory: string, host: string) {
  const key = path.join(directory, `key-${host}.pem`);
  const cert = path.join(directory, `cert-${host}.pem`);
  if (!existsSync(cert)) {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '397', '-subj', '/CN=katzcam', '-addext', `subjectAltName=IP:${host}`, '-keyout', key, '-out', cert],
      { stdio: 'ignore' },
    );
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** The certificate for a real name, when one was installed. Renewals are picked up without a restart. */
export function namedCertificate(directory: string) {
  const file = (name: string) => path.join(directory, 'tls', name);
  if (!['name', 'cert.pem', 'key.pem'].every(name => existsSync(file(name)))) return null;
  const name = readFileSync(file('name'), 'utf8').trim().toLowerCase();
  let loaded: { stamp: number; context: SecureContext } | null = null;
  const context = (): SecureContext => {
    const stamp = statSync(file('cert.pem')).mtimeMs;
    if (loaded?.stamp !== stamp) {
      loaded = { stamp, context: createSecureContext({ cert: readFileSync(file('cert.pem')), key: readFileSync(file('key.pem')) }) };
    }
    return loaded.context;
  };
  context(); // a broken file should stop the start, not the first visit
  return {
    name,
    /** Visits by this name get its certificate; by address, the self-signed one. */
    sni(servername: string, done: (error: Error | null, chosen?: SecureContext) => void) {
      try {
        done(null, servername.toLowerCase() === name ? context() : undefined);
      } catch (error) {
        done(error as Error);
      }
    },
  };
}
