"""Supervisor for the Node model bridge: typed JSON lines over stdio.

Protocol: shared/src/bridge.ts (TypeScript) / learnt_host.protocol (Python).
"""

from __future__ import annotations

import asyncio
import itertools
import json
import logging
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

log = logging.getLogger("learnt.bridge")

BridgeEventHandler = Callable[[dict[str, Any]], None]


class BridgeError(Exception):
    def __init__(self, code: str, message: str, recoverable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.recoverable = recoverable

    def body(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "recoverable": self.recoverable}


class Bridge(Protocol):
    """What the host needs from a bridge. BridgeProcess implements it; tests use a fake."""

    adapter: str

    def set_event_handler(self, handler: BridgeEventHandler) -> None: ...
    async def start(self) -> None: ...
    async def request(self, method: str, params: dict[str, Any], timeout: float = 30.0) -> Any: ...
    async def close(self) -> None: ...


def default_bridge_command(adapter: str) -> list[str]:
    script = os.environ.get("LEARNT_BRIDGE") or str(Path(__file__).resolve().parents[2] / "bridge" / "dist" / "bridge.mjs")
    return [os.environ.get("LEARNT_NODE", "node"), script, "--adapter", adapter]


class BridgeProcess:
    def __init__(self, command: list[str], adapter: str, env: dict[str, str] | None = None) -> None:
        self.command = command
        self.adapter = adapter
        self.env = env
        self._proc: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[None] | None = None
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._ids = itertools.count(1)
        self._ready: asyncio.Future[dict[str, Any]] | None = None
        self._handler: BridgeEventHandler = lambda _msg: None
        self._start_lock = asyncio.Lock()
        self._write_lock = asyncio.Lock()
        self.on_exit: Callable[[], None] = lambda: None

    def set_event_handler(self, handler: BridgeEventHandler) -> None:
        self._handler = handler

    @property
    def running(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    async def start(self) -> None:
        async with self._start_lock:
            if self.running:
                return
            loop = asyncio.get_running_loop()
            self._ready = loop.create_future()
            env = {**os.environ, **(self.env or {})}
            try:
                self._proc = await asyncio.create_subprocess_exec(
                    *self.command,
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    env=env,
                    limit=4 * 1024 * 1024,
                )
            except OSError as exc:
                raise BridgeError("bridge_unavailable", f"Could not start the model bridge: {exc}", True) from exc
            self._reader = asyncio.create_task(self._read_loop(self._proc))
            try:
                ready = await asyncio.wait_for(asyncio.shield(self._ready), timeout=15)
            except (TimeoutError, BridgeError) as exc:
                await self.close()
                raise BridgeError("bridge_unavailable", "The model bridge did not start.", True) from exc
            if ready.get("protocolVersion") != 1:
                await self.close()
                raise BridgeError("bridge_incompatible", f"Unsupported bridge protocol {ready.get('protocolVersion')}")
            log.info("bridge ready (adapter=%s)", ready.get("adapter"))

    async def _read_loop(self, proc: asyncio.subprocess.Process) -> None:
        assert proc.stdout is not None
        try:
            while line := await proc.stdout.readline():
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    log.warning("bridge sent a non-JSON line: %r", line[:200])
                    continue
                kind = msg.get("type")
                if kind == "response":
                    fut = self._pending.pop(msg.get("id"), None)
                    if fut is None or fut.done():
                        continue
                    if msg.get("ok"):
                        fut.set_result(msg.get("result"))
                    else:
                        err = msg.get("error") or {}
                        fut.set_exception(
                            BridgeError(err.get("code", "bridge_error"), err.get("message", ""), bool(err.get("recoverable")))
                        )
                elif kind == "ready":
                    if self._ready is not None and not self._ready.done():
                        self._ready.set_result(msg)
                else:
                    try:
                        self._handler(msg)
                    except Exception:  # a handler bug must not kill the reader
                        log.exception("bridge event handler failed")
        finally:
            exited = BridgeError("bridge_exited", "The model bridge stopped.", True)
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(exited)
            self._pending.clear()
            if self._ready is not None and not self._ready.done():
                self._ready.set_exception(exited)
            if proc is self._proc:
                self.on_exit()

    async def request(self, method: str, params: dict[str, Any], timeout: float = 30.0) -> Any:
        if not self.running:
            await self.start()
        assert self._proc is not None and self._proc.stdin is not None
        req_id = next(self._ids)
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self._pending[req_id] = fut
        line = json.dumps({"type": "request", "id": req_id, "method": method, "params": params}) + "\n"
        try:
            async with self._write_lock:
                if not self.running or self._proc is None or self._proc.stdin is None:
                    raise BridgeError("bridge_exited", "The model bridge stopped.", True)
                self._proc.stdin.write(line.encode())
                await self._proc.stdin.drain()
            return await asyncio.wait_for(fut, timeout)
        except (BrokenPipeError, ConnectionResetError) as exc:
            raise BridgeError("bridge_exited", "The model bridge stopped.", True) from exc
        except TimeoutError as exc:
            raise BridgeError("bridge_timeout", f"Bridge did not answer {method}", True) from exc
        finally:
            self._pending.pop(req_id, None)

    async def close(self) -> None:
        proc, self._proc = self._proc, None
        reader, self._reader = self._reader, None
        if proc is None:
            return
        if proc.stdin is not None and not proc.stdin.is_closing():
            proc.stdin.close()
        try:
            await asyncio.wait_for(proc.wait(), timeout=3)
        except TimeoutError:
            proc.kill()
            await proc.wait()
        if reader is not None:
            await asyncio.gather(reader, return_exceptions=True)
