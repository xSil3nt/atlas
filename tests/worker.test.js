import { shareMode } from '../shared/modes.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { uploadAtlas } from '../worker/upload.js';
import { MAX_ATLAS_UPLOAD_BYTES } from '../shared/catalog.js';
import { createMemoryD1 } from './d1-helper.js';

const origin = 'http://127.0.0.1:8787';

test('identical sheets reuse hosted uploads, including concurrent requests, and replace missing images', async () => {
  const { DB } = createMemoryD1(['0010_atlas_uploads.sql']);
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42]);
  const request = data => new Request(origin + '/api/atlas-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: data,
  });
  let uploads = 0;
  let missing = false;
  const provider = async (destination, init) => {
    if (init.method === 'POST') {
      uploads++;
      await new Promise(resolve => setTimeout(resolve, 30));
      missing = false;
      const url = `https://i.ibb.co/sheet${uploads}/atlas.png`;
      return Response.json({ success: true, status: 200, data: { url } });
    }
    return missing ? new Response(null, { status: 404 }) : new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
  };
  const env = { DB, IMGBB_KEY: 'fixture' };
  const results = await Promise.all([uploadAtlas(request(bytes), env, provider), uploadAtlas(request(bytes), env, provider)]);
  assert.deepEqual(await results[0].json(), await results[1].json());
  assert.equal(uploads, 1);
  await uploadAtlas(request(new Uint8Array([...bytes, 7])), env, provider);
  assert.equal(uploads, 2);
  missing = true;
  const replaced = await (await uploadAtlas(request(bytes), env, provider)).json();
  assert.equal(uploads, 3);
  assert.equal(replaced.url, 'https://i.ibb.co/sheet3/atlas.png');
});

test('old and new share links and event routes use the Atlas entry while retired APIs return JSON 404', async () => {
  const env = { APP_ORIGIN: origin, ASSETS: { fetch: request => new Response(new URL(request.url).pathname) } };
  for (const path of ['/packs?deck=abc', '/packs/index.html?res=abc', '/anarchy?res=abc', '/anarchy.html?deck=abc', '/share?mode=normal&name=My+Deck', '/events', `/events/${'a'.repeat(64)}`]) {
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

test('Worker routes /og/share/:token.jpg to stored preview bytes and rejects non-GET methods', async () => {
  const { sql, DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0003_decks.sql', '0007_deck_previews.sql', '0008_preview_format.sql', '0011_user_themes.sql'], { foreignKeys: true });
  const userId = '1'.repeat(64);
  const deckId = '2'.repeat(64);
  const shareToken = '3'.repeat(64);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  sql.prepare('INSERT INTO users(id, discord_id, display_name) VALUES (?, ?, ?)').run(userId, '123456', 'Tester');
  sql.prepare('INSERT INTO decks(id, owner, mode, name, share_token, revision, contents) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(deckId, userId, 'normal', 'Test Deck', shareToken, 1, '{"main":{},"resource":{}}');

  const env = { APP_ORIGIN: origin, DB };

  const missing = await worker.fetch(new Request(`${origin}/og/share/${shareToken}.jpg`), env);
  assert.equal(missing.status, 404);

  sql.prepare('INSERT INTO deck_previews(deck_id, revision, content_type, theme_color, image, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(deckId, 1, 'image/jpeg', '#f4956a', jpeg, 1700000000);

  const present = await worker.fetch(new Request(`${origin}/og/share/${shareToken}.jpg?v=1-1700000000`), env);
  assert.equal(present.status, 200);
  assert.equal(present.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(present.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await present.arrayBuffer()), jpeg);

  const badMethod = await worker.fetch(new Request(`${origin}/og/share/${shareToken}.jpg`, { method: 'POST' }), env);
  assert.equal(badMethod.status, 405);
});

test('Worker uploads stateless share previews via POST /api/share-preview and serves /og/card/:id.jpg', async () => {
  const { DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0003_decks.sql', '0007_deck_previews.sql', '0008_preview_format.sql', '0011_user_themes.sql'], { foreignKeys: true });
  const env = { APP_ORIGIN: origin, DB };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

  const wrongOrigin = await worker.fetch(new Request(`${origin}/api/share-preview`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'image/jpeg' },
    body: jpeg,
  }), env);
  assert.equal(wrongOrigin.status, 403);

  const badType = await worker.fetch(new Request(`${origin}/api/share-preview`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'image/webp' },
    body: jpeg,
  }), env);
  assert.equal(badType.status, 415);

  const badBytes = await worker.fetch(new Request(`${origin}/api/share-preview`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'image/jpeg' },
    body: new Uint8Array([1, 2, 3, 4]),
  }), env);
  assert.equal(badBytes.status, 415);

  const uploaded = await worker.fetch(new Request(`${origin}/api/share-preview`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'image/jpeg', 'X-Atlas-Theme-Color': '#9333ea' },
    body: jpeg,
  }), env);
  assert.equal(uploaded.status, 200);
  const payload = await uploaded.json();
  assert.match(payload.id, /^[a-f0-9]{24}$/);
  assert.equal(payload.themeColor, '#9333ea');
  assert.equal(payload.contentType, 'image/jpeg');

  const getRes = await worker.fetch(new Request(`${origin}/og/card/${payload.id}.jpg`), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(getRes.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await getRes.arrayBuffer()), jpeg);

  const headRes = await worker.fetch(new Request(`${origin}/og/card/${payload.id}.jpg`, { method: 'HEAD' }), env);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('Content-Length'), String(jpeg.byteLength));
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  const badMethod = await worker.fetch(new Request(`${origin}/og/card/${payload.id}.jpg`, { method: 'POST' }), env);
  assert.equal(badMethod.status, 405);
});

test('only old share URLs inherit a mode from the page path', () => {
  for (const [path, mode] of [['/packs', null], ['/anarchy', null], ['/#packs', null],
    ['/packs/index.html?deck=x', 'pack'], ['/anarchy.html?res=x', 'anarchy'],
    ['/?deck=x#packs', 'pack'], ['/?res=x', 'normal'], ['/packs?mode=normal&deck=x', 'normal']]) {
    assert.equal(shareMode(new URL(path, origin)), mode);
  }
});
