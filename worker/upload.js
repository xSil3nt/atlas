import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/catalog.js';
import { sha256Hex } from './auth.js';
import { HttpError, json, readBytes } from './http.js';

const signatures = [
  ['png', 'image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
  ['jpg', 'image/jpeg', [255, 216, 255]],
];
const hosts = new Set(['iili.io', 'freeimage.host']);
const decoder = new TextDecoder();
const unavailable = 'Could not upload the atlas image. You can download it instead.';

export async function uploadAtlas(request, env, fetchImage = fetch) {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST to upload an atlas.', { Allow: 'POST' });
  if (request.headers.get('Content-Type') !== 'application/octet-stream') {
    throw new HttpError(415, 'Send the atlas as binary data.');
  }
  const key = env.FREEIMAGE_HOST_API_KEY?.trim();
  if (!key) {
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
    const form = new FormData();
    form.set('key', key);
    form.set('action', 'upload');
    form.set('format', 'json');
    form.set('source', new Blob([bytes], { type: mime }), `atlas.${extension}`);
    const signal = AbortSignal.timeout(15000);
    const response = await fetchImage('https://freeimage.host/api/1/upload', {
      method: 'POST', body: form, signal, redirect: 'error',
    });
    if (!response.ok) throw new Error('Upload failed');
    const result = JSON.parse(decoder.decode(await readBytes(response, 32000)));
    if (result.status_code !== 200 || typeof result.image?.url !== 'string') throw new Error('Invalid response');
    const url = new URL(result.image.url);
    if (url.protocol !== 'https:' || !hosts.has(url.host) || url.username || url.password) {
      throw new Error('Unexpected image host');
    }
    const file = await fetchImage(url, { signal, redirect: 'error' });
    const type = file.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (file.status !== 200 || type !== mime) {
      await file.body?.cancel();
      throw new Error('Unexpected image response');
    }
    const published = await readBytes(file, bytes.length);
    if (published.length !== bytes.length || (await sha256Hex(bytes)) !== (await sha256Hex(published))) {
      throw new Error('Hosted file differs');
    }
    return json({ url: url.href });
  } catch {
    throw new HttpError(502, unavailable);
  }
}
