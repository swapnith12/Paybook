import "dotenv/config";
import { v2 as cloudinary } from "cloudinary";

// Accept both naming conventions (.env uses CLOUDINARY_*, older code used CLOUD_NAME/API_KEY/API_SECRET)
const cloud_name = process.env.CLOUDINARY_NAME || process.env.CLOUDINARY_CLOUD_NAME || process.env.CLOUD_NAME;
const api_key = process.env.CLOUDINARY_API_KEY || process.env.API_KEY;
const api_secret = process.env.CLOUDINARY_API_SECRET || process.env.API_SECRET;

if (!cloud_name || !api_key || !api_secret) {
  console.warn(
    "[book-service] Cloudinary credentials missing. Set CLOUDINARY_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in .env"
  );
}

cloudinary.config({ cloud_name, api_key, api_secret, secure: true });

export default cloudinary;
