import { Router, type Response } from 'express';
import cloudinary from '../config';
import { prisma } from '../config/prisma';
import multer from 'multer';
import streamifier from "streamifier";
import {
  getAllBooksCached,
  getBookCached,
  invalidate,
  loadAllBooksFromDb,
  loadBookFromDb,
  type CacheStatus,
} from '../cache/bookCache';
import { publishCatalogEvent, type CatalogEvent } from '../config/kafka';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
});

interface CloudinaryUploadResult {
  public_id: string;
  secure_url: string;
  resource_type: string;
  format?: string;
  pages?: number;
  bytes?: number;
}

/** Upload an in-memory buffer to Cloudinary (books/ folder). */
const uploadFromBuffer = (buffer: Buffer): Promise<CloudinaryUploadResult> =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "books",
        resource_type: "auto",
      },
      (error, result) => {
        if (error || !result) reject(error ?? new Error("Empty Cloudinary response"));
        else resolve(result as unknown as CloudinaryUploadResult);
      }
    );

    streamifier.createReadStream(buffer).pipe(stream);
  });

/**
 * Cloudinary can render page 1 of a PDF as an image. Only possible when the
 * asset was stored as an `image` resource (PDFs are), not `raw`.
 */
const deriveCoverUrl = (result: CloudinaryUploadResult): string | null => {
  if (result.resource_type !== "image") return null;
  return cloudinary.url(result.public_id, {
    resource_type: "image",
    format: "jpg",
    page: 1,
    width: 400,
    height: 600,
    crop: "fill",
    secure: true,
  });
};

const toOptionalString = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length ? t : null;
};

const toOptionalInt = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};

/** Parse the optional catalog metadata fields sent with upload/update. */
const parseMetadata = (body: Record<string, unknown>) => ({
  author: toOptionalString(body.author),
  genre: toOptionalString(body.genre),
  description: toOptionalString(body.description),
  coverUrl: toOptionalString(body.coverUrl),
  publishedYear: toOptionalInt(body.publishedYear),
});

/** Send a pre-serialised JSON body with cache diagnostics for Postman / the benchmark. */
const sendJson = (res: Response, json: string, cache: CacheStatus | "NONE", startedAt: bigint) => {
  const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
  res
    .status(200)
    .set({
      "Content-Type": "application/json; charset=utf-8",
      "X-Cache": cache,
      "Server-Timing": `app;dur=${ms.toFixed(1)};desc="cache ${cache}"`,
    })
    .send(json);
};

/** Fire after a successful write: drop stale cache now, re-warm via Kafka. */
const afterWrite = async (type: CatalogEvent["type"], bookId: string) => {
  await invalidate(bookId);
  publishCatalogEvent({ type, bookId, timestamp: Date.now() });
};

// ---------------------------------------------------------------------------
// Baseline endpoints: MongoDB only. No Redis, no Kafka.
// Same queries and payload as the cached routes, so the two are directly
// comparable in the p95 benchmark. Must be registered before "/:id".
// ---------------------------------------------------------------------------
router.get("/direct/allBooks", async (_req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    sendJson(res, JSON.stringify(await loadAllBooksFromDb()), "NONE", startedAt);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to load books" });
  }
});

router.get("/direct/:id", async (req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    const book = await loadBookFromDb(req.params.id.toString());
    if (!book) return res.status(404).json({ message: "Book not found" });
    sendJson(res, JSON.stringify(book), "NONE", startedAt);
  } catch (error) {
    // Prisma throws on malformed ObjectIds; treat as not found.
    console.error(error);
    res.status(404).json({ message: "Book not found" });
  }
});

// ---------------------------------------------------------------------------
// Cached endpoints (used by the frontend): Redis cache-aside, Kafka re-warm.
// ---------------------------------------------------------------------------
router.get("/allBooks", async (_req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    const { json, status } = await getAllBooksCached();
    sendJson(res, json, status, startedAt);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to load books" });
  }
});

router.get("/:id", async (req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    const { json, status } = await getBookCached(req.params.id.toString());
    if (json === null) return res.status(404).json({ message: "Book not found" });
    sendJson(res, json, status, startedAt);
  } catch (error) {
    // Prisma throws on malformed ObjectIds; treat as not found.
    console.error(error);
    res.status(404).json({ message: "Book not found" });
  }
});

router.post("/upload", upload.single("file"), async (req, res) => {
  try {
    const title = toOptionalString(req.body?.title);

    if (!title) {
      return res.status(400).json({ message: "Title required" });
    }

    if (!req.file) {
      return res.status(400).json({ message: "File required" });
    }

    const result = await uploadFromBuffer(req.file.buffer);
    const meta = parseMetadata(req.body ?? {});

    const book = await prisma.book.create({
      data: {
        title,
        cloudinaryId: result.public_id,
        fileUrl: result.secure_url,
        TotalPages: toOptionalInt(req.body?.pageCount) ?? result.pages ?? 0,
        ...meta,
        coverUrl: meta.coverUrl ?? deriveCoverUrl(result),
      },
    });

    await afterWrite("BOOK_CREATED", book.id);
    res.status(201).json(book);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Upload failed" });
  }
});

router.put("/update/:id", upload.single("file"), async (req, res) => {
  try {
    const id = req.params.id.toString();

    const existing = await prisma.book.findUnique({ where: { id } });

    if (!existing) {
      return res.status(404).json({ message: "Book not found" });
    }

    const meta = parseMetadata(req.body ?? {});
    const updatedData: Record<string, unknown> = { updatedAt: new Date() };

    const title = toOptionalString(req.body?.title);
    if (title) updatedData.title = title;

    // Only overwrite metadata fields that were actually sent
    for (const [key, value] of Object.entries(meta)) {
      if (req.body?.[key] !== undefined) updatedData[key] = value;
    }

    const pageCount = toOptionalInt(req.body?.pageCount);
    if (pageCount !== null) updatedData.TotalPages = pageCount;

    if (req.file) {
      await cloudinary.uploader.destroy(existing.cloudinaryId).catch((err: unknown) => {
        console.warn("Failed to delete old Cloudinary asset:", err);
      });

      const result = await uploadFromBuffer(req.file.buffer);

      updatedData.cloudinaryId = result.public_id;
      updatedData.fileUrl = result.secure_url;
      if (pageCount === null && result.pages) updatedData.TotalPages = result.pages;
      if (!meta.coverUrl && !existing.coverUrl) {
        updatedData.coverUrl = deriveCoverUrl(result);
      }
    }

    const updatedBook = await prisma.book.update({
      where: { id },
      data: updatedData,
    });

    await afterWrite("BOOK_UPDATED", id);
    res.json(updatedBook);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Update failed" });
  }
});

router.delete("/delete/:id", async (req, res) => {
  try {
    const id = req.params.id.toString();

    const book = await prisma.book.findUnique({ where: { id } });

    if (!book) {
      return res.status(404).json({ message: "Book not found" });
    }

    await cloudinary.uploader.destroy(book.cloudinaryId).catch((err: unknown) => {
      console.warn("Failed to delete Cloudinary asset:", err);
    });

    await prisma.book.delete({ where: { id } });

    await afterWrite("BOOK_DELETED", id);
    res.json({ message: "Book deleted successfully" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Delete failed" });
  }
});

export default router;
