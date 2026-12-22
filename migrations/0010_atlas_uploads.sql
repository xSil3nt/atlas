CREATE TABLE atlas_uploads (
  hash TEXT PRIMARY KEY,
  url TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
