import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/atlas-upload.js';
import { HttpError, json, readBytes } from './http.js';

const signatures = [
  ['png', 'image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['jpg', 'image/jpeg', [255, 216, 255]],
];
const hosts = new Set(['iili.io', 'freeimage.host']);

export async function uploadAtlas(request, env, fetchImage = fetch) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to upload an atlas.', { Allow: 'POST' });
  if (request.headers.get('Content-Type') !== 'application/octet-stream') {
    throw new HttpError(415, 'Send the atlas as binary data.');
  }
  const bytes = await readBytes(request, MAX_ATLAS_UPLOAD_BYTES);
  const format = signatures.find(([, , signature]) => signature.every((byte, i) => bytes[i] === byte));
  if (!format) throw new HttpError(415, 'Upload a PNG or JPEG atlas.');
  const [extension, mime] = format;
  const key = env.FREEIMAGE_HOST_API_KEY?.trim();
  try {
    if (!key) throw Error('Upload unavailable');
    const form = new FormData();
    form.set('key', key);
    form.set('action', 'upload');
    form.set('format', 'json');
    form.set('source', new Blob([bytes], { type: mime }), `atlas.${extension}`);
    const signal = AbortSignal.timeout(15000);
    const response = await fetchImage('https://freeimage.host/api/1/upload', {
      method: 'POST', body: form, signal, redirect: 'error',
    });
    if (!response.ok) throw Error('Upload failed');
    const result = JSON.parse(new TextDecoder().decode(await readBytes(response, 32000)));
    if (result.status_code !== 200 || typeof result.image?.url !== 'string') throw Error('Invalid response');
    const url = new URL(result.image.url);
    if (url.protocol !== 'https:' || !hosts.has(url.host) || url.username || url.password) {
      throw Error('Unexpected image host');
    }
    const file = await fetchImage(url, { signal, redirect: 'error' });
    const type = file.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (file.status !== 200 || type !== mime) {
      await file.body?.cancel();
      throw Error('Unexpected image response');
    }
    const published = await readBytes(file, bytes.length);
    const originalHash = await crypto.subtle.digest('SHA-256', bytes);
    const publishedHash = new Uint8Array(await crypto.subtle.digest('SHA-256', published));
    if (published.length !== bytes.length ||
        !new Uint8Array(originalHash).every((byte, i) => byte === publishedHash[i])) {
      throw Error('Hosted file differs');
    }
    return json({ url: url.href });
  } catch {
    throw new HttpError(502, 'Could not upload the atlas image. You can download it instead.');
  }
}
