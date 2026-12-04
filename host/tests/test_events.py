from __future__ import annotations

from learnt_host.protocol import lesson_event_adapter, server_frame_adapter

from .conftest import ORIGIN, WS
from .fakes import REPLY, FakeBridge


def _subscribe(ws, lesson, after):
    ws.send_json({"kind": "subscribe", "lessonId": lesson, "afterSequence": after})
    frames = []
    while True:
        frame = ws.receive_json()
        server_frame_adapter.validate_python(frame)
        frames.append(frame)
        if frame["kind"] in ("subscribed", "reset", "error"):
            return frames


def test_events_are_contiguous_and_match_protocol(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        host.send(lesson, "q1")
        host.wait_settled(lesson)
        host.send(lesson, "q2")
        host.wait_settled(lesson)
        events = host.app.state.store.events_after(lesson, 0)
        assert [e["sequence"] for e in events] == list(range(1, 8))
        assert [e["type"] for e in events] == [
            "lesson.created",
            "message.committed",
            "turn.started",
            "turn.completed",
            "message.committed",
            "turn.started",
            "turn.completed",
        ]
        for e in events:
            lesson_event_adapter.validate_python(e)
        assert host.snapshot(lesson)["latestSequence"] == 7


def test_replay_from_sequence_in_order(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        host.send(lesson, "q1")
        host.wait_settled(lesson)
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            frames = _subscribe(ws, lesson, 0)
            assert [f["event"]["sequence"] for f in frames[:-1]] == [1, 2, 3, 4]
            assert frames[-1] == {"kind": "subscribed", "lessonId": lesson, "latestSequence": 4}
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            frames = _subscribe(ws, lesson, 2)
            assert [f["event"]["sequence"] for f in frames[:-1]] == [3, 4]
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            assert _subscribe(ws, lesson, 4) == [{"kind": "subscribed", "lessonId": lesson, "latestSequence": 4}]
            assert _subscribe(ws, lesson, 99)[-1]["kind"] == "reset"


def test_live_stream_deltas_then_committed_message(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            _subscribe(ws, lesson, 1)
            receipt = host.send(lesson, "Why?").json()
            seen = []
            while True:
                frame = ws.receive_json()
                server_frame_adapter.validate_python(frame)
                seen.append(frame)
                if frame["kind"] == "event" and frame["event"]["type"] == "turn.completed":
                    break
        events = [f["event"] for f in seen if f["kind"] == "event"]
        deltas = [f for f in seen if f["kind"] == "delta"]
        assert [e["sequence"] for e in events] == [2, 3, 4]
        assert [e["type"] for e in events] == ["message.committed", "turn.started", "turn.completed"]
        assert all(e["commandId"] == receipt["commandId"] for e in events)
        # Deltas arrive between turn.started and turn.completed, grow monotonically, and the commit replaces them.
        kinds = [f["kind"] if f["kind"] == "delta" else f["event"]["type"] for f in seen]
        assert kinds.index("turn.started") < kinds.index("delta") < kinds.index("turn.completed")
        assert [d["index"] for d in deltas] == list(range(len(deltas)))
        for a, b in zip(deltas, deltas[1:], strict=False):
            assert b["text"].startswith(a["text"])
        assert deltas[-1]["text"] == REPLY == events[-1]["result"]["message"]["text"]
        assert all(d["turnId"] == receipt["result"]["turnId"] for d in deltas)


def test_mid_stream_subscriber_gets_current_preview(start_host):
    bridge = FakeBridge(auto=False)
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "Why?").json()["result"]["turnId"]

        def partial() -> None:
            params = bridge.held[turn_id]
            host.app.state.turns.on_bridge_event({"type": "turn.delta", **{k: params[k] for k in ("threadId", "turnId")}, "index": 0, "text": "Partial "})

        host.on_loop(partial)
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            frames = _subscribe(ws, lesson, 0)
            assert [f["event"]["sequence"] for f in frames[:-1]] == [1, 2, 3]
            assert ws.receive_json() == {"kind": "delta", "lessonId": lesson, "turnId": turn_id, "index": 0, "text": "Partial "}


def test_out_of_order_delta_does_not_publish_negative_index(start_host):
    bridge = FakeBridge(auto=False)
    with start_host(bridge=bridge) as host:
        lesson = host.create_lesson()
        turn_id = host.send(lesson, "Why?").json()["result"]["turnId"]
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            _subscribe(ws, lesson, 3)

            def send_out_of_order() -> None:
                params = bridge.held[turn_id]
                base = {"type": "turn.delta", "threadId": params["threadId"], "turnId": turn_id}
                # Chunk 1 arrives before chunk 0: must not emit index=-1.
                host.app.state.turns.on_bridge_event({**base, "index": 1, "text": "world"})
                host.app.state.turns.on_bridge_event({**base, "index": 0, "text": "hello "})

            host.on_loop(send_out_of_order)
            frame = ws.receive_json()
            assert frame == {"kind": "delta", "lessonId": lesson, "turnId": turn_id, "index": 1, "text": "hello world"}


def test_websocket_disconnect_cleans_up_bus_subscription(start_host):
    with start_host() as host:
        lesson = host.create_lesson()
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            _subscribe(ws, lesson, 0)
            assert lesson in host.app.state.bus._subs
        assert lesson not in host.app.state.bus._subs
