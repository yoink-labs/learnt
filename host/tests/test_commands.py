from __future__ import annotations

import sqlite3

import pytest

from learnt_host.bridge import BridgeError
from learnt_host.db import Database

from .conftest import cid
from .fakes import REPLY, FakeBridge


def test_create_lesson_is_idempotent(start_host):
    with start_host() as host:
        command_id = cid()
        first = host.post("/api/v1/lessons", {"commandId": command_id, "title": "Clock drift"})
        again = host.post("/api/v1/lessons", {"commandId": command_id, "title": "Clock drift"})
        assert first.status_code == 201 and again.status_code == 200
        assert first.json() == again.json()
        lessons = host.client.get("/api/v1/lessons").json()["lessons"]
        assert [lesson["title"] for lesson in lessons] == ["Clock drift"]
        other = host.post("/api/v1/lessons", {"commandId": command_id, "title": "Different"})
        assert other.status_code == 409 and other.json()["error"]["code"] == "command_id_reused"


def test_message_send_commits_learner_message_and_tutor_reply(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        r = host.send(lesson, "Why does the chair turn?")
        assert r.status_code == 200
        receipt = r.json()
        assert set(receipt) == {"commandId", "lessonId", "sequence", "result"}
        assert receipt["sequence"] == 3  # lesson.created, message.committed, turn.started
        snap = host.wait_settled(lesson)
        assert [(m["author"], m["text"]) for m in snap["messages"]] == [
            ("learner", "Why does the chair turn?"),
            ("tutor", REPLY),
        ]
        assert snap["turns"][0]["status"] == "completed"
        assert snap["latestSequence"] == 4


def test_retry_with_same_id_and_payload_occurs_once(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        command_id = cid()
        first = host.send(lesson, "Explain torque", command_id)
        host.wait_settled(lesson)
        retry = host.send(lesson, "Explain torque", command_id)
        assert retry.status_code == 200
        assert retry.json() == first.json()  # the original receipt, even though the turn has since completed
        snap = host.snapshot(lesson)
        assert [m["author"] for m in snap["messages"]] == ["learner", "tutor"]
        assert len(snap["turns"]) == 1
        assert [c for c, _ in host.bridge.calls].count("thread.send") == 1


def test_same_id_different_payload_rejected(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        other_lesson = host.create_lesson("Other")
        command_id = cid()
        host.send(lesson, "First wording", command_id)
        host.wait_settled(lesson)
        changed = host.send(lesson, "Second wording", command_id)
        assert changed.status_code == 409
        assert changed.json()["error"]["code"] == "command_id_reused"
        elsewhere = host.send(other_lesson, "First wording", command_id)
        assert elsewhere.status_code == 409
        assert len(host.snapshot(lesson)["messages"]) == 2
        assert host.snapshot(other_lesson)["messages"] == []


def test_validation_and_unknown_lesson(start_host):
    with start_host() as host:
        assert host.post("/api/v1/lessons", {"commandId": cid(), "title": "   "}).status_code == 400
        lesson = host.create_lesson()
        bad = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cid(), "kind": "message.send", "text": ""})
        assert bad.status_code == 400
        blank = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cid(), "kind": "message.send", "text": "  \n\t "})
        assert blank.status_code == 400
        unknown = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cid(), "kind": "nope"})
        assert unknown.status_code == 400
        missing = host.send("lsn_missing", "hi")
        assert missing.status_code == 404
        assert host.client.get("/api/v1/lessons/lsn_missing/snapshot").status_code == 404


def test_cancel_turn_is_idempotent(start_host):
    bridge = FakeBridge(auto=False)
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "q").json()["result"]["turnId"]
        cancel_id = cid()
        first = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cancel_id, "kind": "turn.cancel", "turnId": turn_id})
        again = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cancel_id, "kind": "turn.cancel", "turnId": turn_id})
        assert first.status_code == 200 and again.status_code == 200
        assert first.json() == again.json()
        reused = host.post(f"/api/v1/lessons/{lesson}/commands", {"commandId": cancel_id, "kind": "turn.cancel", "turnId": "turn_other"})
        assert reused.status_code == 409 and reused.json()["error"]["code"] == "command_id_reused"


def test_bridge_exit_interrupts_inflight_turn_and_clears_threads(start_host):
    bridge = FakeBridge(auto=False)
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "q1").json()["result"]["turnId"]
        host.on_loop(host.app.state.turns.bridge_exited)
        snap = host.snapshot(lesson)
        assert snap["turns"][0]["id"] == turn_id and snap["turns"][0]["status"] == "interrupted"
        last = host.app.state.store.events_after(lesson, 0)[-1]
        assert last["type"] == "turn.interrupted" and last["result"]["reason"] == "bridge_exited"
        # Next turn opens a fresh thread since the previous bridge's threads are gone.
        bridge.auto = True
        assert host.send(lesson, "q2").status_code == 200
        host.wait_settled(lesson)
        assert [c for c, _ in bridge.calls].count("thread.open") == 2


def test_one_streaming_turn_per_lesson(start_host):
    with start_host(bridge=FakeBridge(auto=False)) as host:
        lesson = host.create_lesson()
        assert host.send(lesson, "one").status_code == 200
        busy = host.send(lesson, "two")
        assert busy.status_code == 409 and busy.json()["error"]["code"] == "turn_in_progress"


def test_cancel_interrupts_turn_and_ignores_late_output(start_host):
    bridge = FakeBridge(auto=False)
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "long question").json()["result"]["turnId"]
        cancel = host.post(
            f"/api/v1/lessons/{lesson}/commands", {"commandId": cid(), "kind": "turn.cancel", "turnId": turn_id}
        )
        assert cancel.status_code == 200
        assert cancel.json()["result"] == {"turnId": turn_id, "status": "interrupted"}
        host.on_loop(lambda: bridge.release(turn_id))  # provider output after Stop
        snap = host.snapshot(lesson)
        assert [m["author"] for m in snap["messages"]] == ["learner"]  # learner message kept
        assert snap["turns"][0]["status"] == "interrupted"
        # The learner can send again.
        assert host.send(lesson, "follow-up").status_code == 200


def test_bridge_failure_marks_turn_failed(start_host):
    bridge = FakeBridge(fail_send=BridgeError("provider_unavailable", "Signed out", True))
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        host.send(lesson, "hello")
        snap = host.wait_settled(lesson)
        assert snap["turns"][0]["status"] == "failed"
        events = host.app.state.store.events_after(lesson, 0)
        assert events[-1]["type"] == "turn.failed"
        assert events[-1]["result"]["error"] == {"code": "provider_unavailable", "message": "Signed out", "recoverable": True}


def test_receipt_domain_and_event_commit_together(start_host, monkeypatch):
    with start_host(bridge=FakeBridge(auto=False)) as host:
        lesson = host.create_lesson()
        store = host.app.state.store
        original = store._append_event
        calls = {"n": 0}

        def flaky(*args, **kwargs):
            calls["n"] += 1
            if calls["n"] == 2:  # fail on turn.started, after message.committed was written
                raise sqlite3.OperationalError("disk I/O error")
            return original(*args, **kwargs)

        monkeypatch.setattr(store, "_append_event", flaky)
        published: list = []
        original_publish = host.app.state.bus.publish
        monkeypatch.setattr(host.app.state.bus, "publish", lambda evs: (published.extend(evs), original_publish(evs)))
        command_id = cid()
        with pytest.raises(sqlite3.OperationalError):
            host.send(lesson, "hello", command_id)
        monkeypatch.setattr(store, "_append_event", original)
        assert published == []  # events are never published when the transaction rolls back
        snap = host.snapshot(lesson)
        assert snap["messages"] == [] and snap["turns"] == [] and snap["latestSequence"] == 1
        # Nothing was receipted, so the same command can be retried.
        assert host.send(lesson, "hello", command_id).status_code == 200


def test_foreign_keys_and_migrations(tmp_path):
    db = Database(tmp_path / "x.sqlite3")
    assert db.migrate() == ["0001_init.sql"]
    assert db.migrate() == []
    assert db.schema_version() == 1
    assert db.conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    with pytest.raises(sqlite3.IntegrityError):
        with db.write() as c:
            c.execute(
                "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t', 'nope', 'streaming', 'm', 'demo', 'now')"
            )
    db.close()
