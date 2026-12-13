import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ORIGIN, jsonRequest, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { cardEditorRoute, restoreCardMetadata } from '../worker/card-editor.js';
import { digest } from '../worker/auth.js';

test('revert restores the complete historical card while preserving current catalog fields and order', () => {
  const historical = {
    backs: { main: 'mainback.png', custom: true },
    editorNote: 'keep me',
    cards: [
      { path: 'Blood/One.png', name: 'One', id: '1', oldUnknown: { kept: true } },
      { path: 'Blood/Two.png', name: 'Old Two', id: '2', oldRule: 9 },
      { path: 'Blood/Three.png', name: 'Three', id: '3' },
    ],
  };
  const current = {
    backs: { main: 'mainback.png', custom: false },
    editorNote: 'newer note',
    cards: [
      { path: 'Blood/One.png', name: 'One', id: '1', oldUnknown: { kept: true } },
      { path: 'Blood/Two.png', name: 'New Two', id: '2', newUnknown: true },
      { path: 'Blood/Three.png', name: 'Three', id: '3' },
    ],
  };

  const result = restoreCardMetadata(current, historical, 'Blood/Two.png');
  assert.deepEqual(result.cards.map(card => card.path), current.cards.map(card => card.path));
  assert.deepEqual(result.cards[1], historical.cards[1]);
  assert.deepEqual(result.backs, current.backs);
  assert.equal(result.editorNote, 'newer note');
  assert.notEqual(result.cards, current.cards);
});

test('revert reinserts a deleted historical card and removes a card absent at the source revision', () => {
  const source = { cards: [{ path: 'Blood/A.png' }, { path: 'Heart/B.png' }] };
  const current = { label: 'latest', cards: [{ path: 'Heart/B.png' }, { path: 'Soul/C.png' }] };

  assert.deepEqual(restoreCardMetadata(current, source, 'Blood/A.png').cards, [source.cards[0], current.cards[0], current.cards[1]]);
  assert.deepEqual(restoreCardMetadata(current, source, 'Soul/C.png').cards, [current.cards[0]]);
});

test('first revert request claims its actor-bound operation before any Git API request', async () => {
  const actor = 'admin-user';
  const sessionToken = 'a'.repeat(64);
  const operationId = 'first-revert-fixture';
  const baseSha = 'b'.repeat(40);
  const sourceSha = 'c'.repeat(40);
  const records = new Map();
  let githubCalls = 0;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM sessions s JOIN users')) {
                return { id: actor, display_name: 'Admin', avatar: null, role: 'admin' };
              }
              if (sql.startsWith('INSERT INTO rate_limits')) return { requests: 1 };
              if (sql.includes('FROM card_editor_operations WHERE actor = ? AND operation_id = ?')) {
                return records.get(`${args[0]}:${args[1]}`) ?? null;
              }
              return null;
            },
            async run() {
              if (sql.startsWith('INSERT INTO card_editor_operations')) {
                records.set(`${args[0]}:${args[1]}`, {
                  actor: args[0], operation_id: args[1], base_sha: args[2], status: 'uploading',
                  result: args[3], candidate_sha: null, expires_at: Math.floor(Date.now() / 1000) + 1800,
                });
              } else if (sql.includes('SET result = ?')) {
                const row = records.get(`${args[1]}:${args[2]}`);
                if (row?.result === null) row.result = args[0];
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { githubCalls++; return originalFetch(...args); };
  try {
    const csrf = await digest('atlas-csrf:' + sessionToken);
    const request = jsonRequest('/api/admin/cards/revert', {
      method: 'POST',
      auth: { cookie: `__Host-atlas-session=${sessionToken}`, csrf },
      body: { operationId, baseSha, sourceSha, path: 'Blood/Fixture.png' },
    });
    await assert.rejects(
      cardEditorRoute(request, { APP_ORIGIN: ORIGIN, DB: db }, new URL(request.url)),
      /GitHub App configuration is incomplete/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  const record = records.get(`${actor}:${operationId}`);
  assert.equal(githubCalls, 0);
  assert.deepEqual(JSON.parse(record.result), { kind: 'revert', baseSha, sourceSha, path: 'Blood/Fixture.png' });
});

test('card editor commits attribute author from the admin account and optional GitHub author map', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const baseMetadata = JSON.parse(readFileSync(new URL('./fixtures/cards-metadata.json', import.meta.url), 'utf8'));
  const sessionToken = 'd'.repeat(64);
  const actor = 'a'.repeat(64);
  const discordId = '100000000000000001';

  async function runCommitCase(operationId, extraEnv, artistSuffix) {
    const { sql, DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0004_card_editor.sql', '0005_card_paths.sql']);
    const auth = await seedAccount(sql, { id: actor, discordId, name: 'Nemesystroid', role: 'admin', token: sessionToken });

    const baseSha = '1'.repeat(40);
    const baseTreeSha = '2'.repeat(40);
    const nextTreeSha = '3'.repeat(40);
    const candidateSha = '4'.repeat(40);
    let headSha = baseSha;
    const nextMetadata = structuredClone(baseMetadata);
    nextMetadata.cards[0].artist = `${nextMetadata.cards[0].artist} ${artistSuffix}`;
    const expectedPaths = [...new Set([...nextMetadata.cards.map(card => card.path), 'mainback.png', 'resback.png'])];
    const commitPayloads = [];

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.endsWith('/access_tokens')) return Response.json({ token: 'install-token', expires_at: 'later' });
      if (target.includes('/git/ref/heads/')) return Response.json({ object: { sha: headSha } });
      if (target.includes('/contents/metadata.json')) {
        return Response.json({ encoding: 'base64', content: Buffer.from(JSON.stringify(baseMetadata)).toString('base64') });
      }
      if (target.includes('/git/trees/')) {
        return Response.json({ truncated: false, tree: expectedPaths.map(path => ({ path, type: 'blob', size: 128 })) });
      }
      if (target.endsWith(`/git/commits/${baseSha}`)) return Response.json({ sha: baseSha, tree: { sha: baseTreeSha } });
      if (target.endsWith('/git/trees') && init.method === 'POST') return Response.json({ sha: nextTreeSha });
      if (target.endsWith('/git/commits') && init.method === 'POST') {
        commitPayloads.push(JSON.parse(init.body));
        return Response.json({ sha: candidateSha });
      }
      if (target.includes(`/compare/${candidateSha}...`)) {
        return Response.json({ status: headSha === candidateSha ? 'identical' : 'diverged' });
      }
      if (target.includes('/git/refs/heads/') && init.method === 'PATCH') {
        headSha = JSON.parse(init.body).sha;
        return Response.json({ object: { sha: headSha } });
      }
      if (target.endsWith(`/${candidateSha}/metadata.json`)) return Response.json(nextMetadata);
      throw new Error(`Unexpected fetch in test: ${init.method ?? 'GET'} ${target}`);
    };

    try {
      const request = jsonRequest('/api/admin/cards/commit', {
        method: 'POST',
        auth,
        body: {
          operationId,
          baseSha,
          message: 'Update Altar Familiar',
          changes: [{ path: 'metadata.json', content: JSON.stringify(nextMetadata, null, 2) }],
          images: [],
        },
      });
      const env = {
        APP_ORIGIN: ORIGIN,
        DB,
        GITHUB_APP_ID: '123',
        GITHUB_INSTALLATION_ID: '456',
        GITHUB_APP_PRIVATE_KEY: privateKey,
        ...extraEnv,
      };
      const response = await cardEditorRoute(request, env, new URL(request.url));
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, 'saved');
      assert.equal(commitPayloads.length, 1);
      return commitPayloads[0];
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  const defaultCommit = await runCommitCase('commit-default', {}, 'v1');
  assert.deepEqual(defaultCommit.author, { name: 'Nemesystroid', email: 'atlas@shazin.dev' });
  assert.deepEqual(defaultCommit.committer, { name: 'Lifestitchr Atlas', email: 'atlas@shazin.dev' });

  const mappedCommit = await runCommitCase('commit-mapped', {
    GITHUB_COMMIT_AUTHORS: JSON.stringify({
      [discordId]: { name: 'Nemesystroid', email: '12345+Nemesystroid@users.noreply.github.com' },
    }),
  }, 'v2');
  assert.deepEqual(mappedCommit.author, { name: 'Nemesystroid', email: '12345+Nemesystroid@users.noreply.github.com' });
  assert.deepEqual(mappedCommit.committer, { name: 'Lifestitchr Atlas', email: 'atlas@shazin.dev' });

  const malformedCommit = await runCommitCase('commit-malformed', {
    GITHUB_COMMIT_AUTHORS: '{broken',
  }, 'v3');
  assert.deepEqual(malformedCommit.author, { name: 'Nemesystroid', email: 'atlas@shazin.dev' });
  assert.deepEqual(malformedCommit.committer, { name: 'Lifestitchr Atlas', email: 'atlas@shazin.dev' });
});
