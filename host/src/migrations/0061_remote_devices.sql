CREATE TABLE remote_devices (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  remote_key TEXT NOT NULL UNIQUE,
  relay_id TEXT UNIQUE
);
