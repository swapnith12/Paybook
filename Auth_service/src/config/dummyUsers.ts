import type { SessionUser } from '../utils/session.js';

/**
 * Development-only email/password accounts.
 * They never touch the database; a successful login just creates a Redis
 * session with the same shape a Google login produces.
 *
 * Disable by setting ENABLE_DUMMY_LOGIN=false.
 */
export interface DummyUser extends SessionUser {
  email: string;
  password: string;
}

export const DUMMY_USERS: DummyUser[] = [
  {
    id: 'dummy-reader',
    name: 'Demo Reader',
    email: 'user@example.com',
    password: 'user123',
    googleId: null,
    isAdmin: false,
  },
  {
    id: 'dummy-admin',
    name: 'Demo Admin',
    email: 'admin@example.com',
    password: 'admin123',
    googleId: null,
    isAdmin: true,
  },
];

export const isDummyLoginEnabled = () => process.env.ENABLE_DUMMY_LOGIN !== 'false';

export const findDummyUser = (email: string, password: string): DummyUser | undefined =>
  DUMMY_USERS.find(
    (u) => u.email.toLowerCase() === email.trim().toLowerCase() && u.password === password
  );
