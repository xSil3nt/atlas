import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { uploadAtlas } from '../worker/upload.js';
import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/atlas-upload.js';

const origin = 'http://127.0.0.1:8787';

test('legacy routes use the Atlas entry while retired APIs return JSON 404', async () => {
  const env = { ASSETS: { fetch: request => new Response(new URL(request.url).pathname) } };
  for (const path of ['/packs?mode=normal', '/packs/index.html', '/anarchy', '/anarchy.html']) {
    const response = await worker.fetch(new Request(origin + path), env);
    assert.equal(await response.text(), '/');
  }
  for (const path of ['/api', '/api/refresh', '/api/unknown']) {
    const response = await worker.fetch(new Request(origin + path, { headers: { Accept: 'text/html' } }), env);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Not found.' });
  }
});

test('Worker upload forwards the maximum-size sheet and checks the public original', async () => {
  const bytes = new Uint8Array(MAX_ATLAS_UPLOAD_BYTES);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const upload = () => new Request(origin + '/api/atlas-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  const url = 'https://iili.io/atlas.png';
  const env = { FREEIMAGE_HOST_API_KEY: 'fixture' };
  let altered = false;
  const provider = async (destination, init) => {
    assert.equal(init.redirect, 'error');
    if (init.method === 'POST') {
      assert.equal(destination, 'https://freeimage.host/api/1/upload');
      assert.equal(init.body.get('source').size, MAX_ATLAS_UPLOAD_BYTES);
      return Response.json({ status_code: 200, image: { url } });
    }
    assert.equal(String(destination), url);
    const file = bytes.slice();
    if (altered) file[file.length - 1] = 1;
    return new Response(file, { headers: { 'Content-Type': 'image/png' } });
  };
  assert.deepEqual(await (await uploadAtlas(upload(), env, provider)).json(), { url });
  altered = true;
  await assert.rejects(uploadAtlas(upload(), env, provider), { status: 502 });
});

test('maintenance flags pause writes and automatic event updates before using D1', async () => {
  const env = { APP_ORIGIN: origin, ATLAS_PAUSE_WRITES: '1', ATLAS_PAUSE_POLLING: '1' };
  const upload = await worker.fetch(new Request(origin + '/api/atlas-upload', { method: 'POST' }), env);
  const poll = await worker.fetch(new Request(origin + '/api/events/' + 'a'.repeat(64) + '/status'), env);
  assert.equal(upload.status, 503);
  assert.equal(poll.status, 503);
  assert.equal(poll.headers.get('Retry-After'), '120');
  const me = await worker.fetch(new Request(origin + '/api/me'), env);
  assert.deepEqual(await me.json(), { user: null });
});
