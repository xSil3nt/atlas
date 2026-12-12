CREATE TABLE decks (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('normal', 'pack', 'anarchy')),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 500),
  notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 5000),
  cover TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'unlisted', 'public')),
  share_token TEXT UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  contents TEXT NOT NULL CHECK(json_valid(contents)),
  casual_pool TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(casual_pool)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK(packs_opened BETWEEN 0 AND 6),
  catalog_sha TEXT,
  archived_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK((visibility = 'private' AND share_token IS NULL) OR (visibility <> 'private' AND share_token IS NOT NULL))
);
CREATE INDEX decks_owner_updated ON decks(owner, updated_at DESC, id);
CREATE INDEX decks_discovery ON decks(visibility, updated_at DESC, id);
CREATE TABLE deck_versions (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  mode TEXT NOT NULL CHECK(mode IN ('normal', 'pack', 'anarchy')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  cover TEXT,
  contents TEXT NOT NULL CHECK(json_valid(contents)),
  casual_pool TEXT NOT NULL CHECK(json_valid(casual_pool)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK(packs_opened BETWEEN 0 AND 6),
  catalog_sha TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(deck_id, revision)
);
CREATE INDEX deck_versions_recent ON deck_versions(deck_id, revision DESC);
CREATE TABLE deck_imports (
  owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  import_key TEXT NOT NULL CHECK(length(import_key) BETWEEN 1 AND 160),
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  PRIMARY KEY(owner, import_key)
);
CREATE TABLE deck_operations (
  owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_key TEXT NOT NULL CHECK(length(operation_key) BETWEEN 1 AND 160),
  payload_hash TEXT NOT NULL,
  deck_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(owner, operation_key)
);
CREATE INDEX deck_operations_age ON deck_operations(created_at);
CREATE TRIGGER erase_account_decks
AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' AND OLD.status <> 'deleted'
BEGIN
  DELETE FROM decks WHERE owner = NEW.id;
  DELETE FROM deck_imports WHERE owner = NEW.id;
  DELETE FROM deck_operations WHERE owner = NEW.id;
END;
