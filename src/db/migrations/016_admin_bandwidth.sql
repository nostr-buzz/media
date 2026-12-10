ALTER TABLE admin_members ADD COLUMN upload_bytes_per_minute INTEGER;
ALTER TABLE admin_members ADD COLUMN download_bytes_per_minute INTEGER;
ALTER TABLE admin_roles ADD COLUMN upload_bytes_per_minute INTEGER;
ALTER TABLE admin_roles ADD COLUMN download_bytes_per_minute INTEGER;

CREATE TABLE IF NOT EXISTS admin_bandwidth_usage (
  pubkey TEXT NOT NULL REFERENCES admin_members(pubkey) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('upload', 'download')),
  minute INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (pubkey, direction)
);
