"""In-process fan-out of committed events and transient deltas to WebSocket connections."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from typing import Any

Frame = dict[str, Any]


class EventBus:
    """Publishing happens on the event loop, after the transaction that produced the events committed."""

    def __init__(self) -> None:
        self._subs: dict[str, set[asyncio.Queue[tuple[str, Any]]]] = defaultdict(set)

    def subscribe(self, lesson_id: str, queue: asyncio.Queue[tuple[str, Any]]) -> None:
        self._subs[lesson_id].add(queue)

    def unsubscribe(self, lesson_id: str, queue: asyncio.Queue[tuple[str, Any]]) -> None:
        subs = self._subs.get(lesson_id)
        if subs is not None:
            subs.discard(queue)
            if not subs:
                del self._subs[lesson_id]

    def publish(self, events: list[dict[str, Any]]) -> None:
        for event in events:
            self.publish_frame(event["lessonId"], {"kind": "event", "event": event})

    def publish_frame(self, lesson_id: str, frame: Frame) -> None:
        for queue in list(self._subs.get(lesson_id, ())):
            queue.put_nowait(("frame", frame))
