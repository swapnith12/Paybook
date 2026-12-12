import "dotenv/config";
import { Redis } from "ioredis";

/**
 * Shared Redis client for the book cache.
 *
 * Fails fast instead of queueing: if Redis is down, a cache read rejects
 * immediately and the route falls back to MongoDB, so a cache outage never
 * becomes a request outage.
 */
const redis = new Redis({
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  retryStrategy: (times) => Math.min(times * 200, 5000),
});

let lastErrorLog = 0;
redis.on("ready", () => console.log("[book-service] Redis connected"));
redis.on("error", (err: Error & { code?: string }) => {
  // Throttle: retryStrategy reconnects every few seconds while Redis is down.
  if (Date.now() - lastErrorLog > 30_000) {
    lastErrorLog = Date.now();
    console.warn("[book-service] Redis unavailable, serving from MongoDB:", err.message || err.code || err.name);
  }
});

export default redis;
