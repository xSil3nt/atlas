import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  advanceCardRef,
  ATLAS_COMMITTER,
  createInstallationToken,
  createCardBlob,
  isCommitOnBranch,
  prepareCardCommit,
  readCardFile,
} from '../worker/card-git.js';
import { CARDS_OWNER, CARDS_REPO } from '../shared/cards-source.js';

const baseSha = 'a'.repeat(40);
const nextSha = 'b'.repeat(40);
const treeSha = 'c'.repeat(40);

test('installation token is limited to the fixed repository and contents permission', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let binary = '';
  for (const byte of der) binary += String.fromCharCode(byte);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary)}\n-----END PRIVATE KEY-----`;
  let request;
  const result = await createInstallationToken({ GITHUB_APP_ID: '123', GITHUB_INSTALLATION_ID: '456', GITHUB_APP_PRIVATE_KEY: pem }, {
    now: () => 1_800_000_000_000,
    fetchImpl: async (url, init) => {
      request = { url, init };
      return Response.json({ token: 'installation-token', expires_at: 'later' });
    },
  });
  assert.equal(result.token, 'installation-token');
  assert.equal(request.url, 'https://api.github.com/app/installations/456/access_tokens');
  assert.deepEqual(JSON.parse(request.init.body), { repositories: [CARDS_REPO], permissions: { contents: 'write' } });
  assert.equal(request.init.headers['User-Agent'], 'Lifestitchr-Atlas');
  assert.match(request.init.headers.Authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
});

test('card artwork is uploaded as one base64 Git blob and returns only its SHA', async () => {
  let request;
  const sha = 'e'.repeat(40);
  const result = await createCardBlob('installation-token', new Uint8Array([0, 1, 127, 255]), {
    fetchImpl: async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return Response.json({ sha });
    },
  });
  assert.equal(result, sha);
  assert.equal(request.url, `https://api.github.com/repos/${CARDS_OWNER}/${CARDS_REPO}/git/blobs`);
  assert.equal(request.init.headers['User-Agent'], 'Lifestitchr-Atlas');
  assert.deepEqual(request.body, { content: 'AAF//w==', encoding: 'base64' });
});

test('GitHub PKCS#1 PEM works with the Worker Web Crypto signing path', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const result = await createInstallationToken({
    GITHUB_APP_ID: '123', GITHUB_INSTALLATION_ID: '456', GITHUB_APP_PRIVATE_KEY: privateKey,
  }, { fetchImpl: async () => Response.json({ token: 'fixture' }) });
  assert.equal(result.token, 'fixture');
});

test('card commit checks base, creates one tree and commit, records candidate before non-force ref advance', async () => {
  const calls = [];
  const outcomes = [
    { object: { sha: baseSha } },
    { tree: { sha: treeSha } },
    { sha: nextSha },
    { sha: 'd'.repeat(40) },
    { object: { sha: 'd'.repeat(40) } },
  ];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return Response.json(outcomes.shift());
  };
  const candidate = await prepareCardCommit({
    token: 'test-token',
    baseSha,
    message: 'Update Altar Familiar artwork',
    changes: { 'metadata.json': '{"artist":"Élan"}', 'cards/altar.png': { sha: 'e'.repeat(40) }, 'cards/old.png': null },
    fetchImpl,
  });
  const headSha = await advanceCardRef('test-token', candidate.commitSha, { fetchImpl });
  assert.equal(headSha, 'd'.repeat(40));
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[3].body.parents, [baseSha]);
  assert.equal(calls[3].body.message, 'Update Altar Familiar artwork');
  assert.equal(calls[3].body.author, undefined);
  assert.equal(calls[3].body.committer, undefined);
  assert.deepEqual(calls[4].body, { sha: 'd'.repeat(40), force: false });
  assert.deepEqual(calls[2].body.tree, [
    { path: 'metadata.json', mode: '100644', type: 'blob', content: '{"artist":"Élan"}' },
    { path: 'cards/altar.png', mode: '100644', type: 'blob', sha: 'e'.repeat(40) },
    { path: 'cards/old.png', mode: '100644', type: 'blob', sha: null },
  ]);
});

test('stale base is rejected before creating a commit', async () => {
  let calls = 0;
  await assert.rejects(prepareCardCommit({
    token: 'test-token',
    baseSha,
    message: 'Change card',
    changes: { 'metadata.json': '{}' },
    fetchImpl: async () => { calls += 1; return Response.json({ object: { sha: nextSha } }); },
  }), error => error.status === 409 && error.currentSha === nextSha);
  assert.equal(calls, 1);
});

test('paths are restricted and recovery helpers inspect branch ancestry and advance ref', async () => {
  await assert.rejects(readCardFile('token', '../secrets', baseSha, { fetchImpl: async () => assert.fail('must not fetch') }), /path is not allowed/);
  const responses = [
    { status: 'ahead' },
    { object: { sha: nextSha } },
  ];
  const fetchImpl = async () => Response.json(responses.shift());
  assert.equal(await isCommitOnBranch('token', baseSha, nextSha, { fetchImpl }), true);
  assert.equal(await advanceCardRef('token', nextSha, { fetchImpl }), nextSha);
});

test('card commit records author and defaults committer to the Atlas bot', async () => {
  const calls = [];
  const outcomes = [
    { object: { sha: baseSha } },
    { tree: { sha: treeSha } },
    { sha: nextSha },
    { sha: 'd'.repeat(40) },
  ];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return Response.json(outcomes.shift());
  };
  await prepareCardCommit({
    token: 'test-token',
    baseSha,
    message: 'Update Altar Familiar',
    author: { name: 'Nemesystroid', email: 'atlas@shazin.dev' },
    changes: { 'metadata.json': '{}' },
    fetchImpl,
  });
  assert.deepEqual(ATLAS_COMMITTER, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
  assert.deepEqual(calls[3].body.author, { name: 'Nemesystroid', email: 'atlas@shazin.dev' });
  assert.deepEqual(calls[3].body.committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
});

test('card commit sanitizes unsafe Git identity values and falls back cleanly', async () => {
  const commitBodies = [];
  const runCommit = async author => {
    const outcomes = [
      { object: { sha: baseSha } },
      { tree: { sha: treeSha } },
      { sha: nextSha },
      { sha: 'd'.repeat(40) },
    ];
    await prepareCardCommit({
      token: 'test-token',
      baseSha,
      message: 'Update card',
      author,
      changes: { 'metadata.json': '{}' },
      fetchImpl: async (url, init = {}) => {
        if (String(url).endsWith('/git/commits') && init.method === 'POST') {
          commitBodies.push(JSON.parse(init.body));
        }
        return Response.json(outcomes.shift());
      },
    });
  };
  await runCommit({ name: ' <Nem>\n... ', email: 'not an email' });
  await runCommit({ name: '<<<...>>>', email: '' });
  assert.deepEqual(commitBodies[0].author, { name: 'Nem', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
  assert.deepEqual(commitBodies[0].committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
  assert.deepEqual(commitBodies[1].author, { name: 'Atlas admin', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
  assert.deepEqual(commitBodies[1].committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
});
