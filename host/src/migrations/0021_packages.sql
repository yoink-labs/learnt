CREATE TABLE installed_packages (
  kind TEXT NOT NULL CHECK (kind IN ('lesson-pack', 'capability')),
  id TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);

-- Install mutations are library-wide and have their own sequence and receipts.
CREATE TABLE package_events (
  sequence INTEGER PRIMARY KEY,
  command_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  installed_at TEXT NOT NULL
);

CREATE TABLE package_receipts (
  command_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL
);
