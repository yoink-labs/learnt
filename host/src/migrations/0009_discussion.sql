-- Store the immutable selection and host-generated preview with the learner message.
ALTER TABLE messages ADD COLUMN selection_json TEXT;

-- Find earlier successful writes if a learner retries a turn with the same message.
CREATE INDEX command_receipts_tool_payload ON command_receipts (kind, payload_hash)
WHERE kind GLOB 'tool.*';
