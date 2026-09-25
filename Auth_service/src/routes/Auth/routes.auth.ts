import { Router } from 'express';
import type { Request, Response } from 'express';
import passport from 'passport';
import { isGoogleConfigured } from '../../Auth/google.strategy.js';
import { prisma } from '../../utils/prisma.js';
import { isAuthenticated } from '../../middleware/auth.middleware.js';
import {
  createSession,
  destroySession,
  SESSION_COOKIE,
  type SessionUser,
} from '../../utils/session.js';
import { findDummyUser, isDummyLoginEnabled } from '../../config/dummyUsers.js';

const router = Router();

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:8080';

/**
 * 🔐 Get Current Logged-in User
 */
router.get('/me', isAuthenticated, async (req: Request, res: Response) => {
  return res.status(200).json({
    success: true,
    user: req.user,
  });
});

/**
 * 🧪 Dummy email/password login (development).
 * Creates a Redis session identical to the Google flow.
 */
router.post('/login', async (req: Request, res: Response) => {
  if (!isDummyLoginEnabled()) {
    return res.status(404).json({ success: false, message: 'Password login is disabled' });
  }

  const { email, password } = (req.body ?? {}) as { email?: string; password?: string };

  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password are required' });
  }

  const dummy = findDummyUser(email, password);
  if (!dummy) {
    return res.status(401).json({ success: false, message: 'Invalid email or password' });
  }

  try {
    const { password: _pw, ...user } = dummy;
    await createSession(res, user);
    return res.status(200).json({ success: true, user });
  } catch (error) {
    console.error('Dummy login error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

router.get('/google', (req: Request, res: Response, next) => {
  if (!isGoogleConfigured) {
    return res.status(503).json({
      success: false,
      message: 'Google login is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing)',
    });
  }
  return passport.authenticate('google', { scope: ['profile', 'email'], session: false })(req, res, next);
});

router.get(
  '/oauth2/redirect/google',
  (req: Request, res: Response, next) => {
    if (!isGoogleConfigured) {
      return res.redirect(`${FRONTEND_URL}/login?error=google_not_configured`);
    }
    return passport.authenticate('google', {
      session: false,
      failureRedirect: `${FRONTEND_URL}/login?error=google_failed`,
    })(req, res, next);
  },
  async (req: Request, res: Response) => {
    try {
      if (!req.user) {
        return res.redirect(`${FRONTEND_URL}/login?error=google_failed`);
      }

      await createSession(res, req.user as SessionUser);

      return res.redirect(FRONTEND_URL);
    } catch (error) {
      console.error('OAuth callback error:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
      });
    }
  }
);

router.post(
  '/makeAdmin',
  isAuthenticated,
  async (req: Request, res: Response) => {
    try {
      const { user } = req.body;

      const userDB = await prisma.user.findFirst({
        where: { name: user },
      });

      if (!userDB) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      if (userDB.isAdmin) {
        return res.status(400).json({
          success: false,
          message: 'User is already admin',
        });
      }

      const updatedUser = await prisma.user.update({
        where: { id: userDB.id },
        data: { isAdmin: true },
      });

      return res.status(200).json({
        success: true,
        user: updatedUser,
      });
    } catch (error) {
      console.error('MakeAdmin error:', error);
      return res.status(500).json({
        success: false,
        message: 'Internal server error',
      });
    }
  }
);

/**
 * Logout is idempotent: it clears whatever session exists and never 401s.
 */
router.post('/logout', async (req: Request, res: Response) => {
  try {
    await destroySession(res, req.cookies?.[SESSION_COOKIE]);

    return res.status(200).json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({
      success: false,
      message: 'Logout failed',
    });
  }
});

export default router;
