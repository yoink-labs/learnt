"""An in-process stand-in for the Node bridge with the same request/event contract."""

from __future__ import annotations

import asyncio
import itertools
from typing import Any

from learnt_host.bridge import BridgeError

REPLY = "Angular momentum is conserved, so the chair turns the other way."


def chunks(text: str) -> list[str]:
    words = text.split(" ")
    return [w + (" " if i < len(words) - 1 else "") for i, w in enumerate(words)]


class FakeBridge:
    adapter = "demo"

    def __init__(self, reply: str = REPLY, auto: bool = True, fail_send: BridgeError | None = None) -> None:
        self.reply = reply
        self.auto = auto
        self.fail_send = fail_send
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.held: dict[str, dict[str, Any]] = {}
        self._ids = itertools.count(1)
        self._handler = lambda _m: None

    def set_event_handler(self, handler: Any) -> None:
        self._handler = handler

    async def start(self) -> None:
        return None

    async def close(self) -> None:
        return None

    async def request(self, method: str, params: dict[str, Any], timeout: float = 30.0) -> Any:
        self.calls.append((method, params))
        if method == "readiness":
            return {"ready": True, "adapter": "demo", "provider": "demo", "detail": None}
        if method == "catalog":
            return {"models": [{"id": "fake", "provider": "demo", "label": "Fake", "efforts": [], "demo": True}]}
        if method == "thread.open":
            return {"threadId": f"fake-thread-{next(self._ids)}", "model": "fake"}
        if method == "thread.send":
            if self.fail_send:
                raise self.fail_send
            if self.auto:
                asyncio.get_running_loop().call_soon(self.stream, params)
            else:
                self.held[params["turnId"]] = params
            return {"accepted": True}
        if method == "thread.cancel":
            held = self.held.pop(params["turnId"], None)
            if held:
                asyncio.get_running_loop().call_soon(
                    self._handler, {"type": "turn.cancelled", "threadId": held["threadId"], "turnId": held["turnId"]}
                )
            return {"cancelled": held is not None}
        raise BridgeError("unknown_method", method)

    def stream(self, params: dict[str, Any]) -> None:
        base = {"threadId": params["threadId"], "turnId": params["turnId"]}
        for i, text in enumerate(chunks(self.reply)):
            self._handler({"type": "turn.delta", **base, "index": i, "text": text})
        self._handler({"type": "turn.completed", **base, "text": self.reply, "model": "fake"})

    def release(self, turn_id: str) -> None:
        """Finish a held turn (call on the app's event loop)."""
        params = self.held.pop(turn_id, None)
        if params is None:
            # Simulate a provider that keeps going after cancel: the host must ignore it.
            params = {"threadId": "late", "turnId": turn_id}
        self.stream(params)
