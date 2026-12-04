from __future__ import annotations

import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from learnt_host.app import create_app
from learnt_host.config import Settings

from .fakes import FakeBridge

PORT = 8765
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = BASE
WS = f"ws://127.0.0.1:{PORT}/api/v1/events"


def cid() -> str:
    return f"cmd_{uuid.uuid4().hex}"


class Host:
    """A running host under TestClient, signed in."""

    def __init__(self, client: TestClient, bridge: FakeBridge) -> None:
        self.client = client
        self.bridge = bridge
        self.app = client.app

    def post(self, path: str, json: Any) -> Any:
        return self.client.post(path, json=json, headers={"origin": ORIGIN})

    def create_lesson(self, title: str = "Spinning wheels", command_id: str | None = None) -> str:
        r = self.post("/api/v1/lessons", {"commandId": command_id or cid(), "title": title})
        assert r.status_code in (200, 201), r.text
        return r.json()["lessonId"]

    def send(self, lesson_id: str, text: str, command_id: str | None = None) -> Any:
        return self.post(
            f"/api/v1/lessons/{lesson_id}/commands", {"commandId": command_id or cid(), "kind": "message.send", "text": text}
        )

    def snapshot(self, lesson_id: str) -> dict[str, Any]:
        r = self.client.get(f"/api/v1/lessons/{lesson_id}/snapshot")
        assert r.status_code == 200, r.text
        return r.json()

    def wait_settled(self, lesson_id: str, timeout: float = 3.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while True:
            snap = self.snapshot(lesson_id)
            if all(t["status"] != "streaming" for t in snap["turns"]):
                return snap
            if time.monotonic() > deadline:
                raise AssertionError(f"turn still streaming: {snap['turns']}")
            time.sleep(0.01)

    def on_loop(self, fn: Callable[[], Any]) -> Any:
        async def run() -> Any:
            return fn()

        return self.client.portal.call(run)  # type: ignore[union-attr]


def sign_in(client: TestClient) -> None:
    token = client.app.state.auth.issue_bootstrap()  # type: ignore[attr-defined]
    r = client.get(f"/auth/bootstrap?token={token}", follow_redirects=False)
    assert r.status_code == 303, r.text


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    return tmp_path / "library"


@pytest.fixture
def start_host(data_dir: Path) -> Iterator[Callable[..., Any]]:
    """Factory: `with start_host(bridge=..., signed_in=True) as host:` (can be called repeatedly to restart)."""

    @contextmanager
    def _start(bridge: FakeBridge | None = None, signed_in: bool = True, cookies: Any = None, **settings: Any) -> Iterator[Host]:
        bridge = bridge or FakeBridge()
        settings.setdefault("web_dist", None)
        app = create_app(Settings(data_dir=data_dir, port=PORT, **settings), bridge=bridge)
        with TestClient(app, base_url=BASE) as client:
            if cookies is not None:
                client.cookies = cookies
            elif signed_in:
                sign_in(client)
            yield Host(client, bridge)

    yield _start
