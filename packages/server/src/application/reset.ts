// A temporary password for someone locked out. Whoever can run this on the
// server already owns its data, so there is no actor to check.
import { validUsername, type User } from '../domain/access.ts';
import type { Ids, PasswordHasher, Repositories } from './ports.ts';

/**
 * Sets a random password that must be changed on first use. An unknown name
 * becomes a new administrator. The password is returned once and never stored.
 */
export function resetPassword(repositories: Repositories, hasher: PasswordHasher, ids: Ids, name: string): { password: string; created: boolean } {
  const username = validUsername(name);
  const password = ids.token().slice(0, 16);
  const existing = repositories.users.list().find(user => user.username === username);
  const user: User = existing ?? { id: ids.id(), username, passwordHash: '', role: 'admin', groupIds: [] };
  repositories.users.save({ ...user, passwordHash: hasher.hash(password), mustChangePassword: true });
  // Whoever was signed in with the old password is not any more.
  for (const session of repositories.sessions.list()) if (session.userId === user.id) repositories.sessions.remove(session.id);
  return { password, created: !existing };
}
