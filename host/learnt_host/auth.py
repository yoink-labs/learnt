"""Loopback authentication: bootstrap credential → HTTP-only session cookie, plus Host/Origin checks."""

from __future__ import annotations

import hashlib
import secrets
import threading
import time
from collections.abc import Iterable

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from .db import Database, utcnow

SESSION_COOKIE = "learnt_session"


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class AuthManager:
    def __init__(self, db: Database, bootstrap_ttl: float = 120.0, session_ttl: float = 30 * 24 * 3600.0) -> None:
        self.db = db
        self.bootstrap_ttl = bootstrap_ttl
        self.session_ttl = session_ttl
        self._bootstrap: dict[str, float] = {}  # hash -> expiry; in memory only, single use
        self._lock = threading.Lock()

    def issue_bootstrap(self) -> str:
        token = secrets.token_urlsafe(32)
        with self._lock:
            now = time.time()
            self._bootstrap = {h: exp for h, exp in self._bootstrap.items() if exp > now}
            self._bootstrap[_hash(token)] = now + self.bootstrap_ttl
        return token

    def redeem_bootstrap(self, token: str | None) -> str | None:
        """Exchange a bootstrap token for a new session token. Single use; expires quickly."""
        if not token:
            return None
        with self._lock:
            expiry = self._bootstrap.pop(_hash(token), None)
        if expiry is None or expiry < time.time():
            return None
        session = secrets.token_urlsafe(32)
        with self.db.write() as c:
            c.execute("DELETE FROM sessions WHERE expires_at < ?", (time.time(),))
            c.execute(
                "INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
                (_hash(session), utcnow(), time.time() + self.session_ttl),
            )
        return session

    def valid_session(self, token: str | None) -> bool:
        if not token:
            return False
        with self.db.read() as c:
            row = c.execute("SELECT expires_at FROM sessions WHERE token_hash = ?", (_hash(token),)).fetchone()
        return row is not None and float(row[0]) > time.time()


def loopback_hosts(port: int, extra: Iterable[str] = ()) -> set[str]:
    return {f"127.0.0.1:{port}", f"localhost:{port}", *extra}


class HostOriginGuard:
    """Reject requests whose Host or Origin is not the loopback origin (DNS rebinding / CSRF / CSWSH)."""

    UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}

    def __init__(self, app: ASGIApp, allowed_hosts: set[str]) -> None:
        self.app = app
        self.allowed_hosts = {h.lower() for h in allowed_hosts}
        self.allowed_origins = {f"http://{h}" for h in self.allowed_hosts}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        hosts: list[str] = []
        origins: list[str] = []
        for k, v in scope["headers"]:
            name = k.decode("latin-1").lower()
            if name == "host":
                hosts.append(v.decode("latin-1").lower())
            elif name == "origin":
                origins.append(v.decode("latin-1"))
        reason = None
        if len(hosts) != 1 or hosts[0] not in self.allowed_hosts:
            reason = "Host not allowed"
        elif len(origins) > 1 or (len(origins) == 1 and origins[0].lower() not in self.allowed_origins):
            reason = "Origin not allowed"
        elif not origins and (scope["type"] == "websocket" or scope.get("method") in self.UNSAFE):
            reason = "Origin required"
        if reason is None:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            # Closing before accept makes the server answer the handshake with 403.
            await send({"type": "websocket.close", "code": 1008, "reason": reason})
            return
        response = JSONResponse({"error": {"code": "forbidden", "message": reason}}, status_code=403)
        await response(scope, receive, send)
