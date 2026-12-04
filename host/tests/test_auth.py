from __future__ import annotations

import pytest
from starlette.websockets import WebSocketDisconnect

from .conftest import ORIGIN, WS, cid, sign_in


def test_api_requires_session(start_host):
    with start_host(signed_in=False) as host:
        r = host.client.get("/api/v1/lessons")
        assert r.status_code == 401
        assert r.json()["error"]["code"] == "unauthorized"
        assert host.client.get("/api/v1/health").status_code == 200


def test_bootstrap_sets_http_only_cookie_and_is_single_use(start_host):
    with start_host(signed_in=False) as host:
        token = host.app.state.auth.issue_bootstrap()
        r = host.client.get(f"/auth/bootstrap?token={token}", follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"] == "/"
        cookie = r.headers["set-cookie"].lower()
        assert "learnt_session=" in cookie and "httponly" in cookie and "samesite=strict" in cookie
        assert host.client.get("/api/v1/session").json()["authenticated"] is True

        host.client.cookies.clear()
        again = host.client.get(f"/auth/bootstrap?token={token}", follow_redirects=False)
        assert again.status_code == 401
        assert host.client.get("/api/v1/session").status_code == 401


def test_expired_or_bogus_bootstrap_rejected(start_host):
    with start_host(signed_in=False, bootstrap_ttl=-1) as host:
        token = host.app.state.auth.issue_bootstrap()
        assert host.client.get(f"/auth/bootstrap?token={token}", follow_redirects=False).status_code == 401
        assert host.client.get("/auth/bootstrap?token=nope", follow_redirects=False).status_code == 401
        assert host.client.get("/auth/bootstrap", follow_redirects=False).status_code == 401


def test_session_reopens_after_host_restart(start_host):
    with start_host() as host:
        cookies = host.client.cookies
        assert host.client.get("/api/v1/lessons").status_code == 200
    with start_host(cookies=cookies) as host:
        assert host.client.get("/api/v1/lessons").status_code == 200


@pytest.mark.parametrize("bad_host", ["evil.example:8765", "127.0.0.1:9999", "attacker.localhost"])
def test_bad_host_rejected(start_host, bad_host):
    with start_host() as host:
        r = host.client.get("/api/v1/lessons", headers={"host": bad_host})
        assert r.status_code == 403
        assert r.json()["error"]["message"] == "Host not allowed"


def test_localhost_alias_allowed(start_host):
    with start_host() as host:
        assert host.client.get("/api/v1/health", headers={"host": "localhost:8765"}).status_code == 200


def test_bad_or_missing_origin_rejected_on_writes(start_host):
    with start_host() as host:
        body = {"commandId": cid(), "title": "x"}
        evil = host.client.post("/api/v1/lessons", json=body, headers={"origin": "http://evil.example"})
        assert evil.status_code == 403
        missing = host.client.post("/api/v1/lessons", json=body)
        assert missing.status_code == 403
        assert host.client.get("/api/v1/lessons", headers={"origin": "http://evil.example"}).status_code == 403
        ok = host.client.post("/api/v1/lessons", json=body, headers={"origin": ORIGIN})
        assert ok.status_code == 201


def test_dev_origin_only_when_configured(start_host):
    with start_host() as host:
        r = host.client.get("/api/v1/lessons", headers={"host": "127.0.0.1:5173", "origin": "http://127.0.0.1:5173"})
        assert r.status_code == 403
    with start_host(extra_hosts=["127.0.0.1:5173"]) as host:
        r = host.client.get("/api/v1/lessons", headers={"host": "127.0.0.1:5173", "origin": "http://127.0.0.1:5173"})
        assert r.status_code == 200


def test_websocket_checks_origin_host_and_session(start_host):
    with start_host() as host:
        with pytest.raises(WebSocketDisconnect):
            with host.client.websocket_connect(WS, headers={"origin": "http://evil.example"}):
                pass
        with pytest.raises(WebSocketDisconnect):
            with host.client.websocket_connect(WS):  # no Origin
                pass
        with pytest.raises(WebSocketDisconnect):
            with host.client.websocket_connect(WS, headers={"origin": ORIGIN, "host": "evil.example"}):
                pass
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}) as ws:
            ws.send_json({"kind": "subscribe", "lessonId": "missing", "afterSequence": 0})
            assert ws.receive_json()["code"] == "not_found"

    with start_host(signed_in=False) as host:
        with pytest.raises(WebSocketDisconnect) as exc:
            with host.client.websocket_connect(WS, headers={"origin": ORIGIN}):
                pass
        assert exc.value.code == 4401
        sign_in(host.client)
        with host.client.websocket_connect(WS, headers={"origin": ORIGIN}):
            pass
