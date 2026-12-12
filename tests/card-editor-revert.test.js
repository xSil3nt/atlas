import test from 'node:test';
import assert from 'node:assert/strict';
import { cardEditorRoute, restoreCardMetadata } from '../worker/card-editor.js';
import { digest } from '../worker/auth.js';

test('revert restores the complete historical card while preserving current catalogue fields and order', () => {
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
    const request = new Request('https://atlas.shazin.dev/api/admin/cards/revert', {
      method: 'POST',
      headers: {
        Origin: 'https://atlas.shazin.dev',
        Cookie: `__Host-atlas-session=${sessionToken}`,
        'X-Atlas-CSRF': csrf,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ operationId, baseSha, sourceSha, path: 'Blood/Fixture.png' }),
    });
    await assert.rejects(
      cardEditorRoute(request, { APP_ORIGIN: 'https://atlas.shazin.dev', DB: db }, new URL(request.url)),
      /GitHub App configuration is incomplete/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  const record = records.get(`${actor}:${operationId}`);
  assert.equal(githubCalls, 0);
  assert.deepEqual(JSON.parse(record.result), { kind: 'revert', baseSha, sourceSha, path: 'Blood/Fixture.png' });
});
