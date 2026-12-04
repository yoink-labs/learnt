CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);

CREATE TABLE sessions (
  digest TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE passkey_challenges (
  digest TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('register', 'login')),
  challenge TEXT NOT NULL,
  account_id TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX passkey_challenges_expiry ON passkey_challenges(expires_at);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('client', 'host')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  public_key TEXT NOT NULL CHECK (length(public_key) = 87),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_connected_at INTEGER,
  UNIQUE (account_id, role, public_key)
);
CREATE INDEX devices_account ON devices(account_id);

CREATE TABLE routes (
  host_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  PRIMARY KEY (host_id, client_id)
);
CREATE INDEX routes_client ON routes(client_id);

CREATE TABLE device_challenges (
  digest TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('connect', 'allow')),
  host_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX device_challenges_expiry ON device_challenges(expires_at);

CREATE TABLE relay_tickets (
  digest TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  host_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX relay_tickets_expiry ON relay_tickets(expires_at);
