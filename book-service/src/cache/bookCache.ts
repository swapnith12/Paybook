import redis from "../config/redis";
import { prisma } from "../config/prisma";
import type { CatalogEvent } from "../config/kafka";

/**
 * Cache-aside for the book catalog.
 *
 * Values are stored as the exact JSON string sent to clients, so a cache hit
 * skips both the MongoDB round trip and JSON serialisation.
 */
const TTL_SECONDS = Number(process.env.BOOK_CACHE_TTL_SECONDS) || 300;

export const keys = {
  all: "books:all",
  byId: (id: string) => `books:id:${id}`,
};

export type CacheStatus = "HIT" | "MISS" | "BYPASS";

/** Returns the cached JSON, or null on a miss or when Redis is unavailable. */
async function read(key: string): Promise<{ json: string | null; status: CacheStatus }> {
  try {
    const json = await redis.get(key);
    return { json, status: json === null ? "MISS" : "HIT" };
  } catch {
    return { json: null, status: "BYPASS" };
  }
}

function write(key: string, json: string): void {
  redis.set(key, json, "EX", TTL_SECONDS).catch(() => {
    /* cache is best-effort */
  });
}

export const loadAllBooksFromDb = () => prisma.book.findMany({ orderBy: { createdAt: "desc" } });

export const loadBookFromDb = (id: string) => prisma.book.findUnique({ where: { id } });

export async function getAllBooksCached(): Promise<{ json: string; status: CacheStatus }> {
  const cached = await read(keys.all);
  if (cached.json !== null) return { json: cached.json, status: "HIT" };

  const json = JSON.stringify(await loadAllBooksFromDb());
  if (cached.status === "MISS") write(keys.all, json);
  return { json, status: cached.status };
}

/** `json` is null when the book does not exist (not cached, so 404s stay accurate). */
export async function getBookCached(id: string): Promise<{ json: string | null; status: CacheStatus }> {
  const cached = await read(keys.byId(id));
  if (cached.json !== null) return { json: cached.json, status: "HIT" };

  const book = await loadBookFromDb(id);
  if (!book) return { json: null, status: cached.status };

  const json = JSON.stringify(book);
  if (cached.status === "MISS") write(keys.byId(id), json);
  return { json, status: cached.status };
}

/** Called synchronously on every write so no request can read stale data. */
export async function invalidate(bookId: string): Promise<void> {
  await redis.del(keys.all, keys.byId(bookId)).catch(() => {
    /* if Redis is down there is nothing to invalidate */
  });
}

/**
 * Kafka consumer handler: rebuild the entries a write just invalidated, so the
 * first read after an upload/update/delete is still a cache hit.
 */
export async function warmFromEvent(event: CatalogEvent): Promise<void> {
  write(keys.all, JSON.stringify(await loadAllBooksFromDb()));

  if (event.type === "BOOK_DELETED") {
    await redis.del(keys.byId(event.bookId)).catch(() => {});
    return;
  }
  const book = await loadBookFromDb(event.bookId);
  if (book) write(keys.byId(event.bookId), JSON.stringify(book));
}
