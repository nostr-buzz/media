CREATE TABLE IF NOT EXISTS admin_roles (
  name TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  built_in INTEGER NOT NULL CHECK (built_in IN (0,1)),
  permissions TEXT NOT NULL CHECK (json_valid(permissions)),
  total_bytes INTEGER,
  file_bytes INTEGER,
  daily_bytes INTEGER,
  monthly_bytes INTEGER,
  file_count INTEGER,
  concurrent_writes INTEGER,
  unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0,1))
);
INSERT OR IGNORE INTO admin_roles (name,label,built_in,permissions) VALUES
 ('super-administrator','Super Administrator',1,'["upload","mirror","media","list","delete"]'),
 ('administrator','Administrator',1,'["upload","mirror","media","list","delete"]'),
 ('moderator','Moderator',1,'["upload","mirror","media","list","delete"]'),
 ('member','Member',1,'["upload","mirror","media","list","delete"]'),
 ('read-only','Read-only User',1,'["list"]'),
 ('guest','Guest',1,'[]');
ALTER TABLE admin_members ADD COLUMN role TEXT REFERENCES admin_roles(name);
CREATE INDEX IF NOT EXISTS admin_members_role ON admin_members (role);
