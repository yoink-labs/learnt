-- Preserve existing install events and add an explicit uninstall timestamp.
ALTER TABLE package_events ADD COLUMN uninstalled_at TEXT;
