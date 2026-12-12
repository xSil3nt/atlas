CREATE TABLE events (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  mode TEXT NOT NULL CHECK (mode IN ('normal', 'pack', 'anarchy')),
  settings TEXT NOT NULL CHECK (json_valid(settings)),
  catalog_sha TEXT NOT NULL REFERENCES catalog_versions(sha) ON DELETE RESTRICT,
  rules_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'registration'
    CHECK (status IN ('registration', 'checkin', 'building', 'locked', 'rounds', 'completed', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  registration_deadline INTEGER,
  checkin_deadline INTEGER,
  build_deadline INTEGER,
  join_code_hash TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX events_status_deadline ON events(status, registration_deadline, checkin_deadline);
CREATE INDEX events_admin_created ON events(admin_id, created_at DESC);

CREATE TABLE entrants (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'registered'
    CHECK (status IN ('registered', 'checked_in', 'withdrawn', 'disqualified')),
  public_name TEXT NOT NULL CHECK (length(public_name) BETWEEN 1 AND 80),
  anonymized_at INTEGER,
  checked_in_at INTEGER,
  seed INTEGER,
  reveal_progress INTEGER NOT NULL DEFAULT 0 CHECK (reveal_progress >= 0),
  joined_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, user_id),
  CHECK ((anonymized_at IS NULL) OR public_name = 'Deleted player')
);
CREATE INDEX entrants_event_status ON entrants(event_id, status, seed);
CREATE INDEX entrants_user_joined ON entrants(user_id, joined_at DESC);

CREATE TABLE allocations (
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ordered_packs TEXT NOT NULL CHECK (json_valid(ordered_packs)),
  counts TEXT NOT NULL CHECK (json_valid(counts)),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  opened_count INTEGER NOT NULL DEFAULT 0 CHECK (opened_count >= 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (event_id, user_id) REFERENCES entrants(event_id, user_id) ON DELETE CASCADE
);
CREATE TRIGGER allocations_content_is_immutable
BEFORE UPDATE OF ordered_packs, counts, digest, created_at ON allocations
BEGIN
  SELECT RAISE(ABORT, 'event allocation content is immutable');
END;

CREATE TABLE submissions (
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  lists TEXT NOT NULL CHECK (json_valid(lists)),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  submitted_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (event_id, user_id) REFERENCES entrants(event_id, user_id) ON DELETE CASCADE
);

CREATE TABLE rounds (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL CHECK (round_number >= 1),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'complete', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  deadline INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, round_number)
);

CREATE TABLE matches (
  event_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  match_number INTEGER NOT NULL CHECK (match_number >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'disputed', 'final', 'expired', 'bye')),
  result TEXT CHECK (result IN ('winner1', 'winner2', 'draw', 'bye', 'forfeit1', 'forfeit2')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  deadline INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, round_number, match_number),
  FOREIGN KEY (event_id, round_number) REFERENCES rounds(event_id, round_number) ON DELETE CASCADE,
  CHECK ((status = 'bye' AND result = 'bye') OR status <> 'bye')
);

-- A seat row is the single source of truth for match membership. The composite
-- primary key makes it impossible to seat one entrant twice in a round.
CREATE TABLE round_seats (
  event_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  match_number INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  seat INTEGER NOT NULL CHECK (seat IN (1, 2)),
  PRIMARY KEY (event_id, round_number, user_id),
  UNIQUE (event_id, round_number, match_number, seat),
  FOREIGN KEY (event_id, round_number, match_number)
    REFERENCES matches(event_id, round_number, match_number) ON DELETE CASCADE,
  FOREIGN KEY (event_id, user_id) REFERENCES entrants(event_id, user_id) ON DELETE RESTRICT
);
CREATE INDEX round_seats_match ON round_seats(event_id, round_number, match_number, seat);

CREATE TABLE match_reports (
  event_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  match_number INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('win', 'loss', 'draw')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (event_id, round_number, match_number, user_id),
  FOREIGN KEY (event_id, round_number, match_number)
    REFERENCES matches(event_id, round_number, match_number) ON DELETE CASCADE,
  FOREIGN KEY (event_id, round_number, user_id)
    REFERENCES round_seats(event_id, round_number, user_id) ON DELETE CASCADE
);

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  request_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
  result TEXT CHECK (result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (actor, action, request_key)
);
CREATE INDEX operations_created ON operations(created_at);
