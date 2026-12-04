from __future__ import annotations

import pytest
from starlette.websockets import WebSocketDisconnect

from .conftest import ORIGIN, WS, cid, sign_in


def test_api_requires_session(start_host):
    with start_host(signed_in=False) as host:
        assert host.client.get("/api/v1/health").status_code == 200
        for method, path, body in [
            ("GET", "/api/v1/session", None),
            ("GET", "/api/v1/tutor", None),
            ("GET", "/api/v1/lessons", None),
            ("POST", "/api/v1/lessons", {"commandId": cid(), "title": "x"}),
            ("GET", "/api/v1/lessons/lsn_1/snapshot", None),
            ("POST", "/api/v1/lessons/lsn_1/commands", {"commandId": cid(), "kind": "message.send", "text": "hi"}),
        ]:
            headers = {"origin": ORIGIN} if method == "POST" else {}
            r = host.client.request(method, path, json=body, headers=headers)
            assert r.status_code == 401, (method, path, r.status_code)
            assert r.json()["error"]["code"] == "unauthorized"


def test_expired_session_rejected(start_host):
    with start_host(signed_in=False, session_ttl=-1) as host:
        sign_in(host.client)
        assert host.client.get("/api/v1/session").status_code == 401
        with pytest.raises(WebSocketDisconnect) as exc:
            with host.client.websocket_connect(WS, headers={"origin": ORIGIN}):
                pass
        assert exc.value.code == 4401


def test_duplicate_host_or_origin_headers_rejected():
    import asyncio
    from learnt_host.auth import HostOriginGuard

    called = False

    async def ok_app(scope, receive, send):
        nonlocal called
        called = True

    guard = HostOriginGuard(ok_app, {"127.0.0.1:8765"})
    responses = []

    async def send(msg):
        responses.append(msg)

    async def receive():
        return {"type": "http.request", "body": b""}

    async def check(headers):
        nonlocal called
        called = False
        responses.clear()
        scope = {"type": "http", "method": "GET", "path": "/api/v1/health", "headers": headers}
        await guard(scope, receive, send)
        return called, responses[0]["status"] if responses else None

    assert asyncio.run(check([(b"host", b"evil.example"), (b"host", b"127.0.0.1:8765")])) == (False, 403)
    assert asyncio.run(check([(b"host", b"127.0.0.1:8765"), (b"origin", b"http://evil.example"), (b"origin", b"http://127.0.0.1:8765")])) == (False, 403)
    assert asyncio.run(check([(b"host", b"127.0.0.1:8765"), (b"origin", b"http://127.0.0.1:8765")])) == (True, None)


def test_static_serving_blocks_traversal_and_api_404(start_host, tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>index</html>")
    (dist / "app.js").write_text("console.log(1)")
    secret = tmp_path / "secret.txt"
    secret.write_text("do-not-serve")
    with start_host(web_dist=dist) as host:
        assert host.client.get("/app.js").text == "console.log(1)"
        # Traversal falls back to index.html, never serves outside dist.
        assert "do-not-serve" not in host.client.get("/../secret.txt").text
        # Unknown /api/* returns JSON 404, not index.html.
        missing = host.client.get("/api/v1/does-not-exist")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "not_found"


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
