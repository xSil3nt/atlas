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
CREATE INDEX events_status_created ON events(status, created_at DESC);

CREATE TABLE event_players (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  public_name TEXT NOT NULL CHECK (length(public_name) BETWEEN 1 AND 80),
  seed INTEGER NOT NULL CHECK (seed >= 1),
  deck TEXT CHECK (deck IS NULL OR json_valid(deck)),
  deck_submitted_at INTEGER,
  packs TEXT CHECK (packs IS NULL OR json_valid(packs)),
  packs_opened INTEGER NOT NULL DEFAULT 0 CHECK (packs_opened >= 0),
  joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX event_players_seed ON event_players(event_id, seed);
CREATE INDEX event_players_user ON event_players(user_id, joined_at DESC);

CREATE TABLE event_matches (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL,
  bracket TEXT NOT NULL CHECK (bracket IN ('winners', 'losers', 'finals')),
  round INTEGER NOT NULL CHECK (round >= 1),
  position INTEGER NOT NULL CHECK (position >= 1),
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
CREATE INDEX event_matches_order ON event_matches(event_id, bracket, round, position);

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
  UPDATE event_players
  SET public_name = 'Deleted player'
  WHERE user_id = NEW.id;
END;
