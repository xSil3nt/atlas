import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { uploadAtlas } from '../worker/upload.js';
import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/catalog.js';

const origin = 'http://127.0.0.1:8787';

test('legacy routes, share links, and event routes use the Atlas entry while retired APIs return JSON 404', async () => {
  const env = { APP_ORIGIN: origin, ASSETS: { fetch: request => new Response(new URL(request.url).pathname) } };
  for (const path of ['/packs?mode=normal', '/packs/index.html', '/anarchy', '/anarchy.html', '/share?mode=normal&name=My+Deck', '/events', `/events/${'a'.repeat(64)}`]) {
    const response = await worker.fetch(new Request(origin + path), env);
    assert.equal(await response.text(), '/');
  }
  for (const path of ['/api', '/api/refresh', '/api/unknown']) {
    const response = await worker.fetch(new Request(origin + path, { headers: { Accept: 'text/html' } }), env);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Not found.' });
  }
});

test('Worker upload forwards the maximum-size sheet to ImgBB and checks the hosted image', async () => {
  const bytes = new Uint8Array(MAX_ATLAS_UPLOAD_BYTES);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const upload = () => new Request(origin + '/api/atlas-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  const url = 'https://i.ibb.co/maxsheet/atlas.png';
  const env = { IMGBB_KEY: 'fixture' };
  let badReadback = false;
  const provider = async (destination, init) => {
    assert.equal(init.redirect, 'manual');
    if (init.method === 'POST') {
      assert.equal(destination, 'https://api.imgbb.com/1/upload');
      assert.equal(init.body.get('key'), 'fixture');
      assert.equal(init.body.get('image').size, MAX_ATLAS_UPLOAD_BYTES);
      return Response.json({ success: true, status: 200, data: { url, image: { url } } });
    }
    assert.equal(String(destination), url);
    return badReadback
      ? new Response('<html>not an image</html>', { headers: { 'Content-Type': 'text/html' } })
      : new Response(bytes.slice(0, 64), { headers: { 'Content-Type': 'image/png' } });
  };
  assert.deepEqual(await (await uploadAtlas(upload(), env, provider)).json(), { url });
  badReadback = true;
  await assert.rejects(uploadAtlas(upload(), env, provider), { status: 502 });
});

test('upload fallback leaves the file unread if public hosting is unavailable', async () => {
  const request = new Request(origin + '/api/atlas-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(MAX_ATLAS_UPLOAD_BYTES),
  });
  await assert.rejects(uploadAtlas(request, {}), { status: 502 });
  assert.equal(request.bodyUsed, false);
});

test('maintenance flag pauses writes before using D1', async () => {
  const env = { APP_ORIGIN: origin, ATLAS_PAUSE_WRITES: '1' };
  const upload = await worker.fetch(new Request(origin + '/api/atlas-upload', { method: 'POST' }), env);
  assert.equal(upload.status, 503);
  const me = await worker.fetch(new Request(origin + '/api/me'), env);
  assert.deepEqual(await me.json(), { user: null });
});

test('ImgBB upload rejects unexpected hosts and returns 502 on provider failure', async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const makeRequest = () => new Request(origin + '/api/atlas-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  const env = { IMGBB_KEY: 'bb-key' };

  await assert.rejects(uploadAtlas(makeRequest(), env, async destination => {
    if (destination === 'https://api.imgbb.com/1/upload') {
      return Response.json({ success: true, status: 200, data: { url: 'https://evil.example/atlas.png' } });
    }
    throw new Error('should not fetch unexpected host');
  }), { status: 502 });

  await assert.rejects(uploadAtlas(makeRequest(), env, async () => Response.json({ error: 'down' }, { status: 500 })), { status: 502 });
});
