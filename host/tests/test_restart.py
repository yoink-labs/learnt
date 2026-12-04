from __future__ import annotations

from .conftest import cid
from .fakes import FakeBridge


def test_lesson_survives_host_restart(start_host):
    command_id = cid()
    with start_host() as host:
        lesson = host.create_lesson("Survives restart")
        receipt = host.send(lesson, "Remember me", command_id).json()
        before = host.wait_settled(lesson)
        cookies = host.client.cookies

    with start_host(cookies=cookies) as host:
        assert [x["id"] for x in host.client.get("/api/v1/lessons").json()["lessons"]] == [lesson]
        after = host.snapshot(lesson)
        assert after == before
        # Retrying the pre-restart command still returns its original receipt, once.
        assert host.send(lesson, "Remember me", command_id).json() == receipt
        assert len(host.snapshot(lesson)["messages"]) == 2
        # A follow-up reopens a thread with the saved history.
        host.send(lesson, "And next?")
        snap = host.wait_settled(lesson)
        assert [m["author"] for m in snap["messages"]] == ["learner", "tutor", "learner", "tutor"]
        opens = [p for c, p in host.bridge.calls if c == "thread.open"]
        assert opens[0]["history"] == [
            {"author": "learner", "text": "Remember me"},
            {"author": "tutor", "text": before["messages"][1]["text"]},
        ]


def test_incomplete_turn_is_interrupted_on_restart(start_host):
    with start_host(bridge=FakeBridge(auto=False)) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "Cut off mid-reply").json()["result"]["turnId"]
        cookies = host.client.cookies

    with start_host(cookies=cookies) as host:
        snap = host.snapshot(lesson)
        assert snap["turns"][0]["id"] == turn_id and snap["turns"][0]["status"] == "interrupted"
        assert [m["text"] for m in snap["messages"]] == ["Cut off mid-reply"]
        last = host.app.state.store.events_after(lesson, 0)[-1]
        assert last["type"] == "turn.interrupted" and last["result"]["reason"] == "host_restart"
        assert last["sequence"] == snap["latestSequence"] == 4
