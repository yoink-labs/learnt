-- S25-lite: this host's persistent identity (pinned by paired phones) and the devices paired with it.
CREATE TABLE host_identity (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  host_id    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO host_identity (id, host_id, created_at)
VALUES (1, 'host_' || lower(hex(randomblob(16))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- One row per paired device. The bearer token is stored only as its SHA-256; revocation keeps the row.
CREATE TABLE devices (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at   TEXT
);
