CREATE TABLE card_editor_operations (
  actor TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 100),
  payload_hash TEXT,
  base_sha TEXT NOT NULL CHECK(length(base_sha) = 40),
  candidate_sha TEXT CHECK(candidate_sha IS NULL OR length(candidate_sha) = 40),
  status TEXT NOT NULL CHECK(status IN ('uploading', 'candidate', 'saved', 'pending_sync', 'conflict')),
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 1800),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(actor, operation_id)
);
CREATE INDEX card_editor_operations_age ON card_editor_operations(updated_at);
CREATE INDEX card_editor_operations_expiry ON card_editor_operations(expires_at);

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
