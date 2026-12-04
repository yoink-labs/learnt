"""Integration with the real Node bridge (bridge/dist/bridge.mjs). Skipped until `npm run build -w bridge`."""

from __future__ import annotations

import asyncio
import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from learnt_host.app import create_app
from learnt_host.bridge import BridgeError, BridgeProcess, default_bridge_command
from learnt_host.config import Settings
from learnt_host.protocol import bridge_outbound_adapter

from .conftest import BASE, PORT, cid, sign_in

BUNDLE = Path(__file__).resolve().parents[2] / "bridge" / "dist" / "bridge.mjs"
pytestmark = pytest.mark.skipif(
    not BUNDLE.is_file() or shutil.which("node") is None, reason="bridge bundle not built or node missing"
)
FAST = {"LEARNT_DEMO_DELAY_MS": "0"}


def test_bridge_process_streams_and_cancels():
    async def run() -> None:
        events: list[dict] = []
        bridge = BridgeProcess(default_bridge_command("demo"), "demo", env=FAST)
        bridge.set_event_handler(events.append)
        await bridge.start()
        try:
            catalog = await bridge.request("catalog", {})
            assert catalog["models"][0]["demo"] is True
            assert (await bridge.request("readiness", {}))["ready"] is True
            thread = (await bridge.request("thread.open", {"lessonId": "l1", "model": None, "history": []}))["threadId"]
            await bridge.request("thread.send", {"threadId": thread, "turnId": "t1", "text": "Why is the sky blue?"})
            for _ in range(200):
                if any(e["type"] == "turn.completed" for e in events):
                    break
                await asyncio.sleep(0.01)
            for e in events:
                bridge_outbound_adapter.validate_python(e)
            deltas = [e for e in events if e["type"] == "turn.delta"]
            done = next(e for e in events if e["type"] == "turn.completed")
            assert "".join(d["text"] for d in deltas) == done["text"]
            with pytest.raises(BridgeError) as err:
                await bridge.request("thread.send", {"threadId": "nope", "turnId": "t2", "text": "x"})
            assert err.value.code == "unknown_thread"
        finally:
            await bridge.close()
        assert not bridge.running

    asyncio.run(run())


def test_unwired_daex_adapter_fails_cleanly():
    async def run() -> None:
        bridge = BridgeProcess(default_bridge_command("daex"), "daex")
        with pytest.raises(BridgeError) as err:
            await bridge.start()
        assert err.value.code == "bridge_unavailable"

    asyncio.run(run())


def test_full_stack_with_demo_bridge(tmp_path, monkeypatch):
    for k, v in FAST.items():
        monkeypatch.setenv(k, v)
    app = create_app(Settings(data_dir=tmp_path, port=PORT, web_dist=None))
    with TestClient(app, base_url=BASE) as client:
        sign_in(client)
        headers = {"origin": BASE}
        lesson = client.post("/api/v1/lessons", json={"commandId": cid(), "title": "Sky"}, headers=headers).json()["lessonId"]
        client.post(
            f"/api/v1/lessons/{lesson}/commands",
            json={"commandId": cid(), "kind": "message.send", "text": "Why is the sky blue?"},
            headers=headers,
        )
        for _ in range(300):
            snap = client.get(f"/api/v1/lessons/{lesson}/snapshot").json()
            if snap["turns"][0]["status"] != "streaming":
                break
            time.sleep(0.01)
        assert snap["turns"][0]["status"] == "completed"
        assert snap["turns"][0]["model"] == "demo-tutor"
        assert "Demo tutor" in snap["messages"][1]["text"]
        assert client.get("/api/v1/tutor").json()["readiness"]["ready"] is True
