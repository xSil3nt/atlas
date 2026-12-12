import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardPathChanges, pathKey } from '../worker/card-paths.js';

const catalog = (...paths) => ({ cards: paths.map(path => ({ path })) });

test('retiring art preserves the original path and distinguishes a move from a removal', () => {
  const result = cardPathChanges(catalog('Heart/A.png', 'Blood/B.png'), catalog('Eye/A.png'), {
    from: 'Heart/A.png', to: 'Eye/A.png',
  });
  assert.deepEqual(result, {
    added: ['Eye/A.png'],
    retired: [
      { path: 'Heart/A.png', movedTo: 'Eye/A.png' },
      { path: 'Blood/B.png', movedTo: null },
    ],
  });
  assert.equal(pathKey('Eye/Éxample.PNG'), pathKey('eye/E\u0301xample.png'));
});

test('a move requires both the old and new path to change in the catalogue', () => {
  assert.throws(() => cardPathChanges(catalog('Heart/A.png'), catalog('Heart/A.png'), {
    from: 'Heart/A.png', to: 'Eye/A.png',
  }), { status: 422 });
});
