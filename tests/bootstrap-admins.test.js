import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapSql, validateDiscordIds } from '../scripts/bootstrap-admins.mjs';

test('admin bootstrap requires two distinct numeric Discord IDs', () => {
  assert.deepEqual(validateDiscordIds('123456789012345', ' 223456789012345 '), [
    '123456789012345', '223456789012345',
  ]);
  assert.throws(() => validateDiscordIds('123456789012345', '123456789012345'), /different/);
  assert.throws(() => validateDiscordIds('one', '223456789012345'), /digits only/);
});

test('bootstrap SQL validates both active accounts before granting roles and audits changes', () => {
  const sql = bootstrapSql(['123456789012345', '223456789012345'], 'op-id');
  assert.match(sql, /count\(\*\) = 2 THEN 1 ELSE json\('invalid bootstrap targets'\)/);
  assert.match(sql, /INSERT INTO audit/);
  assert.match(sql, /UPDATE users SET role = 'admin'/);
  assert.ok(sql.indexOf('SELECT CASE') < sql.indexOf('UPDATE users'));
});
