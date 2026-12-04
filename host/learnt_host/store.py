"""Lesson library: domain writes, command receipts and sequenced events.

Every mutation runs in one serialized transaction that writes the command
receipt (when there is one), the domain rows and the ordered events together.
Callers publish the returned events only after this module has committed.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from dataclasses import dataclass
from typing import Any, get_args

from .db import Database, utcnow
from .protocol import SCHEMA_VERSION, CancelTurnCommand, RecoveryAction, SendMessageCommand

RECOVERY_ACTIONS = frozenset(get_args(RecoveryAction))

Event = dict[str, Any]
Receipt = dict[str, Any]


class CommandRejected(Exception):
    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def payload_hash(scope: str, payload: dict[str, Any]) -> str:
    canonical = json.dumps({"scope": scope, "payload": payload}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


@dataclass(frozen=True)
class Outcome:
    receipt: Receipt
    events: list[Event]
    #: False when the command ID was already committed and the stored receipt was returned.
    fresh: bool


# ---------------------------------------------------------------- row mapping


def _lesson(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "latestSequence": row["last_sequence"],
    }


def _turn(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "lessonId": row["lesson_id"],
        "status": row["status"],
        "learnerMessageId": row["learner_message_id"],
        "adapter": row["adapter"],
        "model": row["model"],
        "createdAt": row["created_at"],
        "completedAt": row["completed_at"],
    }


def _message(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "lessonId": row["lesson_id"],
        "turnId": row["turn_id"],
        "author": row["author"],
        "text": row["text"],
        "createdAt": row["created_at"],
    }


def _event(row: sqlite3.Row) -> Event:
    return {
        "schemaVersion": SCHEMA_VERSION,
        "sequence": row["sequence"],
        "type": row["type"],
        "lessonId": row["lesson_id"],
        "commandId": row["command_id"],
        "result": json.loads(row["result_json"]),
    }


class Store:
    def __init__(self, db: Database, adapter: str = "demo") -> None:
        self.db = db
        self.adapter = adapter

    # ------------------------------------------------------------ reads

    def list_lessons(self) -> list[dict[str, Any]]:
        with self.db.read() as c:
            rows = c.execute("SELECT * FROM lessons ORDER BY updated_at DESC, id").fetchall()
        return [_lesson(r) for r in rows]

    def lesson_exists(self, lesson_id: str) -> bool:
        with self.db.read() as c:
            return c.execute("SELECT 1 FROM lessons WHERE id = ?", (lesson_id,)).fetchone() is not None

    def snapshot(self, lesson_id: str) -> dict[str, Any]:
        with self.db.read() as c:
            lesson = c.execute("SELECT * FROM lessons WHERE id = ?", (lesson_id,)).fetchone()
            if lesson is None:
                raise CommandRejected("not_found", "Lesson not found", 404)
            turns = c.execute("SELECT * FROM turns WHERE lesson_id = ? ORDER BY created_at, id", (lesson_id,)).fetchall()
            messages = c.execute("SELECT * FROM messages WHERE lesson_id = ? ORDER BY position", (lesson_id,)).fetchall()
        return {
            "schemaVersion": SCHEMA_VERSION,
            "lesson": _lesson(lesson),
            "latestSequence": lesson["last_sequence"],
            "turns": [_turn(t) for t in turns],
            "messages": [_message(m) for m in messages],
        }

    def latest_sequence(self, lesson_id: str) -> int | None:
        with self.db.read() as c:
            row = c.execute("SELECT last_sequence FROM lessons WHERE id = ?", (lesson_id,)).fetchone()
        return None if row is None else int(row[0])

    def events_after(self, lesson_id: str, after: int) -> list[Event]:
        with self.db.read() as c:
            rows = c.execute(
                "SELECT * FROM events WHERE lesson_id = ? AND sequence > ? ORDER BY sequence", (lesson_id, after)
            ).fetchall()
        return [_event(r) for r in rows]

    def history(self, lesson_id: str, exclude_turn: str | None = None) -> list[dict[str, str]]:
        """Committed conversation for (re)opening a model thread."""
        with self.db.read() as c:
            rows = c.execute(
                "SELECT author, text, turn_id FROM messages WHERE lesson_id = ? ORDER BY position", (lesson_id,)
            ).fetchall()
        return [{"author": r["author"], "text": r["text"]} for r in rows if r["turn_id"] != exclude_turn]

    def turn(self, turn_id: str) -> dict[str, Any] | None:
        with self.db.read() as c:
            row = c.execute("SELECT * FROM turns WHERE id = ?", (turn_id,)).fetchone()
        return None if row is None else _turn(row)

    # ------------------------------------------------------------ write helpers

    def _append_event(
        self,
        c: sqlite3.Connection,
        lesson_id: str,
        type_: str,
        command_id: str | None,
        result: dict[str, Any],
        now: str | None = None,
    ) -> Event:
        ts = now or utcnow()
        row = c.execute(
            "UPDATE lessons SET last_sequence = last_sequence + 1, updated_at = ? WHERE id = ? RETURNING last_sequence",
            (ts, lesson_id),
        ).fetchone()
        sequence = int(row[0])
        c.execute(
            "INSERT INTO events (lesson_id, sequence, type, command_id, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (lesson_id, sequence, type_, command_id, json.dumps(result, separators=(",", ":")), ts),
        )
        return {
            "schemaVersion": SCHEMA_VERSION,
            "sequence": sequence,
            "type": type_,
            "lessonId": lesson_id,
            "commandId": command_id,
            "result": result,
        }

    def _existing_receipt(self, c: sqlite3.Connection, command_id: str, digest: str) -> Receipt | None:
        row = c.execute(
            "SELECT payload_hash, receipt_json FROM command_receipts WHERE command_id = ?", (command_id,)
        ).fetchone()
        if row is None:
            return None
        if row["payload_hash"] != digest:
            raise CommandRejected(
                "command_id_reused", "This command ID was already used with different content.", 409
            )
        return json.loads(row["receipt_json"])

    def _save_receipt(
        self, c: sqlite3.Connection, command_id: str, lesson_id: str, kind: str, digest: str, receipt: Receipt
    ) -> None:
        c.execute(
            "INSERT INTO command_receipts (command_id, lesson_id, kind, payload_hash, receipt_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (command_id, lesson_id, kind, digest, json.dumps(receipt, separators=(",", ":")), utcnow()),
        )

    @staticmethod
    def _lesson_row(c: sqlite3.Connection, lesson_id: str) -> sqlite3.Row:
        row = c.execute("SELECT * FROM lessons WHERE id = ?", (lesson_id,)).fetchone()
        if row is None:
            raise CommandRejected("not_found", "Lesson not found", 404)
        return row

    # ------------------------------------------------------------ commands

    def create_lesson(self, command_id: str, title: str) -> Outcome:
        digest = payload_hash("lesson.create", {"title": title})
        with self.db.write() as c:
            existing = self._existing_receipt(c, command_id, digest)
            if existing is not None:
                return Outcome(existing, [], fresh=False)
            lesson_id = new_id("lsn")
            now = utcnow()
            c.execute(
                "INSERT INTO lessons (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (lesson_id, title, now, now),
            )
            # The created event carries the lesson as of this sequence.
            lesson = {"id": lesson_id, "title": title, "createdAt": now, "updatedAt": now, "latestSequence": 1}
            event = self._append_event(c, lesson_id, "lesson.created", command_id, {"lesson": lesson}, now=now)
            lesson = _lesson(self._lesson_row(c, lesson_id))
            receipt = {"commandId": command_id, "lessonId": lesson_id, "sequence": event["sequence"], "result": {"lesson": lesson}}
            self._save_receipt(c, command_id, lesson_id, "lesson.create", digest, receipt)
        return Outcome(receipt, [event], fresh=True)

    def send_message(self, lesson_id: str, cmd: SendMessageCommand) -> Outcome:
        digest = payload_hash(f"lesson:{lesson_id}", cmd.model_dump())
        with self.db.write() as c:
            existing = self._existing_receipt(c, cmd.commandId, digest)
            if existing is not None:
                return Outcome(existing, [], fresh=False)
            self._lesson_row(c, lesson_id)
            busy = c.execute(
                "SELECT id FROM turns WHERE lesson_id = ? AND status = 'streaming'", (lesson_id,)
            ).fetchone()
            if busy is not None:
                raise CommandRejected("turn_in_progress", "The tutor is still replying. Stop it or wait.", 409)

            now = utcnow()
            turn_id, message_id = new_id("turn"), new_id("msg")
            position = c.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM messages WHERE lesson_id = ?", (lesson_id,)
            ).fetchone()[0]
            c.execute(
                "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, ?, 'streaming', ?, ?, ?)",
                (turn_id, lesson_id, message_id, self.adapter, now),
            )
            c.execute(
                "INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES (?, ?, ?, 'learner', ?, ?, ?)",
                (message_id, lesson_id, turn_id, cmd.text, now, position),
            )
            message = _message(c.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone())
            turn = _turn(c.execute("SELECT * FROM turns WHERE id = ?", (turn_id,)).fetchone())
            events = [
                self._append_event(c, lesson_id, "message.committed", cmd.commandId, {"message": message}),
                self._append_event(c, lesson_id, "turn.started", cmd.commandId, {"turn": turn}),
            ]
            receipt = {
                "commandId": cmd.commandId,
                "lessonId": lesson_id,
                "sequence": events[-1]["sequence"],
                "result": {"turnId": turn_id, "messageId": message_id},
            }
            self._save_receipt(c, cmd.commandId, lesson_id, cmd.kind, digest, receipt)
        return Outcome(receipt, events, fresh=True)

    def cancel_turn(self, lesson_id: str, cmd: CancelTurnCommand) -> Outcome:
        """Stop a turn: it is marked interrupted now, and later bridge output for it is ignored."""
        digest = payload_hash(f"lesson:{lesson_id}", cmd.model_dump())
        with self.db.write() as c:
            existing = self._existing_receipt(c, cmd.commandId, digest)
            if existing is not None:
                return Outcome(existing, [], fresh=False)
            lesson = self._lesson_row(c, lesson_id)
            row = c.execute("SELECT * FROM turns WHERE id = ? AND lesson_id = ?", (cmd.turnId, lesson_id)).fetchone()
            if row is None:
                raise CommandRejected("not_found", "Turn not found in this lesson", 404)
            events: list[Event] = []
            if row["status"] == "streaming":
                events.append(self._interrupt(c, row, "cancelled", cmd.commandId))
            sequence = events[-1]["sequence"] if events else int(lesson["last_sequence"])
            status = "interrupted" if events else row["status"]
            receipt = {
                "commandId": cmd.commandId,
                "lessonId": lesson_id,
                "sequence": sequence,
                "result": {"turnId": cmd.turnId, "status": status},
            }
            self._save_receipt(c, cmd.commandId, lesson_id, cmd.kind, digest, receipt)
        return Outcome(receipt, events, fresh=True)

    # ------------------------------------------------------------ turn lifecycle (driven by the bridge)

    def _interrupt(self, c: sqlite3.Connection, row: sqlite3.Row, reason: str, command_id: str | None) -> Event:
        c.execute("UPDATE turns SET status = 'interrupted', completed_at = ? WHERE id = ?", (utcnow(), row["id"]))
        turn = _turn(c.execute("SELECT * FROM turns WHERE id = ?", (row["id"],)).fetchone())
        return self._append_event(c, row["lesson_id"], "turn.interrupted", command_id, {"turn": turn, "reason": reason})

    def _streaming_turn(self, c: sqlite3.Connection, turn_id: str) -> sqlite3.Row | None:
        return c.execute("SELECT * FROM turns WHERE id = ? AND status = 'streaming'", (turn_id,)).fetchone()

    def complete_turn(self, turn_id: str, text: str, model: str | None) -> list[Event]:
        """Commit the tutor reply. No-op (returns []) when the turn already settled."""
        with self.db.write() as c:
            row = self._streaming_turn(c, turn_id)
            if row is None:
                return []
            lesson_id = row["lesson_id"]
            now = utcnow()
            message_id = new_id("msg")
            position = c.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM messages WHERE lesson_id = ?", (lesson_id,)
            ).fetchone()[0]
            c.execute(
                "INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES (?, ?, ?, 'tutor', ?, ?, ?)",
                (message_id, lesson_id, turn_id, text, now, position),
            )
            c.execute("UPDATE turns SET status = 'completed', model = ?, completed_at = ? WHERE id = ?", (model, now, turn_id))
            turn = _turn(c.execute("SELECT * FROM turns WHERE id = ?", (turn_id,)).fetchone())
            message = _message(c.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone())
            command_id = self._origin_command(c, lesson_id, turn_id)
            return [self._append_event(c, lesson_id, "turn.completed", command_id, {"turn": turn, "message": message})]

    def interrupt_turn(self, turn_id: str, reason: str) -> list[Event]:
        with self.db.write() as c:
            row = self._streaming_turn(c, turn_id)
            if row is None:
                return []
            return [self._interrupt(c, row, reason, self._origin_command(c, row["lesson_id"], turn_id))]

    def fail_turn(self, turn_id: str, error: dict[str, Any]) -> list[Event]:
        with self.db.write() as c:
            row = self._streaming_turn(c, turn_id)
            if row is None:
                return []
            c.execute("UPDATE turns SET status = 'failed', completed_at = ? WHERE id = ?", (utcnow(), turn_id))
            turn = _turn(c.execute("SELECT * FROM turns WHERE id = ?", (turn_id,)).fetchone())
            body = {
                "code": str(error.get("code", "unknown")),
                "message": str(error.get("message", "")),
                "recoverable": bool(error.get("recoverable", False)),
            }
            if error.get("recovery") in RECOVERY_ACTIONS:
                body["recovery"] = error["recovery"]
            command_id = self._origin_command(c, row["lesson_id"], turn_id)
            return [self._append_event(c, row["lesson_id"], "turn.failed", command_id, {"turn": turn, "error": body})]

    def interrupt_incomplete_turns(self, reason: str = "host_restart") -> list[Event]:
        """On startup: a turn left streaming by a previous process is interrupted; its learner message stays."""
        with self.db.write() as c:
            rows = c.execute("SELECT * FROM turns WHERE status = 'streaming'").fetchall()
            return [self._interrupt(c, r, reason, self._origin_command(c, r["lesson_id"], r["id"])) for r in rows]

    @staticmethod
    def _origin_command(c: sqlite3.Connection, lesson_id: str, turn_id: str) -> str | None:
        row = c.execute(
            "SELECT command_id FROM events WHERE lesson_id = ? AND type = 'turn.started' AND json_extract(result_json, '$.turn.id') = ?",
            (lesson_id, turn_id),
        ).fetchone()
        return None if row is None else row[0]
