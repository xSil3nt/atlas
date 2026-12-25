import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ORIGIN, jsonRequest, seedAccount } from './api-helper.js';
import { createMemoryD1 } from './d1-helper.js';
import { cardEditorRoute } from '../worker/card-editor.js';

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

  async function runCommitCase(operationId, extraEnv, artistSuffix, linked = false) {
    const { sql, DB } = createMemoryD1(['0001_catalog.sql', '0002_accounts.sql', '0004_card_editor.sql', '0005_card_paths.sql', '0009_github_links.sql', '0011_user_themes.sql']);
    const auth = await seedAccount(sql, { id: actor, discordId, name: 'Nemesystroid', role: 'admin', token: sessionToken });
    if (linked) sql.prepare('INSERT INTO github_links VALUES (?, ?, ?)').run(actor, 12345, 'Silent');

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
  assert.deepEqual(defaultCommit.author, { name: 'Nemesystroid', email: 'no-reply@atlas.shazin.dev' });
  assert.deepEqual(defaultCommit.committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });

  const mappedCommit = await runCommitCase('commit-mapped', {
    GITHUB_COMMIT_AUTHORS: JSON.stringify({
      [discordId]: { name: 'Nemesystroid', email: '12345+Nemesystroid@users.noreply.github.com' },
    }),
  }, 'v2');
  assert.deepEqual(mappedCommit.author, { name: 'Nemesystroid', email: '12345+Nemesystroid@users.noreply.github.com' });
  assert.deepEqual(mappedCommit.committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });

  const linkedCommit = await runCommitCase('commit-linked', {}, 'v4', true);
  assert.deepEqual(linkedCommit.author, { name: 'Silent', email: '12345+Silent@users.noreply.github.com' });
  assert.deepEqual(linkedCommit.committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });

  const malformedCommit = await runCommitCase('commit-malformed', {
    GITHUB_COMMIT_AUTHORS: '{broken',
  }, 'v3');
  assert.deepEqual(malformedCommit.author, { name: 'Nemesystroid', email: 'no-reply@atlas.shazin.dev' });
  assert.deepEqual(malformedCommit.committer, { name: 'lifestitchr-atlas[bot]', email: '370469483+lifestitchr-atlas[bot]@users.noreply.github.com' });
});
