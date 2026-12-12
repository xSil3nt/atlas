import assert from "node:assert/strict";
import { test } from "node:test";
import { createAtlasUploadHandler } from "../api/atlas-upload.js";
import { MAX_ATLAS_UPLOAD_BYTES } from "../shared/atlas-upload.js";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ZkAAAAASUVORK5CYII=", "base64");
const originalUrl = "https://iili.io/atlas.png";
const blobUrl = "https://atlas.public.blob.vercel-storage.com/atlas-random.png";
const uploadReply = (url = originalUrl) => Response.json({
  status_code: 200,
  image: { url, display_url: "https://iili.io/atlas.md.png" },
});

async function upload(options, overrides = {}) {
  const req = {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: image,
    ...overrides,
  };
  const result = {};
  const res = {
    status(code) { result.code = code; return this; },
    json(body) { result.body = body; },
    setHeader(name, value) { result[name] = value; },
  };
  await createAtlasUploadHandler(options)(req, res);
  return result;
}

const env = { FREEIMAGE_HOST_API_KEY: "test-key", BLOB_READ_WRITE_TOKEN: "test-token" };

test("returns the verified original Freeimage.host image", async (t) => {
  const request = t.mock.fn(async (url, options) => {
    if (options.method !== "POST") {
      assert.equal(url.href, originalUrl);
      assert.equal(options.redirect, "error");
      return new Response(image, { headers: { "content-type": "image/png" } });
    }
    assert.equal(url, "https://freeimage.host/api/1/upload");
    assert.equal(options.body.get("key"), env.FREEIMAGE_HOST_API_KEY);
    assert.equal(options.body.get("source").type, "image/png");
    assert.deepEqual(Buffer.from(await options.body.get("source").arrayBuffer()), image);
    return uploadReply();
  });
  const putBlob = t.mock.fn();
  assert.deepEqual(await upload({ request, putBlob, env }), {
    code: 200, body: { url: originalUrl },
  });
  assert.equal(request.mock.callCount(), 2);
  assert.equal(putBlob.mock.callCount(), 0);
});

const failures = {
  "upload timeout": () => { throw new DOMException("Timed out", "TimeoutError"); },
  "upload HTTP failure": () => new Response(null, { status: 503 }),
  "malformed JSON": () => new Response("<html>"),
  "provider rejection": () => Response.json({ status_code: 400, error: { message: "Rejected" } }),
  "unexpected image host": () => uploadReply("https://example.org/atlas.png"),
  "unavailable original": (_, options) => options.method === "POST"
    ? uploadReply() : new Response(null, { status: 404 }),
  "viewer instead of image": (_, options) => options.method === "POST"
    ? uploadReply() : new Response("<html>", { headers: { "content-type": "text/html" } }),
  "different image bytes": (_, options) => options.method === "POST"
    ? uploadReply() : new Response(Buffer.concat([image, Buffer.from([1])]), { headers: { "content-type": "image/png" } }),
};

for (const [failure, request] of Object.entries(failures)) {
  test(`falls back to Vercel Blob after ${failure}`, async (t) => {
    const putBlob = t.mock.fn(async (filename, bytes, options) => {
      assert.equal(filename, "atlas.png");
      assert.deepEqual(bytes, image);
      assert.equal(options.access, "public");
      assert.equal(options.contentType, "image/png");
      assert.equal(options.addRandomSuffix, true);
      assert.equal(options.token, env.BLOB_READ_WRITE_TOKEN);
      return { url: blobUrl };
    });
    assert.deepEqual(await upload({ request, putBlob, env }), {
      code: 200, body: { url: blobUrl },
    });
    assert.equal(putBlob.mock.callCount(), 1);
  });
}

test("offers a download when both providers fail", async () => {
  const result = await upload({
    request: failures["provider rejection"],
    putBlob: async () => { throw new Error("Blob unavailable"); },
    env,
  });
  assert.deepEqual(result, {
    code: 502,
    body: { error: "Could not upload the atlas image. You can download it instead." },
  });
});

test("uses Blob when the Freeimage.host key is absent", async (t) => {
  const request = t.mock.fn();
  const result = await upload({
    request,
    putBlob: async () => ({ url: blobUrl }),
    env: { BLOB_READ_WRITE_TOKEN: "test-token" },
  });
  assert.equal(result.body.url, blobUrl);
  assert.equal(request.mock.callCount(), 0);
});

test("rejects invalid requests before contacting either provider", async (t) => {
  const request = t.mock.fn();
  const putBlob = t.mock.fn();
  const options = { request, putBlob, env };
  assert.equal((await upload(options, { method: "GET" })).code, 405);
  assert.equal((await upload(options, { headers: {} })).code, 415);
  assert.equal((await upload(options, { body: Buffer.from("invalid") })).code, 415);
  assert.equal((await upload(options, { body: Buffer.alloc(MAX_ATLAS_UPLOAD_BYTES + 1) })).code, 413);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(putBlob.mock.callCount(), 0);
});
