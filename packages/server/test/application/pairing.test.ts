import assert from 'node:assert/strict';
import test from 'node:test';

import { createAuth } from '../../src/application/auth.ts';
import { createPairing } from '../../src/application/pairing.ts';
import type { Ids, PasswordHasher, Repository, Session } from '../../src/application/ports.ts';
import { MAX_PENDING_PAIRINGS, PAIRING_MS } from '../../src/constants.ts';
import type { Group, User } from '../../src/domain/access.ts';
import type { Camera } from '../../src/domain/camera.ts';
import { DomainError, type ErrorKind } from '../../src/domain/errors.ts';

const memory = <T extends { id: string }>(items: T[] = []): Repository<T> => ({
  list: () => items,
  save: item => void (items = [...items.filter(i => i.id !== item.id), item]),
  remove: id => void (items = items.filter(i => i.id !== id)),
});
const hasher: PasswordHasher = { hash: p => `#${p}`, verify: (p, h) => h === `#${p}` };
const kind = (wanted: ErrorKind) => (error: unknown) => error instanceof DomainError && error.kind === wanted;

function world() {
  let counter = 0;
  const ids: Ids = { id: () => `id${++counter}`, token: () => `token${++counter}`, digest: value => `0000000${value.length}:${value}` };
  const clock = { now: 1_000 };
  const maria: User = { id: 'maria', username: 'maria', passwordHash: '#senha-boa', role: 'member', groupIds: [] };
  const repositories = { cameras: memory<Camera>(), users: memory<User>([maria]), groups: memory<Group>(), sessions: memory<Session>() };
  const auth = createAuth(repositories, hasher, ids, () => clock.now);
  return { clock, maria, repositories, auth, pairing: createPairing(auth, ids, () => clock.now) };
}

test('only the screen that asked gets the session, once, after approval', () => {
  const { maria, auth, pairing } = world();
  const asked = pairing.start('TV');
  assert.deepEqual(pairing.describe(asked.code), { check: asked.check, device: 'TV' });
  assert.equal(pairing.collect(asked.secret), null);
  // The code, which anyone looking at the screen can read, collects nothing.
  assert.throws(() => pairing.collect(asked.code), kind('not-found'));
  pairing.approve(maria, asked.code);
  assert.throws(() => pairing.approve(maria, asked.code), kind('conflict'));
  const session = pairing.collect(asked.secret)!;
  assert.equal(auth.userOf(session).id, 'maria');
  assert.throws(() => pairing.collect(asked.secret), kind('not-found'));
});

test('requests expire and only a few may wait', () => {
  const { clock, maria, pairing } = world();
  const asked = pairing.start('TV');
  for (let i = 1; i < MAX_PENDING_PAIRINGS; i++) pairing.start('outra');
  assert.throws(() => pairing.start('demais'), kind('too-many'));
  clock.now += PAIRING_MS;
  assert.throws(() => pairing.approve(maria, asked.code), kind('not-found'));
  pairing.start('de novo');
});

test('sessions are stored as digests, survive a restart and end with the access', () => {
  const { maria, repositories, auth } = world();
  const token = auth.open(maria.id);
  assert.equal(repositories.sessions.list().some(session => session.id === token), false);
  const again = createAuth(repositories, hasher, { id: () => 'x', token: () => 'y', digest: value => `0000000${value.length}:${value}` }, () => 2_000);
  assert.equal(again.userOf(token).id, 'maria');
  again.revoke(maria.id);
  assert.throws(() => auth.userOf(token), kind('unauthenticated'));
});
