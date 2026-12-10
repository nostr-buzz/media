CREATE TABLE IF NOT EXISTS admin_totp_steps (
  key_id TEXT PRIMARY KEY,
  last_step INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_login_limits (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  window INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
