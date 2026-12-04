-- Independent work is a versioned canvas text object with its own workspace.
CREATE TABLE coaching_sessions (
  lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL UNIQUE REFERENCES canvas_objects(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL,
  memory_json TEXT NOT NULL
);

-- Background tutor edits keep a turn ID in canvas history without creating a chat exchange.
ALTER TABLE turns ADD COLUMN background INTEGER NOT NULL DEFAULT 0 CHECK (background IN (0, 1));
