CREATE TABLE card_drafts (
  actor TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  base_sha TEXT NOT NULL,
  original TEXT,
  card TEXT,
  art TEXT,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  UNIQUE(actor, source),
  UNIQUE(actor, target)
);

-- One immutable selection per admin. Only the prepared prefix advances.
CREATE TABLE card_batches (
  actor TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  versions TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  metadata TEXT NOT NULL,
  commits TEXT NOT NULL DEFAULT '[]'
);
