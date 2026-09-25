import crypto from 'crypto';
import type { Response } from 'express';
import RedisClient from '../config/redis.js';

/**
 * Shape of the user object stored in Redis and returned by /me.
 * The api-gateway reads the same JSON to authorise requests.
 */
export interface SessionUser {
  id: string;
  name: string | null;
  email?: string | null;
  googleId?: string | null;
  isAdmin: boolean;
}

export const SESSION_COOKIE = 'sessionId';
const SESSION_TTL_SECONDS = 60 * 60 * 24; // 24h

export const sessionKey = (sessionId: string) => `session:${sessionId}`;

/** Persist a session in Redis and attach the cookie to the response. */
export async function createSession(res: Response, user: SessionUser): Promise<string> {
  const sessionId = crypto.randomUUID();

  await RedisClient.set(sessionKey(sessionId), JSON.stringify(user), 'EX', SESSION_TTL_SECONDS);

  res.cookie(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_SECONDS * 1000,
    path: '/',
  });

  return sessionId;
}

export async function destroySession(res: Response, sessionId?: string): Promise<void> {
  if (sessionId) {
    await RedisClient.del(sessionKey(sessionId));
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}
