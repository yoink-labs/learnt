"""Runs tutor turns through the bridge and commits their outcome.

Deltas are transient: they go to subscribers only. The committed tutor message
(turn.completed) replaces the streaming preview on clients.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any

from .bridge import Bridge, BridgeError
from .bus import EventBus
from .store import Store

log = logging.getLogger("learnt.turns")


@dataclass
class _Live:
    lesson_id: str
    thread_id: str | None = None
    index: int = -1
    text: str = ""
    chunks: dict[int, str] = field(default_factory=dict)


class TurnService:
    def __init__(self, store: Store, bus: EventBus, bridge: Bridge) -> None:
        self.store = store
        self.bus = bus
        self.bridge = bridge
        self._threads: dict[str, str] = {}  # lesson ID -> provider thread ID (this process only)
        self._live: dict[str, _Live] = {}  # turn ID -> streaming state
        self._tasks: set[asyncio.Task[Any]] = set()
        bridge.set_event_handler(self.on_bridge_event)

    def spawn(self, coro: Any) -> None:
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def bridge_exited(self) -> None:
        """The bridge died: its threads are gone and in-flight turns cannot finish."""
        self._threads.clear()
        for turn_id in list(self._live):
            self._settle(turn_id, self.store.interrupt_turn(turn_id, "bridge_exited"))

    def _settle(self, turn_id: str, events: list[dict[str, Any]]) -> None:
        self._live.pop(turn_id, None)
        self.bus.publish(events)

    async def _thread(self, lesson_id: str, turn_id: str) -> str:
        thread = self._threads.get(lesson_id)
        if thread is None:
            opened = await self.bridge.request(
                "thread.open",
                {"lessonId": lesson_id, "model": None, "history": self.store.history(lesson_id, exclude_turn=turn_id)},
            )
            thread = str(opened["threadId"])
            self._threads[lesson_id] = thread
        return thread

    def start_turn(self, lesson_id: str, turn_id: str, text: str) -> None:
        """Register the turn synchronously before spawning so an immediate cancel sees it."""
        self._live[turn_id] = _Live(lesson_id)
        self.spawn(self.start(lesson_id, turn_id, text))

    async def start(self, lesson_id: str, turn_id: str, text: str) -> None:
        live = self._live.get(turn_id)
        if live is None:
            return
        try:
            thread_id = await self._thread(lesson_id, turn_id)
            if turn_id not in self._live:  # cancelled while opening
                return
            live.thread_id = thread_id
            await self.bridge.request("thread.send", {"threadId": thread_id, "turnId": turn_id, "text": text})
            if turn_id not in self._live:  # cancelled while thread.send was in flight
                await self._cancel_bridge(thread_id, turn_id)
        except BridgeError as exc:
            log.warning("turn %s failed: %s", turn_id, exc.message)
            self._settle(turn_id, self.store.fail_turn(turn_id, exc.body()))
        except Exception as exc:  # never leave a turn streaming because of a host bug
            log.exception("turn %s crashed", turn_id)
            self._settle(turn_id, self.store.fail_turn(turn_id, {"code": "internal", "message": str(exc), "recoverable": True}))

    def cancel_turn(self, turn_id: str) -> None:
        """The turn is already interrupted in the store; drop live state now and stop the bridge if started."""
        live = self._live.pop(turn_id, None)
        if live is not None and live.thread_id is not None:
            self.spawn(self._cancel_bridge(live.thread_id, turn_id))

    async def _cancel_bridge(self, thread_id: str, turn_id: str) -> None:
        try:
            await self.bridge.request("thread.cancel", {"threadId": thread_id, "turnId": turn_id}, timeout=5)
        except BridgeError as exc:
            log.info("bridge cancel for %s: %s", turn_id, exc.message)

    def on_bridge_event(self, msg: dict[str, Any]) -> None:
        turn_id = msg.get("turnId")
        kind = msg.get("type")
        if not isinstance(turn_id, str):
            return
        if kind == "turn.delta":
            live = self._live.get(turn_id)
            if live is None:
                return  # cancelled or settled: block later output from that turn
            index = int(msg["index"])
            if index in live.chunks:
                return
            live.chunks[index] = str(msg["text"])
            # Only extend the preview over a contiguous prefix of chunks.
            prev_index = live.index
            while live.index + 1 in live.chunks:
                live.index += 1
                live.text += live.chunks[live.index]
            if live.index > prev_index:
                self.bus.publish_frame(
                    live.lesson_id,
                    {"kind": "delta", "lessonId": live.lesson_id, "turnId": turn_id, "index": live.index, "text": live.text},
                )
        elif kind == "turn.completed":
            self._settle(turn_id, self.store.complete_turn(turn_id, str(msg["text"]), msg.get("model")))
        elif kind == "turn.cancelled":
            self._settle(turn_id, self.store.interrupt_turn(turn_id, "cancelled"))
        elif kind == "turn.error":
            self._settle(turn_id, self.store.fail_turn(turn_id, msg.get("error") or {}))

    def provisional_frames(self, lesson_id: str) -> list[dict[str, Any]]:
        """Current previews, so a client that subscribes mid-stream catches up."""
        return [
            {"kind": "delta", "lessonId": lesson_id, "turnId": tid, "index": live.index, "text": live.text}
            for tid, live in self._live.items()
            if live.lesson_id == lesson_id and live.index >= 0
        ]

    async def drain(self) -> None:
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
