CREATE TABLE IF NOT EXISTS admin_membership_challenges (
  challenge TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_membership_challenges_expiry ON admin_membership_challenges (expires_at);
CREATE TABLE IF NOT EXISTS admin_membership_invites (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL UNIQUE,
  pubkey TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER
);
