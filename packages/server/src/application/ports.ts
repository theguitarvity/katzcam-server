// What the use cases need from the outside world.
import type { Camera } from '../domain/camera.ts';
import type { Group, User } from '../domain/access.ts';

export type Repository<T extends { id: string }> = {
  list(): T[];
  save(item: T): void;
  remove(id: string): void;
};

export type Repositories = { cameras: Repository<Camera>; users: Repository<User>; groups: Repository<Group> };
export type PasswordHasher = { hash(password: string): string; verify(password: string, hash: string): boolean };
export type Ids = { id(): string; token(): string };
export type Clock = () => number;
