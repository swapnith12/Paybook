import { RequestHandler } from "express";
import redis from "../config/redis";

export const authenticate: RequestHandler = (req, res, next) => {
  const sessionId = req.cookies?.sessionId;

  if (!sessionId) {
    res.status(401).json({
      success: false,
      message: "Unauthorized - No session",
    });
    return;
  }

  redis.get(`session:${sessionId}`)
    .then((userData) => {
      if (!userData) {
        res.clearCookie("sessionId", { path: "/" });
        res.status(401).json({
          success: false,
          message: "Session expired or invalid",
        });
        return;
      }

      req.user = JSON.parse(userData);
      next();
    })
    .catch((error) => {
      console.error("Auth middleware error:", error);
      res.status(500).json({
        success: false,
        message: "Internal server error",
      });
    });
};

/** Must run after `authenticate`. */
export const requireAdmin: RequestHandler = (req, res, next) => {
  if (!req.user?.isAdmin) {
    res.status(403).json({
      success: false,
      message: "Forbidden - admin only",
    });
    return;
  }
  next();
};
