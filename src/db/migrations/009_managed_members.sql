CREATE TABLE IF NOT EXISTS admin_members (
  pubkey TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'suspended', 'blocked', 'rejected')),
  display_name TEXT NOT NULL,
  notes TEXT NOT NULL,
  permissions TEXT NOT NULL CHECK (json_valid(permissions) AND json_type(permissions) = 'array'),
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  expires_at INTEGER,
  total_bytes INTEGER,
  file_bytes INTEGER,
  daily_bytes INTEGER,
  monthly_bytes INTEGER,
  file_count INTEGER,
  concurrent_writes INTEGER,
  unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0,1))
);
CREATE INDEX IF NOT EXISTS admin_members_status ON admin_members (status, pubkey);
CREATE TABLE IF NOT EXISTS admin_member_audit (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  request_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  pubkey TEXT NOT NULL,
  previous TEXT,
  next TEXT
);
CREATE TABLE IF NOT EXISTS admin_storage_reservations (
  id TEXT PRIMARY KEY,
  pubkey TEXT NOT NULL REFERENCES admin_members(pubkey),
  blob TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  files INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (blob)
);
CREATE INDEX IF NOT EXISTS admin_storage_reservations_expiry ON admin_storage_reservations (expires_at);
CREATE TABLE IF NOT EXISTS admin_storage_usage (
  pubkey TEXT NOT NULL REFERENCES admin_members(pubkey),
  day INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (pubkey, day)
);
