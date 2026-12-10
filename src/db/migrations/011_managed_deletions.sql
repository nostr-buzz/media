CREATE TABLE IF NOT EXISTS admin_pending_deletes (
  blob TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_pending_deletes_expiry ON admin_pending_deletes (expires_at);
