CREATE TABLE retired_card_paths (
  path_key TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  moved_to TEXT,
  candidate_sha TEXT NOT NULL CHECK(length(candidate_sha) = 40),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
