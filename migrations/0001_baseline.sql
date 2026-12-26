CREATE TABLE catalog_sync (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  retry_at INTEGER NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  discord_id TEXT UNIQUE,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 80),
  avatar TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'deleted')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  theme TEXT
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  return_path TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  PRIMARY KEY (key, bucket)
);

CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  details TEXT NOT NULL CHECK(json_valid(details)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE decks (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('normal', 'pack', 'anarchy')),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
  cover TEXT,
  share_token TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  contents TEXT NOT NULL CHECK(json_valid(contents)),
  casual_pool TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(casual_pool)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK(packs_opened BETWEEN 0 AND 6),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE deck_versions (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  mode TEXT NOT NULL CHECK(mode IN ('normal', 'pack', 'anarchy')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  cover TEXT,
  contents TEXT NOT NULL CHECK(json_valid(contents)),
  casual_pool TEXT NOT NULL CHECK(json_valid(casual_pool)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK(packs_opened BETWEEN 0 AND 6),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(deck_id, revision)
);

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

CREATE TABLE retired_card_paths (
  path_key TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  moved_to TEXT,
  candidate_sha TEXT NOT NULL CHECK(length(candidate_sha) = 40),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  mode TEXT NOT NULL CHECK (mode IN ('normal', 'pack', 'anarchy')),
  pack_count INTEGER NOT NULL DEFAULT 6 CHECK (pack_count BETWEEN 1 AND 12),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'live', 'completed')),
  public_decks INTEGER NOT NULL DEFAULT 0 CHECK (public_decks IN (0, 1)),
  signups_closed INTEGER NOT NULL DEFAULT 0 CHECK (signups_closed IN (0, 1)),
  signup_closes_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  started_at INTEGER,
  completed_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE event_players (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  seed INTEGER NOT NULL CHECK (seed >= 1),
  deck TEXT CHECK (deck IS NULL OR json_valid(deck)),
  deck_submitted_at INTEGER,
  packs TEXT CHECK (packs IS NULL OR json_valid(packs)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK (packs_opened >= 0),
  joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE event_matches (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL,
  player1_id TEXT,
  player2_id TEXT,
  p1_pick TEXT,
  p2_pick TEXT,
  winner_id TEXT,
  status TEXT NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'ready', 'disputed', 'done', 'bye', 'skipped')),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, match_id)
);

CREATE TABLE deck_previews (
  deck_id TEXT PRIMARY KEY REFERENCES decks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  content_type TEXT NOT NULL CHECK(content_type IN ('image/jpeg', 'image/png')),
  theme_color TEXT NOT NULL CHECK(length(theme_color) = 7 AND theme_color LIKE '#%'),
  image BLOB NOT NULL CHECK(length(image) BETWEEN 1 AND 350000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  format INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE share_previews (
  id TEXT PRIMARY KEY CHECK(length(id) = 24),
  content_type TEXT NOT NULL CHECK(content_type IN ('image/jpeg', 'image/png')),
  theme_color TEXT NOT NULL CHECK(length(theme_color) = 7 AND theme_color LIKE '#%'),
  image BLOB NOT NULL CHECK(length(image) BETWEEN 1 AND 350000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE github_links (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  github_id INTEGER NOT NULL UNIQUE,
  login TEXT NOT NULL
);

CREATE TABLE github_link_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL,
  return_path TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE atlas_uploads (
  hash TEXT PRIMARY KEY,
  url TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE current_catalog (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  sha TEXT NOT NULL CHECK(length(sha) = 40),
  checked_at INTEGER NOT NULL,
  catalog TEXT NOT NULL CHECK(json_valid(catalog))
);

CREATE TABLE card_editor_operations (
  actor TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 100),
  payload_hash TEXT,
  base_sha TEXT NOT NULL CHECK(length(base_sha) = 40),
  candidate_sha TEXT CHECK(candidate_sha IS NULL OR length(candidate_sha) = 40),
  status TEXT NOT NULL CHECK(status IN ('uploading', 'candidate', 'saved', 'pending_sync')),
  expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 1800),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(actor, operation_id)
);

CREATE TABLE card_editor_uploads (
  actor TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  path TEXT NOT NULL CHECK(length(path) BETWEEN 1 AND 240),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  blob_sha TEXT NOT NULL CHECK(length(blob_sha) = 40),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(actor, operation_id, path),
  FOREIGN KEY(actor, operation_id) REFERENCES card_editor_operations(actor, operation_id) ON DELETE CASCADE
);

CREATE INDEX users_role_status ON users(role, status);

CREATE INDEX sessions_user ON sessions(user_id);

CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE INDEX oauth_states_expiry ON oauth_states(expires_at);

CREATE INDEX rate_limits_bucket ON rate_limits(bucket);

CREATE INDEX decks_owner_updated ON decks(owner, updated_at DESC, id);

CREATE INDEX event_players_seed ON event_players(event_id, seed);

CREATE INDEX event_players_user ON event_players(user_id, joined_at DESC);

CREATE INDEX share_previews_created ON share_previews(created_at);

CREATE INDEX github_link_states_expiry ON github_link_states(expires_at);

CREATE INDEX card_editor_operations_expiry ON card_editor_operations(expires_at);

CREATE TRIGGER keep_active_admin
BEFORE UPDATE OF role, status ON users
WHEN OLD.role = 'admin' AND OLD.status = 'active'
  AND (NEW.role <> 'admin' OR NEW.status <> 'active')
  AND NOT EXISTS (
    SELECT 1 FROM users WHERE role = 'admin' AND status = 'active' AND id <> OLD.id
  )
BEGIN
  SELECT RAISE(ABORT, 'Atlas needs an active admin');
END;

CREATE TRIGGER erase_account_decks
AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' AND OLD.status <> 'deleted'
BEGIN
  DELETE FROM decks WHERE owner = NEW.id;
  DELETE FROM deck_imports WHERE owner = NEW.id;
  DELETE FROM deck_operations WHERE owner = NEW.id;
END;

CREATE TRIGGER erase_github_link AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' BEGIN
  DELETE FROM github_links WHERE user_id = NEW.id;
  DELETE FROM github_link_states WHERE user_id = NEW.id;
END;

CREATE TRIGGER anonymize_deleted_account
AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' AND OLD.status <> 'deleted'
BEGIN
  DELETE FROM sessions WHERE user_id = NEW.id;
  UPDATE users
  SET discord_id = NULL, display_name = 'Deleted player', avatar = NULL
  WHERE id = NEW.id;
  DELETE FROM event_players
  WHERE user_id = NEW.id
    AND EXISTS (SELECT 1 FROM events e WHERE e.id = event_players.event_id AND e.status = 'open');
END;

CREATE TRIGGER refresh_card_previews AFTER UPDATE OF sha ON current_catalog
WHEN OLD.sha <> NEW.sha
BEGIN
  DELETE FROM deck_previews;
  DELETE FROM share_previews;
END;
