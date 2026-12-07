import { put } from "@vercel/blob";
import { MAX_ATLAS_UPLOAD_BYTES } from "../shared/atlas-upload.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST to upload an atlas." });
  }
  if (req.headers["content-type"] !== "application/octet-stream") {
    return res.status(415).json({ error: "Send the atlas as binary data." });
  }

  try {
    let image = req.body;
    if (!Buffer.isBuffer(image)) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_ATLAS_UPLOAD_BYTES) {
          return res.status(413).json({ error: "The atlas image is too large." });
        }
        chunks.push(chunk);
      }
      image = Buffer.concat(chunks);
    }
    if (image.length > MAX_ATLAS_UPLOAD_BYTES) {
      return res.status(413).json({ error: "The atlas image is too large." });
    }

    const png = image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    const jpeg = image.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
    if (!png && !jpeg) return res.status(415).json({ error: "Upload a PNG or JPEG atlas." });

    const extension = png ? "png" : "jpg";
    const mime = png ? "image/png" : "image/jpeg";
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = await put(`atlas.${extension}`, image, {
        access: "public",
        addRandomSuffix: true,
        contentType: mime,
        abortSignal: AbortSignal.timeout(75000),
      });
      return res.status(200).json({ url: blob.url });
    }

    const form = new FormData();
    form.set("reqtype", "fileupload");
    const userhash = process.env.CATBOX_USERHASH?.trim();
    if (userhash) form.set("userhash", userhash);
    form.set("fileToUpload", new Blob([image], { type: mime }), `atlas.${extension}`);
    const response = await fetch("https://catbox.moe/user/api.php", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(75000),
    });
    const url = (await response.text()).trim();
    if (/^https:\/\/files\.catbox\.moe\/[a-z0-9]+\.(png|jpg|jpeg)$/i.test(url)) {
      // Catbox can return a file URL with HTTP 500 even when the upload succeeds.
      if (response.ok) return res.status(200).json({ url });
      const file = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(3000) });
      if (file.ok && file.headers.get("content-type") === mime) {
        return res.status(200).json({ url });
      }
    }
    if (response.status === 412 && /^invalid uploader\.?$/i.test(url)) {
      console.error("Catbox rejected the Atlas uploader", { authenticated: Boolean(userhash) });
      const error = userhash
        ? "Catbox rejected the configured uploader. You can download the atlas image instead."
        : "Catbox rejected anonymous uploads. You can download the atlas image instead.";
      return res.status(502).json({ error });
    }
    const detail = /^[\w ,.'?!:()-]{1,160}$/.test(url) ? ` ${url}` : "";
    return res.status(502).json({ error: `Catbox upload failed (HTTP ${response.status}).${detail}` });
  } catch (error) {
    console.error("Atlas upload failed", error);
    return res.status(502).json({ error: "Could not upload the atlas image. You can download it instead." });
  }
}
