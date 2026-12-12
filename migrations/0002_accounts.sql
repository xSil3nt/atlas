CREATE TABLE users (
  id TEXT PRIMARY KEY,
  discord_id TEXT UNIQUE,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 80),
  avatar TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'deleted')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX users_role_status ON users(role, status);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  return_path TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_states_expiry ON oauth_states(expires_at);
CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  PRIMARY KEY (key, bucket)
);
CREATE INDEX rate_limits_bucket ON rate_limits(bucket);
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  subject TEXT NOT NULL,
  details TEXT NOT NULL CHECK(json_valid(details)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX audit_subject ON audit(subject, created_at);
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
