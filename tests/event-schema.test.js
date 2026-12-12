import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys = ON');
  for (const migration of [
    '0001_catalog.sql', '0002_accounts.sql', '0005_events.sql',
    '0006_event_receipts.sql', '0007_account_event_privacy.sql',
  ]) {
    sql.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
  }
  sql.exec(`
    INSERT INTO users(id, discord_id, display_name, role) VALUES ('admin', '1', 'Admin', 'admin');
    INSERT INTO users(id, discord_id, display_name) VALUES ('u1', '2', 'Player One'), ('u2', '3', 'Player Two');
    INSERT INTO catalog_versions(sha, catalog) VALUES ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '{}');
    INSERT INTO events(id, admin_id, mode, settings, catalog_sha, rules_version)
      VALUES ('event', 'admin', 'normal', '{"title":"Schema test"}',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'atlas-modes-v1');
    INSERT INTO entrants(event_id, user_id, public_name) VALUES ('event', 'u1', 'Player One'), ('event', 'u2', 'Player Two');
  `);
  return sql;
}

test('round seats prevent an entrant appearing twice across either seat', () => {
  const sql = fixture();
  sql.exec(`
    INSERT INTO rounds(event_id, round_number) VALUES ('event', 1);
    INSERT INTO matches(event_id, round_number, match_number) VALUES ('event', 1, 1), ('event', 1, 2);
    INSERT INTO round_seats(event_id, round_number, match_number, user_id, seat)
      VALUES ('event', 1, 1, 'u1', 1), ('event', 1, 1, 'u2', 2);
  `);
  assert.throws(() => sql.exec(`
    INSERT INTO round_seats(event_id, round_number, match_number, user_id, seat)
      VALUES ('event', 1, 2, 'u1', 2)
  `), /UNIQUE constraint failed/);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM round_seats').get().count, 2);
  sql.close();
});

test('allocation packs and digest stay immutable while opened_count advances', () => {
  const sql = fixture();
  sql.exec(`INSERT INTO allocations(event_id, user_id, ordered_packs, counts, digest)
    VALUES ('event', 'u1', '[[{"path":"one.png"}]]', '{"one.png":1}', '${'b'.repeat(64)}')`);
  sql.exec("UPDATE allocations SET opened_count = 1 WHERE event_id = 'event' AND user_id = 'u1'");
  assert.equal(sql.prepare('SELECT opened_count FROM allocations').get().opened_count, 1);
  assert.throws(() => sql.exec("UPDATE allocations SET ordered_packs = '[]' WHERE event_id = 'event' AND user_id = 'u1'"), /immutable/);
  assert.throws(() => sql.exec(`UPDATE allocations SET digest = '${'c'.repeat(64)}' WHERE event_id = 'event' AND user_id = 'u1'`), /immutable/);
  sql.close();
});

test('a failed second dependent write rolls back the operation marker and first write', () => {
  const sql = fixture();
  sql.exec('BEGIN');
  try {
    sql.exec(`INSERT INTO operations(id, actor, action, request_key, payload_hash)
      VALUES ('op', 'admin', 'allocate', 'request-1', '${'d'.repeat(64)}')`);
    sql.exec(`INSERT INTO allocations(event_id, user_id, ordered_packs, counts, digest)
      VALUES ('event', 'u1', '[]', '{}', '${'e'.repeat(64)}')`);
    // A retried dependent insert collides with the allocation primary key.
    sql.exec(`INSERT INTO allocations(event_id, user_id, ordered_packs, counts, digest)
      VALUES ('event', 'u1', '[]', '{}', '${'e'.repeat(64)}')`);
    sql.exec('COMMIT');
  } catch (error) {
    sql.exec('ROLLBACK');
    assert.match(String(error), /UNIQUE constraint failed/);
  }
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM operations').get().count, 0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM allocations').get().count, 0);
  sql.close();
});

test('receipt hashes are unique, and account deletion anonymizes history and withdraws active entrants', () => {
  const sql = fixture();
  sql.exec(`
    INSERT INTO events(id, admin_id, mode, settings, catalog_sha, rules_version)
      VALUES ('finished', 'admin', 'normal', '{"title":"Finished"}',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'atlas-modes-v1');
    UPDATE events SET status = 'completed' WHERE id = 'finished';
    INSERT INTO entrants(event_id, user_id, public_name) VALUES ('finished', 'u1', 'Player One');
    INSERT INTO submissions(event_id, user_id, revision, lists, digest, verify_token_hash)
      VALUES ('event', 'u1', 1, '{}', '${'f'.repeat(64)}', '${'a'.repeat(64)}');
    INSERT INTO submissions(event_id, user_id, revision, lists, digest, verify_token_hash)
      VALUES ('event', 'u2', 1, '{}', '${'e'.repeat(64)}', '${'b'.repeat(64)}');
  `);
  assert.throws(() => sql.exec(`UPDATE submissions SET verify_token_hash = '${'a'.repeat(64)}' WHERE event_id = 'event' AND user_id = 'u2'`), /UNIQUE constraint failed/);
  sql.exec("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ('session-hash', 'u1', unixepoch() + 60)");
  sql.exec("UPDATE users SET status = 'deleted' WHERE id = 'u1'");
  const user = sql.prepare("SELECT discord_id, display_name, avatar FROM users WHERE id = 'u1'").get();
  assert.equal(user.discord_id, null);
  assert.equal(user.display_name, 'Deleted player');
  assert.equal(user.avatar, null);
  assert.equal(sql.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id = 'u1'").get().count, 0);
  const active = sql.prepare("SELECT status, public_name, anonymized_at FROM entrants WHERE event_id = 'event' AND user_id = 'u1'").get();
  assert.equal(active.status, 'withdrawn');
  assert.equal(active.public_name, 'Deleted player');
  assert.ok(active.anonymized_at);
  assert.equal(sql.prepare("SELECT status, public_name FROM entrants WHERE event_id = 'finished' AND user_id = 'u1'").get().status, 'registered');
  assert.equal(sql.prepare("SELECT public_name FROM entrants WHERE event_id = 'finished' AND user_id = 'u1'").get().public_name, 'Deleted player');
  assert.equal(sql.prepare("SELECT revision FROM events WHERE id = 'event'").get().revision, 2);
  assert.equal(sql.prepare("SELECT revision FROM events WHERE id = 'finished'").get().revision, 1);
  sql.close();
});
