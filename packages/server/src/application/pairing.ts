// Signing a screen in from a phone that is already signed in. The screen starts a
// request and shows its code (in a QR); the owner of the phone approves it; the
// screen, and only the screen, collects the session with the secret it kept.
import { MAX_PENDING_PAIRINGS, PAIRING_MS } from '../constants.ts';
import type { User } from '../domain/access.ts';
import { DomainError } from '../domain/errors.ts';
import type { Auth } from './auth.ts';
import type { Clock, Ids } from './ports.ts';

type Request = {
  secretDigest: string;
  /** Shown on both screens, so the person approves the one in front of them. */
  check: string;
  /** What is asking, for the person to recognise. */
  device: string;
  expires: number;
  userId?: string;
};

export function createPairing(auth: Auth, ids: Ids, now: Clock = Date.now) {
  const pending = new Map<string, Request>();
  const prune = () => {
    for (const [code, request] of pending) if (request.expires <= now()) pending.delete(code);
  };
  const find = (code: string) => {
    prune();
    const request = pending.get(code);
    if (!request) throw new DomainError('not-found', 'esse código expirou; gere outro na tela');
    return request;
  };

  return {
    start(device: string) {
      prune();
      // Anyone on the network can ask: keep the list small.
      if (pending.size >= MAX_PENDING_PAIRINGS) throw new DomainError('too-many', 'muitos pedidos de acesso; espere um pouco');
      const code = ids.token();
      const secret = ids.token();
      const check = String(1000 + (parseInt(ids.digest(secret).slice(0, 8), 16) % 9000));
      pending.set(code, { secretDigest: ids.digest(secret), check, device, expires: now() + PAIRING_MS });
      return { code, secret, check, seconds: PAIRING_MS / 1000 };
    },

    /** What the person is about to approve. */
    describe(code: string) {
      const { check, device } = find(code);
      return { check, device };
    },

    approve(user: User, code: string): void {
      const request = find(code);
      if (request.userId) throw new DomainError('conflict', 'esse acesso já foi autorizado');
      request.userId = user.id;
    },

    /** The session once approved, handed out a single time; null while waiting. */
    collect(secret: unknown): string | null {
      prune();
      const wanted = ids.digest(String(secret ?? ''));
      for (const [code, request] of pending) {
        if (request.secretDigest !== wanted) continue;
        if (!request.userId) return null;
        pending.delete(code);
        return auth.open(request.userId);
      }
      throw new DomainError('not-found', 'pedido expirado');
    },
  };
}
export type Pairing = ReturnType<typeof createPairing>;
