CREATE TABLE deck_previews (
  deck_id TEXT PRIMARY KEY REFERENCES decks(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  content_type TEXT NOT NULL CHECK(content_type IN ('image/jpeg', 'image/png')),
  theme_color TEXT NOT NULL CHECK(length(theme_color) = 7 AND theme_color LIKE '#%'),
  image BLOB NOT NULL CHECK(length(image) BETWEEN 1 AND 350000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE share_previews (
  id TEXT PRIMARY KEY CHECK(length(id) = 24),
  content_type TEXT NOT NULL CHECK(content_type IN ('image/jpeg', 'image/png')),
  theme_color TEXT NOT NULL CHECK(length(theme_color) = 7 AND theme_color LIKE '#%'),
  image BLOB NOT NULL CHECK(length(image) BETWEEN 1 AND 350000),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX share_previews_created ON share_previews(created_at);
