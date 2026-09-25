import { Router } from 'express';
import cloudinary from '../config';
import { prisma } from '../config/prisma';
import multer from 'multer';
import streamifier from "streamifier";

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

router.get("/allBooks", async (_req, res) => {
  try {
    const books = await prisma.book.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json(books);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Failed to load books" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const id = req.params.id.toString();
    const book = await prisma.book.findUnique({ where: { id } });

    if (!book) {
      return res.status(404).json({ message: "Book not found" });
    }

    res.json(book);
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

    res.json({ message: "Book deleted successfully" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Delete failed" });
  }
});

export default router;
