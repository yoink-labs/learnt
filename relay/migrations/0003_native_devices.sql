CREATE TABLE device_enrollments (
  digest TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('host', 'client')),
  expires_at INTEGER NOT NULL,
  UNIQUE (account_id, role)
);
CREATE INDEX device_enrollments_expiry ON device_enrollments(expires_at);

CREATE TABLE native_device_challenges (
  digest TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('connect', 'allow')),
  host_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX native_device_challenges_expiry ON native_device_challenges(expires_at);
