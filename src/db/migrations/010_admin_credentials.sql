CREATE TABLE IF NOT EXISTS admin_credentials (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  scopes TEXT NOT NULL CHECK (json_valid(scopes)),
  browser INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS admin_credentials_expiry ON admin_credentials (browser, expires_at);
CREATE TABLE IF NOT EXISTS admin_access_audit (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  request_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  target TEXT NOT NULL,
  status INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_access_audit_throttle ON admin_access_audit (operation,status,ts);
