import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/catalog.js';
import { HttpError, json, readBytes } from './http.js';

const signatures = [
  ['png', 'image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['jpg', 'image/jpeg', [255, 216, 255]],
];
const imgbbHosts = new Set(['i.ibb.co']);
const decoder = new TextDecoder();
const unavailable = 'Could not upload the atlas image. You can download it instead.';

async function providerHttpError(response) {
  let detail = '';
  if (response.body) {
    const reader = response.body.getReader();
    const buf = new Uint8Array(512);
    let filled = 0;
    try {
      while (filled < 512) {
        const { value, done } = await reader.read();
        if (done) break;
        const take = Math.min(value.length, 512 - filled);
        buf.set(value.subarray(0, take), filled);
        filled += take;
      }
    } catch {
      // Ignore stream read errors when formatting upstream error message.
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (filled > 0) {
      const text = decoder.decode(buf.subarray(0, filled));
      try {
        const parsed = JSON.parse(text);
        const code = parsed?.error?.code;
        const msg = parsed?.error?.message;
        if (msg) detail = ` (code ${code ?? '?'}): ${String(msg).slice(0, 120)}`;
      } catch {
        const clean = text.replace(/\s+/g, ' ').trim();
        if (clean && !clean.startsWith('<')) detail = `: ${clean.slice(0, 120)}`;
      }
    }
  }
  return new Error(`HTTP ${response.status}${detail}`);
}

async function verifyHostedImage(url, signal, fetchImage) {
  const file = await fetchImage(url, { signal, redirect: 'manual' });
  const type = file.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (file.status !== 200 || (type !== 'image/png' && type !== 'image/jpeg') || !file.body) {
    await file.body?.cancel();
    throw new Error('Unexpected image response');
  }
  const reader = file.body.getReader();
  const head = new Uint8Array(8);
  let filled = 0;
  try {
    while (filled < 8) {
      const { value, done } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, 8 - filled);
      head.set(value.subarray(0, take), filled);
      filled += take;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!signatures.some(([, , sig]) => filled >= sig.length && sig.every((byte, i) => head[i] === byte))) {
    throw new Error('Unexpected image bytes');
  }
}

async function uploadToImgbb(bytes, extension, mime, key, fetchImage) {
  const form = new FormData();
  form.set('key', key);
  form.set('image', new Blob([bytes], { type: mime }), `atlas.${extension}`);
  const signal = AbortSignal.timeout(15000);
  const response = await fetchImage('https://api.imgbb.com/1/upload', {
    method: 'POST', body: form, signal, redirect: 'manual',
  });
  if (!response.ok) throw await providerHttpError(response);
  const result = JSON.parse(decoder.decode(await readBytes(response, 64000)));
  const rawUrl = result.data?.image?.url || result.data?.url;
  if (result.success !== true || result.status !== 200 || typeof rawUrl !== 'string') {
    throw new Error('Invalid response');
  }
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || !imgbbHosts.has(url.host) || url.username || url.password) {
    throw new Error('Unexpected image host');
  }
  await verifyHostedImage(url, signal, fetchImage);
  return url.href;
}

async function cachedUpload(db, bytes, extension, mime, key, fetchImage) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const lease = crypto.randomUUID();
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    const row = await db.prepare('SELECT url FROM atlas_uploads WHERE hash = ?').bind(hash).first();
    if (row?.url) {
      try {
        const url = new URL(row.url);
        if (url.protocol !== 'https:' || !imgbbHosts.has(url.host) || url.username || url.password) throw new Error('Unexpected image host');
        await verifyHostedImage(url, AbortSignal.timeout(5000), fetchImage);
        return url.href;
      } catch {
        await db.prepare('DELETE FROM atlas_uploads WHERE hash = ? AND url = ?').bind(hash, row.url).run();
        continue;
      }
    }
    const acquired = await db.prepare(`INSERT INTO atlas_uploads(hash, lease, lease_until) VALUES (?, ?, unixepoch() + 40)
      ON CONFLICT(hash) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until
      WHERE atlas_uploads.url IS NULL AND atlas_uploads.lease_until < unixepoch()
      RETURNING lease`).bind(hash, lease).first();
    if (acquired) {
      try {
        const url = await uploadToImgbb(bytes, extension, mime, key, fetchImage);
        await db.prepare('UPDATE atlas_uploads SET url = ?, lease = NULL, lease_until = 0 WHERE hash = ? AND lease = ?')
          .bind(url, hash, lease).run();
        return url;
      } catch (error) {
        await db.prepare('DELETE FROM atlas_uploads WHERE hash = ? AND lease = ?').bind(hash, lease).run();
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Another upload is still in progress');
}

export async function uploadAtlas(request, env, fetchImage = fetch) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to upload an atlas.', { Allow: 'POST' });
  if (request.headers.get('Content-Type') !== 'application/octet-stream') {
    throw new HttpError(415, 'Send the atlas as binary data.');
  }
  const imgbbKey = env.IMGBB_KEY?.trim();
  if (!imgbbKey) {
    if (Number(request.headers.get('Content-Length')) > MAX_ATLAS_UPLOAD_BYTES) {
      throw new HttpError(413, 'The upload is too large.');
    }
    throw new HttpError(502, unavailable);
  }
  const bytes = await readBytes(request, MAX_ATLAS_UPLOAD_BYTES);
  const format = signatures.find(([, , signature]) => signature.every((byte, i) => bytes[i] === byte));
  if (!format) throw new HttpError(415, 'Upload a PNG or JPEG atlas.');
  const [extension, mime] = format;
  try {
    const url = env.DB
      ? await cachedUpload(env.DB, bytes, extension, mime, imgbbKey, fetchImage)
      : await uploadToImgbb(bytes, extension, mime, imgbbKey, fetchImage);
    return json({ url });
  } catch (error) {
    console.warn('ImgBB atlas upload failed:', error?.message || error?.name || 'unknown');
    throw new HttpError(502, unavailable);
  }
}
