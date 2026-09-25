import type { Request, Response, NextFunction } from "express";
import RedisClient from "../config/redis.js";
import { SESSION_COOKIE, sessionKey } from "../utils/session.js";

/**
 * Validates the `sessionId` cookie against Redis and attaches the stored
 * user to `req.user`. This mirrors the api-gateway's authenticate middleware,
 * so a session created here is accepted everywhere.
 */
export const isAuthenticated = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const sessionId: string | undefined = req.cookies?.[SESSION_COOKIE];

  if (!sessionId) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized - No session",
    });
  }

  try {
    const userData = await RedisClient.get(sessionKey(sessionId));

    if (!userData) {
      res.clearCookie(SESSION_COOKIE, { path: "/" });
      return res.status(401).json({
        success: false,
        message: "Session expired or invalid",
      });
    }

    req.user = JSON.parse(userData);
    return next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};
