CREATE TABLE catalog_versions (
  sha TEXT PRIMARY KEY CHECK(length(sha) = 40),
  parent_sha TEXT,
  catalog TEXT NOT NULL CHECK(json_valid(catalog)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE catalog_head (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  sha TEXT NOT NULL REFERENCES catalog_versions(sha),
  checked_at INTEGER NOT NULL
);

CREATE TABLE catalog_sync (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  retry_at INTEGER NOT NULL
);
