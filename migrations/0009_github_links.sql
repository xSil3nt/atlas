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
CREATE INDEX github_link_states_expiry ON github_link_states(expires_at);
CREATE TRIGGER erase_github_link AFTER UPDATE OF status ON users
WHEN NEW.status = 'deleted' BEGIN
  DELETE FROM github_links WHERE user_id = NEW.id;
  DELETE FROM github_link_states WHERE user_id = NEW.id;
END;
