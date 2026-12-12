import { put } from "@vercel/blob";
import { MAX_ATLAS_UPLOAD_BYTES } from "../shared/atlas-upload.js";

const FREEIMAGE_UPLOAD_URL = "https://freeimage.host/api/1/upload";
const FREEIMAGE_HOSTS = new Set(["iili.io", "freeimage.host"]);
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SIGNATURE = Buffer.from("ffd8ff", "hex");

async function uploadToFreeimage(image, filename, mime, key, request) {
  const form = new FormData();
  form.set("key", key);
  form.set("action", "upload");
  form.set("format", "json");
  form.set("source", new Blob([image], { type: mime }), filename);

  const signal = AbortSignal.timeout(15000);
  const response = await request(FREEIMAGE_UPLOAD_URL, {
    method: "POST",
    body: form,
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error(`Upload returned HTTP ${response.status}`);

  const result = await response.json();
  if (result?.status_code !== 200 || typeof result.image?.url !== "string") {
    throw new Error("Upload did not return an image");
  }

  const url = new URL(result.image.url);
  if (url.protocol !== "https:" || !FREEIMAGE_HOSTS.has(url.host) || url.username || url.password) {
    throw new Error("Upload returned an unexpected image URL");
  }

  // Verify that a public GET serves the full atlas, not a viewer or resized copy.
  const file = await request(url, { redirect: "error", signal });
  const contentType = file.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (file.status !== 200 || contentType !== mime || !file.body) {
    await file.body?.cancel();
    throw new Error("The image URL did not serve the expected image");
  }

  let offset = 0;
  for await (const chunk of file.body) {
    if (!image.subarray(offset, offset + chunk.length).equals(Buffer.from(chunk))) {
      throw new Error("The hosted image differs from the original");
    }
    offset += chunk.length;
  }
  if (offset !== image.length) throw new Error("The hosted image was incomplete");
  return url.href;
}

export function createAtlasUploadHandler({
  request = fetch,
  putBlob = put,
  env = process.env,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Use POST to upload an atlas." });
    }
    if (req.headers["content-type"] !== "application/octet-stream") {
      return res.status(415).json({ error: "Send the atlas as binary data." });
    }

    let image = req.body;
    if (!Buffer.isBuffer(image)) {
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_ATLAS_UPLOAD_BYTES) {
            return res.status(413).json({ error: "The atlas image is too large." });
          }
          chunks.push(chunk);
        }
      } catch {
        return res.status(400).json({ error: "Could not read the atlas image." });
      }
      image = Buffer.concat(chunks, size);
    }
    if (image.length > MAX_ATLAS_UPLOAD_BYTES) {
      return res.status(413).json({ error: "The atlas image is too large." });
    }

    const png = image.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
    const jpeg = image.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE);
    if (!png && !jpeg) return res.status(415).json({ error: "Upload a PNG or JPEG atlas." });

    const filename = png ? "atlas.png" : "atlas.jpg";
    const mime = png ? "image/png" : "image/jpeg";
    const key = env.FREEIMAGE_HOST_API_KEY?.trim();
    if (key) {
      try {
        const url = await uploadToFreeimage(image, filename, mime, key, request);
        return res.status(200).json({ url });
      } catch {
        console.warn("Freeimage.host atlas upload failed. Trying Vercel Blob.");
      }
    }

    const token = env.BLOB_READ_WRITE_TOKEN?.trim();
    if (token) {
      try {
        const blob = await putBlob(filename, image, {
          access: "public",
          addRandomSuffix: true,
          contentType: mime,
          abortSignal: AbortSignal.timeout(60000),
          token,
        });
        return res.status(200).json({ url: blob.url });
      } catch {
        console.error("Vercel Blob atlas upload failed.");
      }
    } else {
      console.error("Vercel Blob atlas upload is unconfigured.");
    }

    return res.status(502).json({ error: "Could not upload the atlas image. You can download it instead." });
  };
}

export default createAtlasUploadHandler();
