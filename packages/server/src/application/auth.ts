// Login with rate limiting, and sessions that outlive a restart.
import { ADMIN_USERNAME, LOGIN_ATTEMPTS, LOGIN_WINDOW_MS, SESSION_SECONDS } from '../constants.ts';
import type { User } from '../domain/access.ts';
import { DomainError } from '../domain/errors.ts';
import type { Clock, Ids, PasswordHasher, Repositories } from './ports.ts';

export function createAuth(repositories: Repositories, hasher: PasswordHasher, ids: Ids, now: Clock = Date.now) {
  const { sessions } = repositories;
  let failures: number[] = [];
  // Verified even for unknown users, so timing does not tell which names exist.
  const decoy = hasher.hash(ids.token());

  const find = (token: string) => {
    const id = ids.digest(token);
    return sessions.list().find(session => session.id === id);
  };
  /** A new session for someone already identified. */
  const open = (userId: string): string => {
    for (const session of sessions.list()) if (session.expires <= now()) sessions.remove(session.id);
    const token = ids.token();
    sessions.save({ id: ids.digest(token), userId, expires: now() + SESSION_SECONDS * 1000 });
    return token;
  };

  return {
    open,

    login(username: unknown, password: unknown): string {
      failures = failures.filter(time => time > now() - LOGIN_WINDOW_MS);
      if (failures.length >= LOGIN_ATTEMPTS) throw new DomainError('too-many', 'muitas tentativas; espere um minuto');
      const name = String(username || ADMIN_USERNAME).trim().toLowerCase();
      const user = repositories.users.list().find(u => u.username === name);
      const matches = hasher.verify(String(password ?? ''), user?.passwordHash ?? decoy);
      if (!user || !matches) {
        failures.push(now());
        throw new DomainError('unauthenticated', 'usuário ou senha incorretos');
      }
      return open(user.id);
    },

    /** The user behind a session, read fresh so that role and groups are current. */
    userOf(token: string | undefined): User {
      const session = token ? find(token) : undefined;
      const user = session && session.expires > now() ? repositories.users.list().find(u => u.id === session.userId) : undefined;
      if (!user) throw new DomainError('unauthenticated', 'entre novamente');
      return user;
    },

    /** The user behind a session, once they have a password of their own. */
    readyUserOf(token: string | undefined): User {
      const user = this.userOf(token);
      if (user.mustChangePassword) throw new DomainError('forbidden', 'defina uma nova senha antes de continuar');
      return user;
    },

    logout(token: string | undefined): void {
      if (token) sessions.remove(ids.digest(token));
    },

    revoke(userId: string): void {
      for (const session of sessions.list()) if (session.userId === userId) sessions.remove(session.id);
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
